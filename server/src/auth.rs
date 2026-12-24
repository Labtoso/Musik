use crate::db::now_ms;
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use scrypt::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use scrypt::{Params, Scrypt};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub admin: bool,
    pub created: i64,
}

#[derive(Debug)]
pub struct AuthError(pub u16, pub &'static str);

fn hash_password(password: &str) -> String {
    let salt = SaltString::generate(&mut rand::rngs::OsRng);
    // log_n 14 keeps login fast on small servers while staying strong.
    let params = Params::new(14, 8, 1, 32).expect("scrypt params");
    Scrypt
        .hash_password_customized(password.as_bytes(), None, None, params, &salt)
        .expect("hash")
        .to_string()
}

fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|h| Scrypt.verify_password(password.as_bytes(), &h).is_ok())
        .unwrap_or(false)
}

fn valid_name(name: &str) -> bool {
    let n = name.chars().count();
    (2..=32).contains(&n) && name.chars().all(|c| c.is_alphanumeric() || " _.-".contains(c))
}

pub fn needs_setup(db: &Connection) -> bool {
    db.query_row("SELECT COUNT(*) FROM users", [], |r| r.get::<_, i64>(0)).unwrap_or(0) == 0
}

pub fn user(db: &Connection, id: i64) -> Option<User> {
    db.query_row("SELECT id, name, admin, created FROM users WHERE id = ?", [id], |r| {
        Ok(User { id: r.get(0)?, name: r.get(1)?, admin: r.get::<_, i64>(2)? != 0, created: r.get(3)? })
    })
    .optional()
    .ok()
    .flatten()
}

pub fn users(db: &Connection) -> rusqlite::Result<Vec<User>> {
    let mut st = db.prepare("SELECT id, name, admin, created FROM users ORDER BY name COLLATE NOCASE")?;
    let rows = st.query_map([], |r| Ok(User { id: r.get(0)?, name: r.get(1)?, admin: r.get::<_, i64>(2)? != 0, created: r.get(3)? }))?;
    rows.collect()
}

/// Checks name and password of a new account and hashes the password. Call it before taking
/// the database lock: hashing is slow and must not hold up other requests.
pub fn prepare_user(name: &str, password: &str) -> Result<String, AuthError> {
    if !valid_name(name.trim()) {
        return Err(AuthError(400, "invalid_name"));
    }
    if password.chars().count() < 4 {
        return Err(AuthError(400, "password_short"));
    }
    Ok(hash_password(password))
}

pub fn create_user(db: &Connection, name: &str, password: &str, admin: bool) -> Result<User, AuthError> {
    let hash = prepare_user(name, password)?;
    create_user_hashed(db, name, &hash, admin)
}

/// Makes the account with a hash from `prepare_user`.
pub fn create_user_hashed(db: &Connection, name: &str, hash: &str, admin: bool) -> Result<User, AuthError> {
    let name = name.trim();
    if !valid_name(name) {
        return Err(AuthError(400, "invalid_name"));
    }
    let exists: Option<i64> = db.query_row("SELECT id FROM users WHERE name = ?", [name], |r| r.get(0)).optional().unwrap_or(None);
    if exists.is_some() {
        return Err(AuthError(409, "name_taken"));
    }
    db.execute(
        "INSERT INTO users (name, pass_hash, admin, created) VALUES (?,?,?,?)",
        params![name, hash, admin as i64, now_ms()],
    )
    .map_err(|_| AuthError(500, "error"))?;
    user(db, db.last_insert_rowid()).ok_or(AuthError(500, "error"))
}

/// Change the login name. The new name counts for the next sign-in.
pub fn rename_user(db: &Connection, user_id: i64, name: &str) -> Result<User, AuthError> {
    let name = name.trim();
    if !valid_name(name) {
        return Err(AuthError(400, "invalid_name"));
    }
    let other: Option<i64> = db
        .query_row("SELECT id FROM users WHERE name = ? COLLATE NOCASE AND id != ?", params![name, user_id], |r| r.get(0))
        .optional()
        .unwrap_or(None);
    if other.is_some() {
        return Err(AuthError(409, "name_taken"));
    }
    db.execute("UPDATE users SET name = ? WHERE id = ?", params![name, user_id]).map_err(|_| AuthError(500, "error"))?;
    user(db, user_id).ok_or(AuthError(404, "not_found"))
}

/// Hashes a new password (slow: call it without holding the database lock).
pub fn prepare_password(password: &str) -> Result<String, AuthError> {
    if password.chars().count() < 4 {
        return Err(AuthError(400, "password_short"));
    }
    Ok(hash_password(password))
}

/// Stores a hash from `prepare_password`, signs out every old session and opens a new one for
/// `client`. All three land together, or not at all.
pub fn set_password_hashed(db: &Connection, user_id: i64, hash: &str, client: &str) -> Result<String, AuthError> {
    let tx = db.unchecked_transaction().map_err(|_| AuthError(500, "error"))?;
    tx.execute("UPDATE users SET pass_hash = ? WHERE id = ?", params![hash, user_id])
        .map_err(|_| AuthError(500, "error"))?;
    tx.execute("DELETE FROM tokens WHERE user_id = ?", [user_id]).map_err(|_| AuthError(500, "error"))?;
    let token = issue(&tx, user_id, client)?;
    tx.commit().map_err(|_| AuthError(500, "error"))?;
    Ok(token)
}

/// The stored hash of an account, to check a password without holding the database lock.
fn login_hash(db: &Connection, name: &str) -> Result<Option<(i64, String)>, AuthError> {
    db.query_row("SELECT id, pass_hash FROM users WHERE name = ?", [name.trim()], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|_| AuthError(500, "error"))
}

/// Whether the account still has the hash that was checked (no password change in between).
pub fn hash_current(db: &Connection, user_id: i64, hash: &str) -> bool {
    db.query_row("SELECT pass_hash = ? FROM users WHERE id = ?", params![hash, user_id], |r| r.get(0)).unwrap_or(false)
}

/// Checks a password with the database lock held only for the two short reads, not during the
/// slow hash check. Returns the account and the hash that matched.
pub fn check_login(db: &std::sync::Mutex<Connection>, name: &str, password: &str) -> Result<(User, String), AuthError> {
    let row = login_hash(&db.lock().unwrap(), name)?;
    match row {
        Some((id, hash)) if verify_password(password, &hash) => {
            let u = user(&db.lock().unwrap(), id).ok_or(AuthError(401, "wrong_login"))?;
            Ok((u, hash))
        }
        _ => Err(AuthError(401, "wrong_login")),
    }
}

pub fn issue(db: &Connection, user_id: i64, client: &str) -> Result<String, AuthError> {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = hex::encode(bytes);
    let now = now_ms();
    let client: String = client.chars().take(60).collect();
    db.execute(
        "INSERT INTO tokens (token, user_id, created, last_used, client) VALUES (?,?,?,?,?)",
        params![token, user_id, now, now, client],
    )
    .map_err(|_| AuthError(500, "error"))?;
    Ok(token)
}

pub fn verify(db: &Connection, token: &str) -> Option<User> {
    if token.len() != 64 {
        return None;
    }
    // runs on every request: one cached statement for session and account
    let (u, last): (User, i64) = db
        .prepare_cached(
            "SELECT u.id, u.name, u.admin, u.created, t.last_used FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token = ?",
        )
        .and_then(|mut s| {
            s.query_row([token], |r| {
                Ok((User { id: r.get(0)?, name: r.get(1)?, admin: r.get::<_, i64>(2)? != 0, created: r.get(3)? }, r.get(4)?))
            })
            .optional()
        })
        .ok()
        .flatten()?;
    let now = now_ms();
    if now - last > 60_000 {
        db.prepare_cached("UPDATE tokens SET last_used = ? WHERE token = ?")
            .and_then(|mut s| s.execute(params![now, token]))
            .ok();
    }
    Some(u)
}

pub fn logout(db: &Connection, token: &str) -> Result<(), AuthError> {
    db.execute("DELETE FROM tokens WHERE token = ?", [token]).map(|_| ()).map_err(|_| AuthError(500, "error"))
}

pub fn delete_user(db: &Connection, id: i64) -> Result<(), AuthError> {
    db.execute("DELETE FROM users WHERE id = ?", [id]).map(|_| ()).map_err(|_| AuthError(500, "error"))
}
