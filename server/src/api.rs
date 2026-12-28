use crate::auth::{self, User};
use crate::db::now_ms;
use crate::library::{audio_type, path_str, Library};
use crate::recommend::{Pick, Recommender};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, Query, Request, State};
use axum::http::{header, request::Parts, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use futures_util::StreamExt;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeFile;

pub const VERSION: &str = match option_env!("STREYN_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(rust_embed::RustEmbed)]
#[folder = "../web/"]
struct WebAssets;

pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub library: Library,
    pub rec: Recommender,
    pub web_dir: Option<PathBuf>,
    pub name: String,
    /// Address that also works away from home, e.g. the Tailscale name (REMOTE_URL).
    pub remote: Option<String>,
    /// Address anyone on the internet can open, e.g. Tailscale Funnel (PUBLIC_URL).
    pub public: Option<String>,
}

/// Marks requests that came in over the public listener (internet, not the home network).
#[derive(Clone, Copy)]
pub struct PublicSide;

/// Requests from the internet: no first-time setup, no admin tools, admin accounts stay at
/// home, and sign-in attempts are rationed so passwords can't be guessed in bulk.
pub async fn public_guard(mut req: Request, next: axum::middleware::Next) -> Response {
    let path = req.uri().path().to_string();
    const HOME_ONLY: [&str; 8] = ["/api/setup", "/api/update", "/api/remote", "/api/public-url", "/api/users", "/api/library/scan", "/api/upload", "/api/tailnet"];
    if HOME_ONLY.iter().any(|p| path == *p || path.starts_with(&format!("{p}/"))) {
        return ApiError::new(403, "local_only").into_response();
    }
    if req.method() == Method::POST && (path == "/api/login" || path.ends_with("/signup")) && !login_budget() {
        return ApiError::new(429, "too_many").into_response();
    }
    req.extensions_mut().insert(PublicSide);
    next.run(req).await
}
/// At most 20 sign-ins or sign-ups per minute over the public address.
fn login_budget() -> bool {
    static B: Mutex<(u64, u32)> = Mutex::new((0, 0));
    let minute = (now_ms() / 60_000) as u64;
    let mut b = B.lock().unwrap();
    if b.0 != minute {
        *b = (minute, 0);
    }
    b.1 += 1;
    b.1 <= 20
}
fn home_only(parts: &Parts, u: &User) -> Result<(), ApiError> {
    if u.admin && parts.extensions.get::<PublicSide>().is_some() {
        return Err(ApiError::new(403, "local_only"));
    }
    Ok(())
}

pub type St = Arc<AppState>;

// ---------- errors ----------
pub struct ApiError(pub StatusCode, pub &'static str);

impl ApiError {
    pub fn new(code: u16, msg: &'static str) -> Self {
        ApiError(
            StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            msg,
        )
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.0,
            [(header::CACHE_CONTROL, "no-store")],
            Json(json!({ "error": self.1 })),
        )
            .into_response()
    }
}
impl From<auth::AuthError> for ApiError {
    fn from(e: auth::AuthError) -> Self {
        ApiError::new(e.0, e.1)
    }
}

pub type R<T = Value> = Result<Json<T>, ApiError>;

pub fn nf() -> ApiError {
    ApiError::new(404, "not_found")
}

// ---------- auth extractors ----------
fn bearer(parts: &Parts) -> Option<String> {
    parts
        .headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(str::to_string)
}
fn query_token(parts: &Parts) -> Option<String> {
    parts
        .uri
        .query()?
        .split('&')
        .find_map(|kv| kv.strip_prefix("t=").map(str::to_string))
}

/// Logged-in user (Authorization: Bearer).
pub struct Auth(pub User, pub String);
/// Logged-in user, token may also come as ?t= (for audio and images).
pub struct AuthQ(#[allow(dead_code)] pub User);

impl FromRequestParts<St> for Auth {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, st: &St) -> Result<Self, Self::Rejection> {
        let token = bearer(parts).ok_or(ApiError::new(401, "unauthorized"))?;
        let u = auth::verify(&st.db.lock().unwrap(), &token)
            .ok_or(ApiError::new(401, "unauthorized"))?;
        home_only(parts, &u)?;
        Ok(Auth(u, token))
    }
}
impl FromRequestParts<St> for AuthQ {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, st: &St) -> Result<Self, Self::Rejection> {
        let token = bearer(parts)
            .or_else(|| query_token(parts))
            .ok_or(ApiError::new(401, "unauthorized"))?;
        let u = auth::verify(&st.db.lock().unwrap(), &token)
            .ok_or(ApiError::new(401, "unauthorized"))?;
        home_only(parts, &u)?;
        Ok(AuthQ(u))
    }
}
pub(crate) fn admin(u: &User) -> Result<(), ApiError> {
    if u.admin {
        Ok(())
    } else {
        Err(ApiError::new(403, "forbidden"))
    }
}

// ---------- track helpers ----------
pub const TRACK_COLS: &str = "id, title, artist, album, album_artist, genre, year, track_no, disc_no, duration, has_cover, added";

pub fn track_json(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, i64>(0)?,
        "title": r.get::<_, String>(1)?,
        "artist": r.get::<_, String>(2)?,
        "album": r.get::<_, String>(3)?,
        "album_artist": r.get::<_, String>(4)?,
        "genre": r.get::<_, String>(5)?,
        "year": r.get::<_, Option<i64>>(6)?,
        "track_no": r.get::<_, Option<i64>>(7)?,
        "disc_no": r.get::<_, Option<i64>>(8)?,
        "duration": r.get::<_, f64>(9)?,
        "has_cover": r.get::<_, i64>(10)? != 0,
        "added": r.get::<_, i64>(11)?,
    }))
}

pub fn query_tracks(db: &Connection, sql: &str, args: &[rusqlite::types::Value]) -> Vec<Value> {
    // A panic here would poison the shared DB mutex, so errors are logged and give no rows.
    // The SQL is built per request (word count, sort): a plain prepare keeps it out of the statement cache.
    let rows = db.prepare(sql).and_then(|mut st| {
        Ok(st.query_map(params_from_iter(args.iter()), track_json)?.filter_map(Result::ok).collect::<Vec<_>>())
    });
    match rows {
        Ok(v) => v,
        Err(e) => {
            eprintln!("track query failed: {e}");
            Vec::new()
        }
    }
}

/// Ids as one JSON array parameter for `IN (SELECT value FROM json_each(?))`: one cached
/// statement for any number of ids instead of a new one per list length.
pub fn id_list(ids: &[i64]) -> String {
    let mut s = String::with_capacity(ids.len() * 7 + 2);
    s.push('[');
    for (i, id) in ids.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(&id.to_string());
    }
    s.push(']');
    s
}

pub fn tracks_by_ids(db: &Connection, ids: &[i64]) -> Vec<Value> {
    if ids.is_empty() {
        return Vec::new();
    }
    let q = format!("SELECT {TRACK_COLS} FROM tracks WHERE id IN (SELECT value FROM json_each(?))");
    let mut out: HashMap<i64, Value> = HashMap::with_capacity(ids.len());
    for t in query_tracks(db, &q, &[id_list(ids).into()]) {
        if let Some(id) = t["id"].as_i64() {
            out.insert(id, t);
        }
    }
    if ids.len() == out.len() {
        // every id once: move the rows out instead of copying them
        return ids.iter().filter_map(|id| out.remove(id)).collect();
    }
    ids.iter().filter_map(|id| out.get(id).cloned()).collect()
}

pub fn with_likes(db: &Connection, user: &User, mut tracks: Vec<Value>) -> Vec<Value> {
    if tracks.is_empty() {
        return tracks;
    }
    let ids: Vec<i64> = tracks.iter().filter_map(|t| t["id"].as_i64()).collect();
    let liked: HashSet<i64> = db
        .prepare_cached("SELECT track_id FROM likes WHERE user_id = ? AND track_id IN (SELECT value FROM json_each(?))")
        .and_then(|mut st| Ok(st.query_map(params![user.id, id_list(&ids)], |r| r.get(0))?.filter_map(Result::ok).collect()))
        .unwrap_or_else(|e| {
            eprintln!("likes query failed: {e}");
            HashSet::new()
        });
    for t in tracks.iter_mut() {
        let id = t["id"].as_i64().unwrap_or(0);
        t["liked"] = json!(liked.contains(&id));
    }
    tracks
}

fn rec_tracks(db: &Connection, user: &User, picks: &[Pick]) -> Vec<Value> {
    let ids: Vec<i64> = picks.iter().map(|p| p.id).collect();
    let tracks = with_likes(db, user, tracks_by_ids(db, &ids));
    let reasons: HashMap<i64, &str> = picks.iter().map(|p| (p.id, p.reason)).collect();
    tracks
        .into_iter()
        .map(|mut t| {
            let id = t["id"].as_i64().unwrap();
            t["reason"] = json!(reasons.get(&id).copied().unwrap_or("new"));
            t
        })
        .collect()
}

fn int(v: Option<&String>, def: i64, min: i64, max: i64) -> i64 {
    v.and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(def)
        .clamp(min, max)
}

// ---------- request bodies ----------
#[derive(Deserialize, Default)]
#[serde(default)]
struct Login {
    name: String,
    password: String,
    client: String,
    /// server on the device: the key of the app that started it (see local::key_ok)
    key: String,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct NewUser {
    name: String,
    password: String,
    admin: bool,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct PwChange {
    old: String,
    password: String,
    client: String,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Ids {
    ids: Vec<Value>,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct PlaylistBody {
    name: Option<String>,
    description: Option<String>,
    #[serde(rename = "trackIds")]
    track_ids: Option<Vec<Value>>,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct EventIn {
    #[serde(rename = "trackId", default)]
    track_id: Value,
    kind: String,
    played: Value,
    duration: Value,
    ts: Value,
    /// a song from another platform (no own file): title, artist, album, cover, ext
    #[serde(default)]
    song: Value,
}

fn to_ids(v: &[Value]) -> Vec<i64> {
    v.iter()
        .filter_map(|x| {
            x.as_i64()
                .or_else(|| x.as_str().and_then(|s| s.parse().ok()))
        })
        .collect()
}

/// Lenient JSON body: empty or invalid → default / 400.
pub async fn body_json<T: serde::de::DeserializeOwned + Default>(
    req: Request,
) -> Result<T, ApiError> {
    let bytes = axum::body::to_bytes(req.into_body(), 1 << 20)
        .await
        .map_err(|_| ApiError::new(413, "too_large"))?;
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(T::default());
    }
    serde_json::from_slice(&bytes).map_err(|_| ApiError::new(400, "bad_json"))
}

// ---------- handlers ----------
/// The address for on the go: the one an admin saved in the settings, else REMOTE_URL of the installation.
pub(crate) fn remote_url(st: &St) -> Option<String> {
    let saved: Option<String> = st
        .db
        .lock()
        .unwrap()
        .query_row("SELECT v FROM kv WHERE k = 'remote_url'", [], |r| r.get(0))
        .ok();
    saved.filter(|s| !s.is_empty()).or_else(|| st.remote.clone())
}
/// The address for public links: saved in the app, else PUBLIC_URL. Only https works from the
/// download site, plain http only as a direct link.
pub fn public_url(st: &St) -> Option<String> {
    let saved: Option<String> = st
        .db
        .lock()
        .unwrap()
        .query_row("SELECT v FROM kv WHERE k = 'public_url'", [], |r| r.get(0))
        .ok();
    match saved {
        Some(s) if s == "-" => None,
        Some(s) if !s.is_empty() => Some(s),
        _ => st.public.clone(),
    }
}
async fn info(State(st): State<St>, req: Request) -> Json<Value> {
    let setup = auth::needs_setup(&st.db.lock().unwrap());
    let remote = remote_url(&st);
    let public = public_url(&st);
    let here = req.extensions().get::<PublicSide>().is_some();
    Json(
        json!({ "name": st.name, "app": "musik", "version": VERSION, "match": crate::yt::match_version(), "setup": setup && !here, "remote": remote, "public": public, "publicSide": here, "ytdlp": crate::ytdl::available(), "offline": crate::offline::enabled(), "local": crate::local::enabled(), "proof": crate::local::proof(), "tailnet": crate::tailnet::ready(&st) }),
    )
}
async fn set_public(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    admin(&u)?;
    let v: Value = body_json(req).await?;
    let url = v["url"].as_str().unwrap_or("").trim().trim_end_matches('/').to_string();
    // "-" switches public links off even when PUBLIC_URL is set
    if !url.is_empty() && url != "-" && !(url.starts_with("http://") || url.starts_with("https://")) || url.len() > 300 {
        return Err(ApiError::new(400, "bad_url"));
    }
    st.db
        .lock()
        .unwrap()
        .execute("INSERT INTO kv (k, v) VALUES ('public_url', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [&url])
        .map_err(db_err)?;
    Ok(Json(json!({ "public": public_url(&st) })))
}
async fn set_remote(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    admin(&u)?;
    let v: Value = body_json(req).await?;
    let url = v["url"].as_str().unwrap_or("").trim().trim_end_matches('/').to_string();
    if !url.is_empty() && !(url.starts_with("http://") || url.starts_with("https://")) || url.len() > 300 {
        return Err(ApiError::new(400, "bad_url"));
    }
    st.db
        .lock()
        .unwrap()
        .execute("INSERT INTO kv (k, v) VALUES ('remote_url', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [&url])
        .map_err(db_err)?;
    Ok(Json(json!({ "remote": remote_url(&st) })))
}

async fn setup(State(st): State<St>, req: Request) -> R {
    let b: Login = body_json(req).await?;
    if crate::local::enabled() && !crate::local::key_ok(&b.key) {
        return Err(ApiError::new(403, "forbidden"));
    }
    // password hashing is CPU heavy: off the async workers
    tokio::task::spawn_blocking(move || -> R {
        if !auth::needs_setup(&st.db.lock().unwrap()) {
            return Err(ApiError::new(409, "already_setup"));
        }
        let hash = auth::prepare_user(&b.name, &b.password)?;
        let db = st.db.lock().unwrap();
        if !auth::needs_setup(&db) {
            return Err(ApiError::new(409, "already_setup"));
        }
        let u = auth::create_user_hashed(&db, &b.name, &hash, true)?;
        let token = auth::issue(&db, u.id, &b.client)?;
        Ok(Json(json!({ "token": token, "user": u })))
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))?
}

/// Failed sign-ins per account name: after 10 failures within 15 minutes the name is locked
/// for the rest of that window. The public listener and the home network count apart, so
/// guesses from the internet never lock a person out at home.
fn login_failures(public: bool, name: &str, failed: Option<bool>) -> bool {
    const WINDOW: i64 = 15 * 60_000;
    const MAX_FAILS: u32 = 10;
    const MAX_ENTRIES: usize = 10_000;
    // (entries, time of the last sweep for expired entries)
    static F: Mutex<Option<(HashMap<String, (i64, u32)>, i64)>> = Mutex::new(None);
    // Names are capped in length, so a key never takes more than a few hundred bytes.
    let key: String = (if public { "p:" } else { "h:" }).chars().chain(name.trim().to_lowercase().chars().take(64)).collect();
    let now = now_ms();
    let mut guard = F.lock().unwrap_or_else(|e| e.into_inner());
    let (map, last_sweep) = guard.get_or_insert_with(|| (HashMap::new(), 0));
    // Sweep at most once per minute instead of on every call.
    if map.len() > MAX_ENTRIES / 2 && now - *last_sweep > 60_000 {
        map.retain(|_, (start, _)| now - *start < WINDOW);
        *last_sweep = now;
    }
    match failed {
        None => map.get(&key).is_none_or(|(start, n)| now - start >= WINDOW || *n < MAX_FAILS),
        Some(true) => {
            if map.len() >= MAX_ENTRIES && !map.contains_key(&key) {
                // Full: evict the oldest window so the map stays bounded.
                if let Some(oldest) = map.iter().min_by_key(|(_, (start, _))| *start).map(|(k, _)| k.clone()) {
                    map.remove(&oldest);
                }
            }
            let e = map.entry(key).or_insert((now, 0));
            if now - e.0 >= WINDOW {
                *e = (now, 0);
            }
            e.1 += 1;
            true
        }
        Some(false) => {
            map.remove(&key);
            true
        }
    }
}

async fn login(State(st): State<St>, req: Request) -> R {
    let public = req.extensions().get::<PublicSide>().is_some();
    let b: Login = body_json(req).await?;
    if !login_failures(public, &b.name, None) {
        return Err(ApiError::new(429, "too_many"));
    }
    let name = b.name.clone();
    let st2 = st.clone();
    // Password hashing is CPU heavy, keep it off the async workers and outside the DB lock.
    // The lock check, the password check and counting a failure all happen under one gate,
    // so no further password check can start once a name reached its limit.
    let res = tokio::task::spawn_blocking(move || {
        static GATE: Mutex<()> = Mutex::new(());
        let _gate = GATE.lock().unwrap_or_else(|e| e.into_inner());
        if !login_failures(public, &name, None) {
            return Err(auth::AuthError(429, "too_many"));
        }
        let res = auth::check_login(&st2.db, &b.name, &b.password).and_then(|(u, hash)| {
            if public && u.admin {
                return Err(auth::AuthError(403, "local_only"));
            }
            Ok((u, hash))
        });
        match &res {
            Err(auth::AuthError(401, _)) => login_failures(public, &name, Some(true)),
            Ok(_) => login_failures(public, &name, Some(false)),
            Err(_) => true,
        };
        let (u, hash) = res?;
        let db = st2.db.lock().unwrap();
        // the password may have changed while it was checked
        if !auth::hash_current(&db, u.id, &hash) {
            return Err(auth::AuthError(401, "wrong_login"));
        }
        Ok((auth::issue(&db, u.id, &b.client)?, u))
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))?;
    let res = res?;
    Ok(Json(json!({ "token": res.0, "user": res.1 })))
}

async fn logout(State(st): State<St>, Auth(_, token): Auth) -> R {
    auth::logout(&st.db.lock().unwrap(), &token)?;
    Ok(Json(json!({ "ok": true })))
}

async fn me(State(st): State<St>, Auth(u, _): Auth) -> R {
    let avatar = crate::ext::art_version(&st.db.lock().unwrap(), "user", u.id);
    let mut v = json!(u);
    v["avatar"] = json!(avatar);
    Ok(Json(v))
}

#[derive(Deserialize, Default)]
struct MeBody {
    name: String,
}
async fn update_me(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let b: MeBody = body_json(req).await?;
    let db = st.db.lock().unwrap();
    let nu = auth::rename_user(&db, u.id, &b.name)?;
    let mut v = json!(nu);
    v["avatar"] = json!(crate::ext::art_version(&db, "user", u.id));
    Ok(Json(v))
}

async fn change_password(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let b: PwChange = body_json(req).await?;
    // two password hashes: off the async workers and outside the DB lock
    tokio::task::spawn_blocking(move || -> R {
        // a wrong old password is not a lost session: 401 would sign the app out
        let (_, old_hash) = auth::check_login(&st.db, &u.name, &b.old).map_err(|e| if e.0 == 401 { ApiError::new(403, "wrong_login") } else { e.into() })?;
        let hash = auth::prepare_password(&b.password)?;
        let db = st.db.lock().unwrap();
        if !auth::hash_current(&db, u.id, &old_hash) {
            return Err(ApiError::new(403, "wrong_login"));
        }
        // new hash, sign-out of old sessions and the new session land together
        let token = auth::set_password_hashed(&db, u.id, &hash, &b.client)?;
        Ok(Json(json!({ "token": token, "user": u })))
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))?
}

async fn list_users(State(st): State<St>, Auth(u, _): Auth) -> R {
    admin(&u)?;
    Ok(Json(json!(auth::users(&st.db.lock().unwrap()).map_err(db_err)?)))
}

async fn add_user(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    admin(&u)?;
    let b: NewUser = body_json(req).await?;
    let nu = tokio::task::spawn_blocking(move || {
        let hash = auth::prepare_user(&b.name, &b.password)?;
        auth::create_user_hashed(&st.db.lock().unwrap(), &b.name, &hash, b.admin)
    })
        .await
        .map_err(|_| ApiError::new(500, "error"))??;
    Ok(Json(json!(nu)))
}

async fn del_user(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    admin(&u)?;
    if id == u.id {
        return Err(ApiError::new(400, "cannot_delete_self"));
    }
    auth::delete_user(&st.db.lock().unwrap(), id)?;
    Ok(Json(json!({ "ok": true })))
}

pub fn start_scan(st: &St) {
    let st = st.clone();
    tokio::task::spawn_blocking(move || {
        if let Some(r) = st.library.scan(&st.db) {
            // an unchanged library keeps the recommendation data that is already built
            if r.added + r.updated + r.removed > 0 {
                st.rec.invalidate();
            }
            // keeps the planner statistics current on a server that runs for weeks
            if let Err(e) = st.db.lock().unwrap().execute_batch("PRAGMA optimize;") {
                eprintln!("optimize: {e}");
            }
            println!(
                "Scan: {} tracks (+{} ~{} -{}) in {} ms",
                r.total, r.added, r.updated, r.removed, r.ms
            );
        }
    });
}

async fn scan(State(st): State<St>, Auth(u, _): Auth) -> R {
    admin(&u)?;
    start_scan(&st);
    Ok(Json(json!({ "scanning": true })))
}

async fn library_info(State(st): State<St>, Auth(_, _): Auth) -> R {
    use std::sync::atomic::Ordering;
    type Counts = (i64, i64, i64, f64);
    // the counts read the whole index: kept until a song changes (the app asks every second while scanning)
    static COUNTS: Mutex<Option<((i64, i64), Counts)>> = Mutex::new(None);
    let (tracks, artists, albums, duration) = {
        let db = st.db.lock().unwrap();
        let gen = crate::db::lib_key(&db);
        let hit = COUNTS.lock().unwrap().filter(|(g, _)| Some(*g) == gen).map(|(_, c)| c);
        match hit {
            Some(c) => c,
            None => {
                let c: Counts = db
                    .query_row(
                        "SELECT COUNT(*), COUNT(DISTINCT NULLIF(artist,'')), COUNT(DISTINCT NULLIF(album,'')), COALESCE(SUM(duration),0) FROM tracks",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .map_err(db_err)?;
                *COUNTS.lock().unwrap() = gen.map(|g| (g, c));
                c
            }
        }
    };
    let l = &st.library;
    Ok(Json(json!({
        "tracks": tracks, "artists": artists, "albums": albums, "duration": duration,
        "scanning": l.scanning.load(Ordering::Relaxed),
        "progress": { "found": l.found.load(Ordering::Relaxed), "done": l.done.load(Ordering::Relaxed) },
        "lastScan": *l.last_scan.lock().unwrap(),
        "dirs": l.roots().iter().map(|p| path_str(p)).collect::<Vec<_>>(),
    })))
}

async fn tracks(
    State(st): State<St>,
    Auth(u, _): Auth,
    Query(q): Query<HashMap<String, String>>,
) -> R {
    let search = q.get("q").map(|s| s.trim().to_string()).unwrap_or_default();
    let limit = int(q.get("limit"), 100, 1, 1000);
    let offset = int(q.get("offset"), 0, 0, i64::MAX);
    let order = match q.get("sort").map(String::as_str) {
        Some("title") => "title COLLATE NOCASE",
        Some("added") => "added DESC, id DESC",
        Some("album") => "album COLLATE NOCASE, disc_no, track_no",
        _ => "artist COLLATE NOCASE, album COLLATE NOCASE, disc_no, track_no",
    };
    let mut wh = String::new();
    let mut args: Vec<rusqlite::types::Value> = Vec::new();
    if !search.is_empty() {
        let words: Vec<&str> = search.split_whitespace().take(6).collect();
        wh = format!(
            "WHERE {}",
            words
                .iter()
                .map(|_| "(title LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\' OR album LIKE ? ESCAPE '\\' OR genre LIKE ? ESCAPE '\\')")
                .collect::<Vec<_>>()
                .join(" AND ")
        );
        for w in words {
            let esc: String = w
                .chars()
                .flat_map(|c| {
                    if "\\%_".contains(c) {
                        vec!['\\', c]
                    } else {
                        vec![c]
                    }
                })
                .collect();
            let like = format!("%{esc}%");
            for _ in 0..4 {
                args.push(like.clone().into());
            }
        }
    }
    // stored=0: leaves out songs downloaded from imported playlists (setting "show downloads under Recently added")
    if q.get("stored").map(String::as_str) == Some("0") {
        if let Some(dir) = st.library.store_dir() {
            let mut pre = path_str(&dir);
            if !pre.ends_with(std::path::MAIN_SEPARATOR) {
                pre.push(std::path::MAIN_SEPARATOR);
            }
            // byte-exact prefix (LIKE would ignore case and also catch an own "streyn" folder)
            let cond = "substr(path, 1, ?) <> ?";
            wh = if wh.is_empty() { format!("WHERE {cond}") } else { format!("{wh} AND {cond}") };
            args.push((pre.chars().count() as i64).into());
            args.push(pre.into());
        }
    }
    let db = st.db.lock().unwrap();
    // the library lists leave out the songs taken out of the taste profile; a typed search still finds them
    if search.is_empty() {
        let out = left_out_list(&db, u.id);
        if out != "[]" {
            let cond = "id NOT IN (SELECT value FROM json_each(?))";
            wh = if wh.is_empty() { format!("WHERE {cond}") } else { format!("{wh} AND {cond}") };
            args.push(out.into());
        }
    }
    let total: i64 = db
        .query_row(
            &format!("SELECT COUNT(*) FROM tracks {wh}"),
            params_from_iter(args.iter()),
            |r| r.get(0),
        )
        .unwrap_or(0);
    args.push(limit.into());
    args.push(offset.into());
    let rows = query_tracks(
        &db,
        &format!("SELECT {TRACK_COLS} FROM tracks {wh} ORDER BY {order} LIMIT ? OFFSET ?"),
        &args,
    );
    Ok(Json(
        json!({ "total": total, "items": with_likes(&db, &u, rows) }),
    ))
}

async fn track(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    let db = st.db.lock().unwrap();
    let t = tracks_by_ids(&db, &[id]);
    if t.is_empty() {
        return Err(nf());
    }
    Ok(Json(with_likes(&db, &u, t).remove(0)))
}

/// Deletes an own music file from the server (admins only, only inside the music folders).
async fn delete_track(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    if !u.admin {
        return Err(ApiError::new(403, "forbidden"));
    }
    let path: String = st.db.lock().unwrap().query_row("SELECT path FROM tracks WHERE id = ?", [id], |r| r.get(0)).map_err(|_| nf())?;
    let roots = st.library.roots();
    let path2 = path.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        let p = std::path::PathBuf::from(&path2);
        match std::fs::canonicalize(&p) {
            Ok(real) => {
                // compare real paths, so links and ".." segments can't point outside the music folders
                let inside = roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).any(|r| real.starts_with(&r));
                if !inside {
                    return Err(ApiError::new(403, "forbidden"));
                }
                std::fs::remove_file(&real).map_err(|_| ApiError::new(500, "delete_failed"))
            }
            // already gone (e.g. a repeated delete): only clean up the index
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && roots.iter().any(|r| p.starts_with(r)) => Ok(()),
            Err(_) => Err(ApiError::new(403, "forbidden")),
        }
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))??;
    {
        let mut db = st.db.lock().unwrap();
        let tx = db.transaction().map_err(|_| ApiError::new(500, "error"))?;
        // only the song that was read above: a scan may have given its id to another file since
        let same: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM tracks WHERE id = ? AND path = ?)", params![id, path], |r| r.get(0)).map_err(db_err)?;
        if !same {
            return Ok(Json(json!({ "ok": true })));
        }
        tx.execute("DELETE FROM playlist_tracks WHERE track_id = ?", [id]).map_err(|_| ApiError::new(500, "error"))?;
        tx.execute("DELETE FROM likes WHERE track_id = ?", [id]).map_err(|_| ApiError::new(500, "error"))?;
        tx.execute("DELETE FROM tracks WHERE id = ?", [id]).map_err(|_| ApiError::new(500, "error"))?;
        tx.commit().map_err(|_| ApiError::new(500, "error"))?;
    }
    let st2 = st.clone();
    tokio::task::spawn_blocking(move || {
        st2.library.scan(&st2.db);
        st2.rec.invalidate();
    });
    Ok(Json(json!({ "ok": true })))
}

async fn tracks_batch(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let b: Ids = body_json(req).await?;
    let ids: Vec<i64> = to_ids(&b.ids).into_iter().take(2000).collect();
    let db = st.db.lock().unwrap();
    Ok(Json(json!(with_likes(&db, &u, tracks_by_ids(&db, &ids)))))
}

/// Lists built from the whole library, as finished JSON: kept until the song index changes (lib_key).
/// The gzip form is kept next to it, so a repeated request costs neither the query nor the packing.
/// Only the query runs under the database lock; turning it into bytes and packing happen after.
async fn lib_json(st: &St, headers: &HeaderMap, key: &'static str, build: impl FnOnce(&Connection) -> rusqlite::Result<Value>) -> Result<Response, ApiError> {
    use axum::body::Bytes;
    type Entry = ((i64, i64), &'static str, Bytes, Option<Bytes>);
    static CACHE: Mutex<Vec<Entry>> = Mutex::new(Vec::new());
    let wants = headers.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(accepts_gzip);
    let respond = |plain: Bytes, packed: Option<Bytes>| match packed {
        Some(p) if wants => {
            ([(header::CONTENT_TYPE, "application/json"), (header::CONTENT_ENCODING, "gzip"), (header::VARY, "Accept-Encoding")], p).into_response()
        }
        _ => ([(header::CONTENT_TYPE, "application/json"), (header::VARY, "Accept-Encoding")], plain).into_response(),
    };
    let (gen, value) = {
        let db = st.db.lock().unwrap();
        let gen = crate::db::lib_key(&db);
        let hit = gen.and_then(|g| CACHE.lock().unwrap().iter().find(|e| e.1 == key && e.0 == g).map(|e| (e.2.clone(), e.3.clone())));
        if let Some((plain, packed)) = hit {
            return Ok(respond(plain, packed));
        }
        (gen, build(&db).map_err(db_err)?)
    };
    let (plain, packed) = tokio::task::spawn_blocking(move || {
        let plain = Bytes::from(serde_json::to_vec(&value).unwrap_or_default());
        let packed = (plain.len() >= GZIP_MIN).then(|| gzip_level(&plain, 6)).flatten().map(Bytes::from);
        (plain, packed)
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))?;
    if let Some(g) = gen {
        let mut c = CACHE.lock().unwrap();
        c.retain(|e| e.1 != key);
        c.push((g, key, plain.clone(), packed.clone()));
    }
    Ok(respond(plain, packed))
}

/// Albums of the whole library; `out` (a JSON list of ids) leaves those songs out, so counts,
/// covers and dates come from the rest and an album made only of them is gone.
fn albums_rows(db: &Connection, out: &str) -> rusqlite::Result<Value> {
    let mut s = db.prepare_cached(
        "SELECT album, COALESCE(NULLIF(album_artist,''), artist) AS artist, COUNT(*), MIN(year),
                COALESCE(MIN(CASE WHEN has_cover THEN id END), MIN(id)), MAX(added)
         FROM tracks WHERE album <> '' AND id NOT IN (SELECT value FROM json_each(?1))
         GROUP BY album COLLATE NOCASE, COALESCE(NULLIF(album_artist,''), artist) COLLATE NOCASE
         ORDER BY artist COLLATE NOCASE, MIN(year), album COLLATE NOCASE",
    )?;
    let rows: Vec<Value> = s
        .query_map([out], |r| {
            Ok(json!({ "album": r.get::<_, String>(0)?, "artist": r.get::<_, String>(1)?, "tracks": r.get::<_, i64>(2)?,
                "year": r.get::<_, Option<i64>>(3)?, "cover_id": r.get::<_, i64>(4)?, "added": r.get::<_, i64>(5)? }))
        })?
        .filter_map(Result::ok)
        .collect();
    Ok(json!(rows))
}

/// Artists of the whole library, without the songs in `out` (like albums_rows).
fn artists_rows(db: &Connection, out: &str) -> rusqlite::Result<Value> {
    let mut s = db.prepare_cached(
        "SELECT artist, COUNT(*), COUNT(DISTINCT NULLIF(album,'')), COALESCE(MIN(CASE WHEN has_cover THEN id END), MIN(id))
         FROM tracks WHERE artist <> '' AND id NOT IN (SELECT value FROM json_each(?1))
         GROUP BY artist COLLATE NOCASE ORDER BY artist COLLATE NOCASE",
    )?;
    let rows: Vec<Value> = s
        .query_map([out], |r| {
            Ok(json!({ "name": r.get::<_, String>(0)?, "tracks": r.get::<_, i64>(1)?, "albums": r.get::<_, i64>(2)?, "cover_id": r.get::<_, i64>(3)? }))
        })?
        .filter_map(Result::ok)
        .collect();
    Ok(json!(rows))
}

/// Albums (lower-case album, artist, like NOCASE) made only of the songs in `out`: two grouped queries,
/// one over the left-out songs and one over the rest of their albums.
fn gone_albums(db: &Connection, out: &str) -> HashSet<(String, String)> {
    if out == "[]" {
        return HashSet::new();
    }
    let q = |sql: &str| -> HashSet<(String, String)> {
        db.prepare_cached(sql)
            .and_then(|mut s| Ok(s.query_map([out], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.filter_map(Result::ok).collect()))
            .unwrap_or_default()
    };
    let hit = q("SELECT DISTINCT lower(album), lower(COALESCE(NULLIF(album_artist,''), artist)) FROM tracks
                 WHERE album <> '' AND id IN (SELECT value FROM json_each(?1))");
    let kept = q("SELECT DISTINCT lower(album), lower(COALESCE(NULLIF(album_artist,''), artist)) FROM tracks
                  WHERE id NOT IN (SELECT value FROM json_each(?1))
                  AND lower(album) IN (SELECT lower(album) FROM tracks WHERE album <> '' AND id IN (SELECT value FROM json_each(?1)))");
    hit.difference(&kept).cloned().collect()
}

/// The own songs this user left out of the taste profile, as a sorted JSON id list ("[]" for none).
fn left_out_list(db: &Connection, user_id: i64) -> String {
    let mut v: Vec<i64> = crate::recommend::excluded(db, user_id).into_iter().collect();
    v.sort_unstable();
    id_list(&v)
}

/// A whole-library list for this user. Nothing left out: the shared cached form. Songs left out of
/// the taste profile: built without them, kept (with its gzip form) per user until the song index,
/// a setting, a like or a playlist changes. `?all=1` (typed search, finding an artist by name) gets
/// the full list.
async fn lib_list(st: St, user_id: i64, headers: HeaderMap, all: bool, key: &'static str, build: fn(&Connection, &str) -> rusqlite::Result<Value>) -> Result<Response, ApiError> {
    use axum::body::Bytes;
    type Entry = (i64, &'static str, (i64, i64, i64), Bytes, Option<Bytes>);
    static OWN: Mutex<Vec<Entry>> = Mutex::new(Vec::new());
    let wants = headers.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(accepts_gzip);
    let respond = |plain: Bytes, packed: Option<Bytes>| match packed {
        Some(p) if wants => {
            ([(header::CONTENT_TYPE, "application/json"), (header::CONTENT_ENCODING, "gzip"), (header::VARY, "Accept-Encoding")], p).into_response()
        }
        _ => ([(header::CONTENT_TYPE, "application/json"), (header::VARY, "Accept-Encoding")], plain).into_response(),
    };
    if !all {
        let st2 = st.clone();
        let own = blocking(move || {
            let db = st2.db.lock().unwrap();
            let gen = if cfg!(test) { None } else { crate::db::excl_key(&db) };
            if let Some(g) = gen {
                if let Some(e) = OWN.lock().unwrap().iter().find(|e| e.0 == user_id && e.1 == key && e.2 == g) {
                    return Ok(Some((None, Some((e.3.clone(), e.4.clone())))));
                }
            }
            let out = left_out_list(&db, user_id);
            if out == "[]" {
                return Ok(None);
            }
            Ok(Some((Some((gen, build(&db, &out).map_err(db_err)?)), None)))
        })
        .await?;
        match own {
            Some((_, Some((plain, packed)))) => return Ok(respond(plain, packed)),
            Some((Some((gen, value)), None)) => {
                let (plain, packed) = tokio::task::spawn_blocking(move || {
                    let plain = Bytes::from(serde_json::to_vec(&value).unwrap_or_default());
                    let packed = (plain.len() >= GZIP_MIN).then(|| gzip_level(&plain, 6)).flatten().map(Bytes::from);
                    (plain, packed)
                })
                .await
                .map_err(|_| ApiError::new(500, "error"))?;
                if let Some(g) = gen {
                    let mut c = OWN.lock().unwrap();
                    // a newer list stored meanwhile wins over this one
                    if c.iter().any(|e| e.2 .0 == g.0 && (e.2 .1, e.2 .2) > (g.1, g.2)) {
                        return Ok(respond(plain, packed));
                    }
                    c.retain(|e| e.2 == g && !(e.0 == user_id && e.1 == key));
                    c.truncate(63);
                    c.push((user_id, key, g, plain.clone(), packed.clone()));
                }
                return Ok(respond(plain, packed));
            }
            _ => {}
        }
    }
    lib_json(&st, &headers, key, move |db| build(db, "[]")).await
}

async fn albums(State(st): State<St>, Auth(u, _): Auth, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Result<Response, ApiError> {
    let all = q.get("all").map(String::as_str) == Some("1");
    lib_list(st, u.id, headers, all, "albums", albums_rows).await
}

async fn album(
    State(st): State<St>,
    Auth(u, _): Auth,
    Query(q): Query<HashMap<String, String>>,
) -> R {
    let album = q.get("album").cloned().unwrap_or_default();
    let artist = q.get("artist").cloned().unwrap_or_default();
    let db = st.db.lock().unwrap();
    let rows = query_tracks(
        &db,
        &format!(
            "SELECT {TRACK_COLS} FROM tracks WHERE album = ? COLLATE NOCASE AND COALESCE(NULLIF(album_artist,''), artist) = ? COLLATE NOCASE
             ORDER BY disc_no, track_no, title COLLATE NOCASE"
        ),
        &[album.clone().into(), artist.clone().into()],
    );
    Ok(Json(
        json!({ "album": album, "artist": artist, "tracks": with_likes(&db, &u, rows) }),
    ))
}

async fn artists(State(st): State<St>, Auth(u, _): Auth, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Result<Response, ApiError> {
    let all = q.get("all").map(String::as_str) == Some("1");
    lib_list(st, u.id, headers, all, "artists", artists_rows).await
}

async fn artist(
    State(st): State<St>,
    Auth(u, _): Auth,
    Query(q): Query<HashMap<String, String>>,
) -> R {
    let name = q.get("name").cloned().unwrap_or_default();
    let db = st.db.lock().unwrap();
    let rows = query_tracks(
        &db,
        &format!(
            "SELECT {TRACK_COLS} FROM tracks WHERE artist = ? COLLATE NOCASE OR album_artist = ? COLLATE NOCASE
             ORDER BY year, album COLLATE NOCASE, disc_no, track_no"
        ),
        &[name.clone().into(), name.clone().into()],
    );
    // play counts of this artist's songs only, not of the whole history
    let ids: Vec<i64> = rows.iter().filter_map(|t| t["id"].as_i64()).collect();
    let plays: HashMap<i64, i64> = db
        .prepare_cached("SELECT track_id, COUNT(*) FROM plays WHERE user_id = ? AND track_id IN (SELECT value FROM json_each(?)) GROUP BY track_id")
        .and_then(|mut s| Ok(s.query_map(params![u.id, id_list(&ids)], |r| Ok((r.get(0)?, r.get(1)?)))?.filter_map(Result::ok).collect()))
        .map_err(db_err)?;
    let mut top = rows.clone();
    top.sort_by_key(|t| {
        std::cmp::Reverse(plays.get(&t["id"].as_i64().unwrap()).copied().unwrap_or(0))
    });
    top.truncate(10);
    Ok(Json(
        json!({ "name": name, "tracks": with_likes(&db, &u, rows), "top": with_likes(&db, &u, top) }),
    ))
}

async fn stream(
    State(st): State<St>,
    _a: AuthQ,
    Path(id): Path<i64>,
    req: Request,
) -> Result<Response, ApiError> {
    serve_track(&st, id, req).await
}

pub async fn serve_track(st: &St, id: i64, req: Request) -> Result<Response, ApiError> {
    let path: String = st
        .db
        .lock()
        .unwrap()
        .query_row("SELECT path FROM tracks WHERE id = ?", [id], |r| r.get(0))
        .optional()
        .unwrap_or(None)
        .ok_or_else(nf)?;
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(ApiError::new(404, "file_missing"));
    }
    let mime = audio_type(&p).unwrap_or("application/octet-stream");
    // ServeFile handles Range, HEAD and conditional requests.
    let (parts, _) = req.into_parts();
    let mut fwd = Request::from_parts(parts, Body::empty());
    fwd.headers_mut().remove(header::IF_MODIFIED_SINCE);
    let mut res = ServeFile::new_with_mime(&p, &mime.parse().unwrap())
        .oneshot(fwd)
        .await
        .unwrap()
        .map(Body::new);
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok(res)
}

async fn cover(State(st): State<St>, _a: AuthQ, Path(id): Path<i64>, headers: axum::http::HeaderMap) -> Result<Response, ApiError> {
    // the picture belongs to the file as it is now: when a song is replaced (ids are reused), the app asks again
    let tag: Option<String> = st
        .db
        .lock()
        .unwrap()
        .query_row("SELECT path, mtime FROM tracks WHERE id = ?", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .optional()
        .unwrap_or(None)
        .map(|(p, m)| format!("\"{id}-{m}-{}\"", p.len()));
    if let (Some(tag), Some(have)) = (&tag, headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok())) {
        if have == tag {
            return Ok((axum::http::StatusCode::NOT_MODIFIED, [(header::ETAG, tag.clone()), (header::CACHE_CONTROL, "private, no-cache".to_string())]).into_response());
        }
    }
    let mut res = serve_cover(&st, id).await?;
    if let Some(tag) = tag {
        if let Ok(v) = tag.parse() {
            res.headers_mut().insert(header::ETAG, v);
        }
        res.headers_mut().insert(header::CACHE_CONTROL, axum::http::HeaderValue::from_static("private, no-cache"));
    }
    Ok(res)
}

pub async fn serve_cover(st: &St, id: i64) -> Result<Response, ApiError> {
    let row: (String, i64, bool) = st
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT path, mtime, has_cover FROM tracks WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .optional()
        .unwrap_or(None)
        .ok_or_else(nf)?;
    let st2 = st.clone();
    let c = tokio::task::spawn_blocking(move || st2.library.cover(id, &row.0, row.1, row.2))
        .await
        .ok()
        .flatten();
    let (data, mime) = c.ok_or(ApiError::new(404, "no_cover"))?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, max-age=604800"),
        ],
        data,
    )
        .into_response())
}

fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if "<>:\"/\\|?*".contains(c) || (c as u32) < 32 {
                '_'
            } else {
                c
            }
        })
        .collect();
    cleaned.trim().chars().take(180).collect()
}

async fn upload(
    State(st): State<St>,
    Auth(_, _): Auth,
    Query(q): Query<HashMap<String, String>>,
    req: Request,
) -> R {
    let dir = st
        .library
        .upload_dir
        .clone()
        .ok_or(ApiError::new(400, "no_upload_dir"))?;
    let name = safe_name(q.get("name").map(String::as_str).unwrap_or(""));
    if name.is_empty() || audio_type(std::path::Path::new(&name)).is_none() {
        return Err(ApiError::new(400, "unsupported_type"));
    }
    const MAX: u64 = 1 << 30;
    let len: u64 = req
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .unwrap_or(0);
    if len > MAX {
        return Err(ApiError::new(413, "too_large"));
    }
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| ApiError::new(500, "error"))?;
    let p = std::path::Path::new(&name);
    let (stem, ext) = (
        p.file_stem().unwrap().to_string_lossy().to_string(),
        p.extension().unwrap().to_string_lossy().to_string(),
    );
    // reserve the target name atomically, so two uploads with the same name never share a file
    let mut target = dir.join(&name);
    let mut i = 1;
    loop {
        match tokio::fs::OpenOptions::new().write(true).create_new(true).open(&target).await {
            Ok(_) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && i < 10_000 => {
                target = dir.join(format!("{stem} ({i}).{ext}"));
                i += 1;
            }
            Err(_) => return Err(ApiError::new(500, "error")),
        }
    }
    let tmp = target.with_extension(format!("{ext}.{:016x}.part", rand::random::<u64>()));
    let mut file = match tokio::fs::File::create(&tmp).await {
        Ok(f) => f,
        Err(_) => {
            tokio::fs::remove_file(&target).await.ok();
            return Err(ApiError::new(500, "error"));
        }
    };
    let mut stream = req.into_body().into_data_stream();
    let mut size = 0u64;
    let mut failed: Option<ApiError> = None;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(c) => {
                size += c.len() as u64;
                if size > MAX {
                    failed = Some(ApiError::new(413, "too_large"));
                    break;
                }
                if file.write_all(&c).await.is_err() {
                    failed = Some(ApiError::new(500, "error"));
                    break;
                }
            }
            Err(_) => {
                failed = Some(ApiError::new(400, "aborted"));
                break;
            }
        }
    }
    if failed.is_none() && file.flush().await.is_err() {
        failed = Some(ApiError::new(500, "error"));
    }
    drop(file);
    if let Some(e) = failed {
        tokio::fs::remove_file(&tmp).await.ok();
        tokio::fs::remove_file(&target).await.ok();
        return Err(e);
    }
    if tokio::fs::rename(&tmp, &target).await.is_err() {
        tokio::fs::remove_file(&tmp).await.ok();
        tokio::fs::remove_file(&target).await.ok();
        return Err(ApiError::new(500, "error"));
    }
    let st2 = st.clone();
    let t2 = target.clone();
    let id =
        tokio::task::spawn_blocking(move || st2.library.add_file(&st2.db.lock().unwrap(), &t2))
            .await
            .ok()
            .flatten();
    let Some(id) = id else {
        if let Err(e) = tokio::fs::remove_file(&target).await {
            eprintln!("upload: could not index or remove {}: {e}", target.display());
        }
        return Err(ApiError::new(500, "error"));
    };
    st.rec.invalidate();
    let db = st.db.lock().unwrap();
    let (title, artist): (String, String) = db
        .query_row("SELECT title, artist FROM tracks WHERE id = ?", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| ApiError::new(500, "error"))?;
    Ok(Json(json!({ "id": id, "title": title, "artist": artist })))
}

// ---------- likes ----------
async fn likes(State(st): State<St>, Auth(u, _): Auth) -> R {
    let db = st.db.lock().unwrap();
    let mut s = db
        .prepare("SELECT track_id FROM likes WHERE user_id = ? ORDER BY created DESC")
        .unwrap();
    let ids: Vec<i64> = s
        .query_map([u.id], |r| r.get(0))
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    Ok(Json(json!(with_likes(&db, &u, tracks_by_ids(&db, &ids)))))
}
async fn like(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    let db = st.db.lock().unwrap();
    let exists: Option<i64> = db
        .query_row("SELECT 1 FROM tracks WHERE id = ?", [id], |r| r.get(0))
        .optional()
        .unwrap_or(None);
    exists.ok_or_else(nf)?;
    db.execute(
        "INSERT OR IGNORE INTO likes (user_id, track_id, created) VALUES (?,?,?)",
        params![u.id, id, now_ms()],
    )
    .map_err(db_err)?;
    Ok(Json(json!({ "liked": true })))
}
async fn unlike(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    st.db
        .lock()
        .unwrap()
        .execute(
            "DELETE FROM likes WHERE user_id = ? AND track_id = ?",
            params![u.id, id],
        )
        .map_err(db_err)?;
    Ok(Json(json!({ "liked": false })))
}

// ---------- playlists ----------
fn own_playlist(db: &Connection, u: &User, id: i64) -> Result<(i64, String), ApiError> {
    let row: Option<(i64, String, i64)> = db
        .query_row(
            "SELECT id, name, user_id FROM playlists WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .unwrap_or(None);
    match row {
        Some((id, name, uid)) if uid == u.id => Ok((id, name)),
        _ => Err(nf()),
    }
}
/// A playlist the user may listen to and add songs to: their own, or one they were invited to.
/// Returns id, name, and whether they own it.
fn open_playlist(db: &Connection, u: &User, id: i64) -> Result<(i64, String, bool), ApiError> {
    if let Ok((id, name)) = own_playlist(db, u, id) {
        return Ok((id, name, true));
    }
    db.query_row(
        "SELECT p.id, p.name FROM playlists p JOIN playlist_members m ON m.playlist_id = p.id WHERE p.id = ? AND m.user_id = ?",
        params![id, u.id],
        |r| Ok((r.get(0)?, r.get(1)?, false)),
    )
    .optional()
    .unwrap_or(None)
    .ok_or_else(nf)
}
/// Owner or contributor: may change the songs. Listeners may only listen.
fn can_edit(db: &Connection, u: &User, id: i64) -> bool {
    own_playlist(db, u, id).is_ok()
        || db
            .query_row("SELECT role FROM playlist_members WHERE playlist_id = ? AND user_id = ?", params![id, u.id], |r| r.get::<_, String>(0))
            .map(|r| r != "listen")
            .unwrap_or(false)
}
fn edit_playlist(db: &Connection, u: &User, id: i64) -> Result<(i64, String, bool), ApiError> {
    let r = open_playlist(db, u, id)?;
    if !can_edit(db, u, r.0) {
        return Err(ApiError::new(403, "read_only"));
    }
    Ok(r)
}
/// A read error is returned (not a shorter list), so a caller never writes back a truncated playlist.
fn playlist_ids(db: &Connection, id: i64) -> Result<Vec<i64>, ApiError> {
    let mut s = db
        .prepare("SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY pos")
        .map_err(db_err)?;
    let rows = s.query_map([id], |r| r.get(0)).map_err(db_err)?;
    rows.collect::<rusqlite::Result<Vec<i64>>>().map_err(db_err)
}
pub const PLAYLIST_MAX: usize = 5000;
/// Replaces the tracks of a playlist. On any error nothing changes (the transaction rolls back).
pub fn set_playlist_tracks(db: &mut Connection, id: i64, ids: &[i64]) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    write_playlist_tracks(&tx, id, ids)?;
    tx.commit()
}
/// The writing part of [`set_playlist_tracks`], for a caller that already holds a transaction.
pub fn write_playlist_tracks(db: &Connection, id: i64, ids: &[i64]) -> rusqlite::Result<()> {
    db.execute("DELETE FROM playlist_tracks WHERE playlist_id = ?", [id])?;
    for (i, t) in ids.iter().take(PLAYLIST_MAX).enumerate() {
        db.execute(
            "INSERT INTO playlist_tracks (playlist_id, pos, track_id) VALUES (?,?,?)",
            params![id, i as i64, t],
        )?;
    }
    db.execute(
        "UPDATE playlists SET updated = ? WHERE id = ?",
        params![now_ms(), id],
    )?;
    Ok(())
}
pub fn db_err(e: rusqlite::Error) -> ApiError {
    eprintln!("database error: {e}");
    ApiError::new(500, "error")
}
/// Keeps only ids of existing tracks. A query error is returned (not an empty list),
/// so a caller never replaces playlist contents based on a failed lookup.
fn valid_ids(db: &Connection, ids: &[i64]) -> Result<Vec<i64>, ApiError> {
    let mut ok: HashSet<i64> = HashSet::new();
    for chunk in ids.chunks(500) {
        let q = format!("SELECT id FROM tracks WHERE id IN ({})", vec!["?"; chunk.len()].join(","));
        let mut st = db.prepare(&q).map_err(db_err)?;
        let rows = st.query_map(params_from_iter(chunk.iter()), |r| r.get::<_, i64>(0)).map_err(db_err)?;
        for r in rows {
            ok.insert(r.map_err(db_err)?);
        }
    }
    Ok(ids.iter().copied().filter(|i| ok.contains(i)).collect())
}

async fn playlists(State(st): State<St>, Auth(u, _): Auth) -> R {
    let db = st.db.lock().unwrap();
    let mut s = db
        .prepare(
            "SELECT p.id, p.name, p.updated, COUNT(pt.track_id), MIN(pt.track_id),
                    (SELECT updated FROM art WHERE kind = 'playlist' AND ref_id = p.id),
                    p.description, p.user_id = ?1, (SELECT name FROM users WHERE id = p.user_id),
                    (SELECT COUNT(*) FROM playlist_members WHERE playlist_id = p.id),
                    p.user_id = ?1 OR EXISTS (SELECT 1 FROM playlist_members WHERE playlist_id = p.id AND user_id = ?1 AND role != 'listen')
             FROM playlists p LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
             WHERE p.user_id = ?1 OR p.id IN (SELECT playlist_id FROM playlist_members WHERE user_id = ?1)
             GROUP BY p.id ORDER BY p.updated DESC",
        )
        .unwrap();
    let rows: Vec<Value> = s
        .query_map([u.id], |r| {
            Ok(json!({ "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "updated": r.get::<_, i64>(2)?,
                "tracks": r.get::<_, i64>(3)?, "cover_id": r.get::<_, Option<i64>>(4)?, "art": r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                "description": r.get::<_, String>(6)?, "mine": r.get::<_, bool>(7)?, "owner": r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                "members": r.get::<_, i64>(9)?, "canEdit": r.get::<_, bool>(10)? }))
        })
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    Ok(Json(json!(rows)))
}
async fn create_playlist(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let b: PlaylistBody = body_json(req).await?;
    let name: String = b.name.unwrap_or_default().trim().chars().take(80).collect();
    if name.is_empty() {
        return Err(ApiError::new(400, "name_required"));
    }
    let mut db = st.db.lock().unwrap();
    let now = now_ms();
    let ids = match b.track_ids {
        Some(ids) => Some(valid_ids(&db, &to_ids(&ids))?),
        None => None,
    };
    if ids.as_ref().is_some_and(|i| i.len() > PLAYLIST_MAX) {
        return Err(ApiError::new(409, "playlist_full"));
    }
    let tx = db.transaction().map_err(db_err)?;
    tx.execute(
        "INSERT INTO playlists (user_id, name, description, created, updated) VALUES (?,?,?,?,?)",
        params![u.id, name, b.description.as_deref().unwrap_or("").trim().chars().take(300).collect::<String>(), now, now],
    )
    .map_err(db_err)?;
    let id = tx.last_insert_rowid();
    for (i, t) in ids.unwrap_or_default().iter().take(PLAYLIST_MAX).enumerate() {
        tx.execute("INSERT INTO playlist_tracks (playlist_id, pos, track_id) VALUES (?,?,?)", params![id, i as i64, t])
            .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)?;
    Ok(Json(json!({ "id": id, "name": name })))
}
async fn get_playlist(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    let db = st.db.lock().unwrap();
    let (id, name, mine) = open_playlist(&db, &u, id)?;
    let ids = playlist_ids(&db, id)?;
    let (description, owner): (String, String) = db
        .query_row(
            "SELECT p.description, COALESCE((SELECT name FROM users WHERE id = p.user_id), '') FROM playlists p WHERE p.id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or_default();
    let mut s = db
        .prepare("SELECT u.id, u.name, m.role FROM playlist_members m JOIN users u ON u.id = m.user_id WHERE m.playlist_id = ? ORDER BY m.added")
        .unwrap();
    let members: Vec<Value> = s
        .query_map([id], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "role": r.get::<_, String>(2)? })))
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    Ok(Json(
        json!({ "id": id, "name": name, "description": description, "mine": mine, "owner": owner, "members": members, "canEdit": can_edit(&db, &u, id),
            "art": crate::ext::art_version(&db, "playlist", id), "tracks": with_likes(&db, &u, tracks_by_ids(&db, &ids)) }),
    ))
}
/// The owner removes a collaborator, or a collaborator leaves.
async fn remove_member(State(st): State<St>, Auth(u, _): Auth, Path((id, uid)): Path<(i64, i64)>) -> R {
    let db = st.db.lock().unwrap();
    let (id, _, mine) = open_playlist(&db, &u, id)?;
    if !mine && uid != u.id {
        return Err(nf());
    }
    db.execute("DELETE FROM playlist_members WHERE playlist_id = ? AND user_id = ?", params![id, uid]).map_err(db_err)?;
    Ok(Json(json!({ "ok": true })))
}
/// The owner makes someone a contributor ('edit') or a listener ('listen').
async fn set_member_role(State(st): State<St>, Auth(u, _): Auth, Path((id, uid)): Path<(i64, i64)>, req: Request) -> R {
    let v: Value = body_json(req).await?;
    let role = match v["role"].as_str() {
        Some("edit") => "edit",
        Some("listen") => "listen",
        _ => return Err(ApiError::new(400, "bad_role")),
    };
    let db = st.db.lock().unwrap();
    let (id, _) = own_playlist(&db, &u, id)?;
    let n = db
        .execute("UPDATE playlist_members SET role = ? WHERE playlist_id = ? AND user_id = ?", params![role, id, uid])
        .map_err(db_err)?;
    if n == 0 {
        return Err(nf());
    }
    Ok(Json(json!({ "ok": true, "role": role })))
}
async fn update_playlist(
    State(st): State<St>,
    Auth(u, _): Auth,
    Path(id): Path<i64>,
    req: Request,
) -> R {
    let b: PlaylistBody = body_json(req).await?;
    // the database work blocks: off the async workers
    tokio::task::spawn_blocking(move || -> R {
        let mut db = st.db.lock().unwrap();
        let (id, _, mine) = open_playlist(&db, &u, id)?;
        // check the songs before anything is written, so a refused request changes nothing
        let ids = match b.track_ids {
            Some(ids) => {
                if !can_edit(&db, &u, id) {
                    return Err(ApiError::new(403, "read_only"));
                }
                let ids = valid_ids(&db, &to_ids(&ids))?;
                if ids.len() > PLAYLIST_MAX {
                    return Err(ApiError::new(409, "playlist_full"));
                }
                Some(ids)
            }
            None => None,
        };
        // name, description and songs change together or not at all
        let tx = db.transaction().map_err(db_err)?;
        if mine {
            if let Some(n) = b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
                let n: String = n.chars().take(80).collect();
                tx.execute("UPDATE playlists SET name = ?, updated = ? WHERE id = ?", params![n, now_ms(), id]).map_err(db_err)?;
            }
            if let Some(d) = b.description.as_deref() {
                let d: String = d.trim().chars().take(300).collect();
                tx.execute("UPDATE playlists SET description = ?, updated = ? WHERE id = ?", params![d, now_ms(), id]).map_err(db_err)?;
            }
        }
        if let Some(ids) = ids {
            write_playlist_tracks(&tx, id, &ids).map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(Json(json!({ "ok": true })))
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))?
}
async fn add_to_playlist(
    State(st): State<St>,
    Auth(u, _): Auth,
    Path(id): Path<i64>,
    req: Request,
) -> R {
    let b: PlaylistBody = body_json(req).await?;
    let mut db = st.db.lock().unwrap();
    let (id, _, _) = edit_playlist(&db, &u, id)?;
    let mut ids = playlist_ids(&db, id)?;
    ids.extend(valid_ids(&db, &to_ids(&b.track_ids.unwrap_or_default()))?);
    if ids.len() > PLAYLIST_MAX {
        return Err(ApiError::new(409, "playlist_full"));
    }
    set_playlist_tracks(&mut db, id, &ids).map_err(db_err)?;
    Ok(Json(json!({ "ok": true })))
}
/// Which places of a list to remove for the wished `(place, entry)` pairs, like Spotify's
/// "Remove from this playlist": the entry at its shown place, or, if the list changed since it was
/// shown (another device, a contributor), the same entry nearest to that place. Each place once.
pub fn pick_removals<K: PartialEq>(list: &[K], wished: &[(usize, K)]) -> Vec<usize> {
    let mut out = std::collections::BTreeSet::new();
    // exact hits first, so a moved entry never takes the place another wish matches exactly
    let mut rest = Vec::new();
    for (at, key) in wished {
        if list.get(*at).is_some_and(|k| k == key) && out.insert(*at) {
            continue;
        }
        rest.push((*at, key));
    }
    for (at, key) in rest {
        let hit = list
            .iter()
            .enumerate()
            .filter(|(i, k)| *k == key && !out.contains(i))
            .min_by_key(|(i, _)| i.abs_diff(at))
            .map(|(i, _)| i);
        if let Some(i) = hit {
            out.insert(i);
        }
    }
    out.into_iter().collect()
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct RemoveBody {
    items: Vec<RemoveItem>,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct RemoveItem {
    pos: usize,
    id: i64,
}
/// Remove single songs from a playlist (owner and contributors).
async fn remove_from_playlist(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>, req: Request) -> R {
    let b: RemoveBody = body_json(req).await?;
    if b.items.is_empty() || b.items.len() > 100 {
        return Err(ApiError::new(400, "bad_items"));
    }
    tokio::task::spawn_blocking(move || -> R {
        let mut db = st.db.lock().unwrap();
        let (id, _, _) = edit_playlist(&db, &u, id)?;
        let mut ids = playlist_ids(&db, id)?;
        let wished: Vec<(usize, i64)> = b.items.iter().map(|x| (x.pos, x.id)).collect();
        let gone = pick_removals(&ids, &wished);
        for i in gone.iter().rev() {
            ids.remove(*i);
        }
        if !gone.is_empty() {
            set_playlist_tracks(&mut db, id, &ids).map_err(db_err)?;
        }
        Ok(Json(json!({ "ok": true, "removed": gone.len(), "left": ids.len() })))
    })
    .await
    .map_err(|_| ApiError::new(500, "error"))?
}
async fn delete_playlist(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    let db = st.db.lock().unwrap();
    let (id, _) = own_playlist(&db, &u, id)?;
    db.execute("DELETE FROM playlists WHERE id = ?", [id]).map_err(db_err)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- events + recommendations ----------
async fn events(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let v: Value = body_json(req).await?;
    let list: Vec<EventIn> = if let Some(arr) = v.get("events").and_then(Value::as_array) {
        arr.iter()
            .filter_map(|e| serde_json::from_value(e.clone()).ok())
            .collect()
    } else {
        serde_json::from_value(v).ok().into_iter().collect()
    };
    let mut db = st.db.lock().unwrap();
    let tx = db.transaction().map_err(db_err)?;
    let now = now_ms();
    let mut n = 0;
    for e in list.into_iter().take(200) {
        let f = |v: &Value| v.as_f64().unwrap_or(0.0).max(0.0);
        let ts = e.ts.as_i64().filter(|t| now.abs_diff(*t) < 30 * 86_400_000).unwrap_or(now);
        if e.song.is_object() {
            if crate::taste::record(&tx, u.id, &e.song, &e.kind, f(&e.played), f(&e.duration), ts).map_err(db_err)? {
                n += 1;
            }
            continue;
        }
        let Some(id) = to_ids(&[e.track_id]).first().copied() else {
            continue;
        };
        if !["complete", "skip", "partial"].contains(&e.kind.as_str()) {
            continue;
        }
        let exists: Option<i64> = tx
            .prepare_cached("SELECT 1 FROM tracks WHERE id = ?")
            .and_then(|mut s| s.query_row([id], |r| r.get(0)).optional())
            .unwrap_or(None);
        if exists.is_none() {
            continue;
        }
        tx.prepare_cached("INSERT INTO plays (user_id, track_id, ts, played, duration, kind) VALUES (?,?,?,?,?,?)")
            .and_then(|mut s| s.execute(params![u.id, id, ts, f(&e.played), f(&e.duration), e.kind]))
            .map_err(db_err)?;
        n += 1;
    }
    tx.commit().map_err(db_err)?;
    Ok(Json(json!({ "saved": n })))
}

async fn history(
    State(st): State<St>,
    Auth(u, _): Auth,
    Query(q): Query<HashMap<String, String>>,
) -> R {
    let limit = int(q.get("limit"), 50, 1, 500);
    let db = st.db.lock().unwrap();
    let mut s = db
        .prepare("SELECT track_id, ts, kind FROM plays WHERE user_id = ? ORDER BY ts DESC LIMIT ?")
        .unwrap();
    let rows: Vec<(i64, i64, String)> = s
        .query_map(params![u.id, limit], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    let ids: Vec<i64> = rows
        .iter()
        .map(|r| r.0)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let tracks: HashMap<i64, Value> = with_likes(&db, &u, tracks_by_ids(&db, &ids))
        .into_iter()
        .map(|t| (t["id"].as_i64().unwrap(), t))
        .collect();
    let out: Vec<Value> = rows
        .into_iter()
        .filter_map(|(id, ts, kind)| {
            tracks
                .get(&id)
                .map(|t| json!({ "ts": ts, "kind": kind, "track": t }))
        })
        .collect();
    Ok(Json(json!(out)))
}

async fn rec_mix(
    State(st): State<St>,
    Auth(u, _): Auth,
    Query(q): Query<HashMap<String, String>>,
) -> R {
    let limit = int(q.get("limit"), 50, 1, 300) as usize;
    // scoring the whole library is CPU work: off the async workers
    blocking(move || {
        let db = st.db.lock().unwrap();
        let skip = crate::taste::party_library(&db, &st.rec, u.id, now_ms()).unwrap_or_default();
        let picks = st.rec.mix(&db, u.id, limit, &skip);
        Ok(Json(json!(rec_tracks(&db, &u, &picks))))
    })
    .await
}

/// Runs a handler body on the blocking pool (whole-library work that would stall other requests).
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, ApiError> + Send + 'static) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(f).await.map_err(|_| ApiError::new(500, "error"))?
}
async fn rec_radio(
    State(st): State<St>,
    Auth(u, _): Auth,
    Path(id): Path<i64>,
    Query(q): Query<HashMap<String, String>>,
) -> R {
    let limit = int(q.get("limit"), 50, 1, 300) as usize;
    let exclude: HashSet<i64> = q
        .get("exclude")
        .map(|s| s.split(',').filter_map(|x| x.parse().ok()).collect())
        .unwrap_or_default();
    blocking(move || {
        let db = st.db.lock().unwrap();
        let picks = st.rec.radio(&db, u.id, id, limit, &exclude);
        Ok(Json(json!(rec_tracks(&db, &u, &picks))))
    })
    .await
}
async fn rec_similar(State(st): State<St>, Auth(u, _): Auth, Path(id): Path<i64>) -> R {
    blocking(move || {
        let db = st.db.lock().unwrap();
        let ids = st.rec.similar(&db, id, 20);
        Ok(Json(json!(with_likes(&db, &u, tracks_by_ids(&db, &ids)))))
    })
    .await
}
async fn rec_shuffle(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let b: Ids = body_json(req).await?;
    let ids: Vec<i64> = to_ids(&b.ids).into_iter().take(5000).collect();
    blocking(move || {
        let db = st.db.lock().unwrap();
        Ok(Json(json!({ "ids": st.rec.shuffle(&db, u.id, &ids) })))
    })
    .await
}
async fn home(State(st): State<St>, Auth(u, _): Auth) -> R {
    blocking(move || home_now(&st, &u)).await
}
fn home_now(st: &St, u: &User) -> R {
    let db = st.db.lock().unwrap();
    // party songs nobody here listens to stay off the start page (mix and new albums)
    let skip = crate::taste::party_library(&db, &st.rec, u.id, now_ms()).unwrap_or_default();
    let (cold, recent, mix, top_artists, rediscover) = st.rec.home(&db, u.id, &skip);
    // the newest albums of the whole library: kept until the song index changes
    type Newest = ((i64, i64), Arc<Vec<Value>>);
    static NEWEST: Mutex<Option<Newest>> = Mutex::new(None);
    let gen = crate::db::lib_key(&db);
    let hit = NEWEST.lock().unwrap().as_ref().filter(|(g, _)| Some(*g) == gen).map(|(_, v)| v.clone());
    let newest = match hit {
        Some(v) => v,
        None => {
            let v: Vec<Value> = db
                .prepare_cached(
                    "SELECT album, COALESCE(NULLIF(album_artist,''), artist), MIN(id), MAX(added) AS a
                     FROM tracks WHERE album <> '' GROUP BY album, COALESCE(NULLIF(album_artist,''), artist)
                     ORDER BY a DESC LIMIT 60",
                )
                .and_then(|mut s| {
                    Ok(s.query_map([], |r| {
                        Ok(json!({ "album": r.get::<_, String>(0)?, "artist": r.get::<_, String>(1)?, "cover_id": r.get::<_, i64>(2)?, "added": r.get::<_, i64>(3)? }))
                    })?
                    .filter_map(Result::ok)
                    .collect())
                })
                .map_err(db_err)?;
            let v = Arc::new(v);
            *NEWEST.lock().unwrap() = gen.map(|g| (g, v.clone()));
            v
        }
    };
    let gone = gone_albums(&db, &left_out_list(&db, u.id));
    let new_albums: Vec<Value> = newest
        .iter()
        .filter(|a: &&Value| !a["cover_id"].as_i64().is_some_and(|id| skip.contains(&id)))
        .filter(|a: &&Value| gone.is_empty() || !gone.contains(&(a["album"].as_str().unwrap_or("").to_ascii_lowercase(), a["artist"].as_str().unwrap_or("").to_ascii_lowercase())))
        .take(12)
        .cloned()
        .collect();
    Ok(Json(json!({
        "cold": cold,
        "recent": with_likes(&db, u, tracks_by_ids(&db, &recent)),
        "mix": rec_tracks(&db, u, &mix),
        "rediscover": with_likes(&db, u, tracks_by_ids(&db, &rediscover)),
        "topArtists": top_artists,
        "newAlbums": new_albums,
    })))
}

// ---------- static web app ----------
/// Packed copies of the web app's text files, by content tag, so a start of the app moves a fraction of the bytes.
static WEB_GZ: std::sync::OnceLock<std::sync::Mutex<HashMap<String, axum::body::Bytes>>> = std::sync::OnceLock::new();
fn gzip(data: &[u8]) -> Vec<u8> {
    gzip_level(data, 6).unwrap_or_default()
}
fn gzip_level(data: &[u8], level: u32) -> Option<Vec<u8>> {
    use std::io::Write;
    let mut e = flate2::write::GzEncoder::new(Vec::with_capacity(data.len() / 6), flate2::Compression::new(level));
    e.write_all(data).ok()?;
    e.finish().ok()
}
/// Answers smaller than this are sent as they are: packing would not save a network round.
const GZIP_MIN: usize = 1400;
async fn web(State(st): State<St>, method: Method, req_headers: HeaderMap, uri: axum::http::Uri) -> Response {
    let rel = uri.path().trim_start_matches('/');
    let rel = if rel.is_empty() {
        "index.html"
    } else if rel.starts_with("s/") {
        "share.html"
    } else {
        rel
    };
    // only plain names below the web folder: no "..", ".", roots, drive letters or backslashes
    if rel.contains('\\')
        || rel.split('/').any(|s| s == ".." || s == ".")
        || !std::path::Path::new(rel).components().all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return ApiError::new(404, "not_found").into_response();
    }
    let has_ext = std::path::Path::new(rel).extension().is_some();
    use axum::body::Bytes;
    // (served name, bytes, content hash when already known)
    let loaded: Option<(String, Bytes, Option<String>)> = if let Some(dir) = st.web_dir.clone() {
        // files from WEB_DIR are read off the async workers
        let rel = rel.to_string();
        tokio::task::spawn_blocking(move || {
            let load = |name: &str| -> Option<Vec<u8>> {
                let f = dir.join(name);
                if f.is_file() {
                    return std::fs::read(f).ok();
                }
                if f.is_dir() {
                    return std::fs::read(f.join("index.html")).ok();
                }
                None
            };
            match load(&rel) {
                Some(d) => Some((rel, Bytes::from(d), None)),
                None if !has_ext => load("index.html").map(|d| ("index.html".to_string(), Bytes::from(d), None)),
                None => None,
            }
        })
        .await
        .ok()
        .flatten()
    } else {
        // built into the program: served straight from the binary, hashed at build time
        let load = |name: &str| {
            WebAssets::get(name).map(|f| {
                let hash = f.metadata.sha256_hash()[..10].iter().map(|b| format!("{b:02x}")).collect::<String>();
                let data = match f.data {
                    std::borrow::Cow::Borrowed(b) => Bytes::from_static(b),
                    std::borrow::Cow::Owned(v) => Bytes::from(v),
                };
                (data, Some(hash))
            })
        };
        match load(rel) {
            Some((d, h)) => Some((rel.to_string(), d, h)),
            None if !has_ext => load("index.html").map(|(d, h)| ("index.html".to_string(), d, h)),
            None => None,
        }
    };
    let Some((name, data, known_hash)) = loaded else {
        return ApiError::new(404, "not_found").into_response();
    };
    // a shared link: name, picture and description for the preview in Discord, WhatsApp & co.
    let (data, known_hash) = if name == "share.html" && uri.path().starts_with("/s/") {
        (Bytes::from(share_preview(&st, uri.path().trim_start_matches("/s/").trim_matches('/'), data.to_vec())), None)
    } else {
        (data, known_hash)
    };
    let mime = mime_guess::from_path(&name).first_or_octet_stream();
    let mut headers = HeaderMap::new();
    let ct = if mime.type_() == "text" || mime.subtype() == "javascript" {
        format!("{mime}; charset=utf-8")
    } else {
        mime.to_string()
    };
    headers.insert(header::CONTENT_TYPE, ct.parse().unwrap());
    // Babylon's split chunks are named by their content hash (tools/babylon/build.mjs: chunkNames 'c/[hash]'):
    // a new build gives new names, so they never need asking again. babylon.js itself keeps its name
    // over updates and is asked again (ETag) like every other file.
    // the share page's fonts (web/fonts) carry their version in the file name, like Babylon's chunks
    let immutable = (name.starts_with("vendor/babylon/c/") && name.ends_with(".js")) || (name.starts_with("fonts/") && name.ends_with(".woff2"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(if immutable { "public, max-age=31536000, immutable" } else { "no-cache" }));
    let packable = mime.type_() == "text" || matches!(mime.subtype().as_str(), "javascript" | "json" | "svg" | "xml" | "manifest+json");
    let wants_gz = req_headers.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(accepts_gzip);
    let use_gz = packable && wants_gz && data.len() > 1024;
    // a content tag: the app asks "still the same?" and gets an empty answer when nothing changed;
    // the gzip form gets its own tag, it is a different set of bytes
    let hash = known_hash.unwrap_or_else(|| {
        use sha2::Digest;
        let h = sha2::Sha256::digest(&data);
        h[..10].iter().map(|b| format!("{b:02x}")).collect::<String>()
    });
    let tag = if use_gz { format!("\"{hash}-gz\"") } else { format!("\"{hash}\"") };
    headers.insert(header::ETAG, tag.parse().unwrap());
    headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    if req_headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|x| x.trim() == tag)) {
        return (axum::http::StatusCode::NOT_MODIFIED, headers).into_response();
    }
    let data: Bytes = if use_gz {
        let cache = WEB_GZ.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
        let hit = cache.lock().unwrap().get(&tag).cloned();
        let gz = match hit {
            Some(g) => g,
            None => {
                let g = Bytes::from(gzip(&data));
                let mut c = cache.lock().unwrap();
                if c.len() > 200 {
                    c.clear();
                }
                c.insert(tag.clone(), g.clone());
                g
            }
        };
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
        gz
    } else {
        data
    };
    if method == Method::HEAD {
        headers.insert(header::CONTENT_LENGTH, data.len().into());
        return (headers, Body::empty()).into_response();
    }
    (headers, data).into_response()
}

/// Packs JSON answers for clients that accept gzip (song lists and libraries shrink about tenfold,
/// which matters on the way over the internet). Small answers and anything already packed stay as they are.
pub async fn gzip_json(req: Request, next: axum::middleware::Next) -> Response {
    // HEAD is answered like GET (same encoding and length), only without the body
    let wants = req.headers().get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(accepts_gzip);
    let res = next.run(req).await;
    if !wants || !res.status().is_success() || res.headers().contains_key(header::CONTENT_ENCODING) {
        return res;
    }
    let json = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|c| c.starts_with("application/json"));
    // only answers that are complete in memory; streams pass through
    let size = axum::body::HttpBody::size_hint(res.body()).exact();
    if !json || !size.is_some_and(|n| n >= GZIP_MIN as u64) {
        return res;
    }
    let (mut parts, body) = res.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, usize::MAX).await else {
        return ApiError::new(500, "error").into_response();
    };
    let pack = |b: &[u8]| gzip_level(b, 3);
    // big lists are packed off the async workers
    let packed = if bytes.len() > 256 << 10 {
        let b = bytes.clone();
        tokio::task::spawn_blocking(move || pack(&b)).await.ok().flatten()
    } else {
        pack(&bytes)
    };
    let Some(packed) = packed else {
        return Response::from_parts(parts, Body::from(bytes));
    };
    parts.headers.remove(header::CONTENT_LENGTH);
    parts.headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    parts.headers.append(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    Response::from_parts(parts, Body::from(packed))
}

/// Accept-Encoding allows gzip (a "gzip" or "*" entry whose q value is not 0).
fn accepts_gzip(v: &str) -> bool {
    let mut gzip: Option<bool> = None;
    let mut star: Option<bool> = None;
    for part in v.split(',') {
        let mut it = part.split(';');
        let coding = it.next().unwrap_or("").trim().to_ascii_lowercase();
        let q = it
            .filter_map(|p| p.trim().strip_prefix("q=").or_else(|| p.trim().strip_prefix("Q=")))
            .find_map(|q| q.trim().parse::<f32>().ok())
            .unwrap_or(1.0);
        match coding.as_str() {
            "gzip" | "x-gzip" => gzip = Some(q > 0.0),
            "*" => star = Some(q > 0.0),
            _ => {}
        }
    }
    gzip.or(star).unwrap_or(false)
}

fn share_preview(st: &St, token: &str, page: Vec<u8>) -> Vec<u8> {
    if token.is_empty() || token.len() > 80 || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return page;
    }
    let Ok((title, sub, _kind, locals, exts)) = crate::ext::resolve_share(&st.db.lock().unwrap(), token) else { return page };
    let esc = |s: &str| s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;");
    let base = public_url(st).unwrap_or_default();
    let image = exts.first().and_then(|e| e["cover"].as_str()).filter(|c| c.starts_with("https://")).map(String::from).or_else(|| {
        (!locals.is_empty() && !base.is_empty()).then(|| format!("{base}/api/public/{token}/cover/0"))
    });
    let mut meta = format!(
        "<meta property=\"og:type\" content=\"music.song\"><meta property=\"og:site_name\" content=\"Streyn\"><meta property=\"og:title\" content=\"{}\"><meta property=\"og:description\" content=\"{}\"><meta name=\"theme-color\" content=\"#7c5cff\"><meta name=\"twitter:card\" content=\"summary\">",
        esc(&title),
        esc(&format!("{sub} · Play on Streyn"))
    );
    if !base.is_empty() {
        meta.push_str(&format!("<meta property=\"og:url\" content=\"{}/s/{token}\">", esc(&base)));
    }
    if let Some(img) = image {
        meta.push_str(&format!("<meta property=\"og:image\" content=\"{}\">", esc(&img)));
    }
    let html = String::from_utf8_lossy(&page).to_string();
    let html = if html.contains("<meta charset=\"utf-8\">") { html.replacen("<meta charset=\"utf-8\">", &format!("<meta charset=\"utf-8\">{meta}"), 1) } else { html.replacen("<head>", &format!("<head>{meta}"), 1) };
    html.into_bytes()
}

pub fn router(st: St) -> Router {
    let api = Router::new()
        .route("/info", get(info))
        .route("/remote", put(set_remote))
        .route("/public-url", put(set_public))
        .route("/setup", post(setup))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/me", get(me).put(update_me))
        .route("/me/password", put(change_password))
        .route("/users", get(list_users).post(add_user))
        .route("/users/{id}", delete(del_user))
        .route("/library", get(library_info))
        .route("/library/scan", post(scan))
        .route("/tracks", get(tracks))
        .route("/tracks/batch", post(tracks_batch))
        .route("/tracks/{id}", get(track).delete(delete_track))
        .route("/albums", get(albums))
        .route("/album", get(album))
        .route("/artists", get(artists))
        .route("/artist", get(artist))
        .route("/stream/{id}", get(stream))
        .route("/cover/{id}", get(cover))
        .route("/upload", post(upload).layer(DefaultBodyLimit::disable()))
        .route("/likes", get(likes))
        .route("/likes/{id}", put(like).delete(unlike))
        .route("/playlists", get(playlists).post(create_playlist))
        .route(
            "/playlists/{id}",
            get(get_playlist)
                .put(update_playlist)
                .delete(delete_playlist),
        )
        .route("/playlists/{id}/tracks", post(add_to_playlist))
        .route("/playlists/{id}/tracks/remove", post(remove_from_playlist))
        .route("/playlists/{id}/members/{uid}", delete(remove_member).put(set_member_role))
        .route("/events", post(events))
        .route("/history", get(history))
        .route("/recommend/mix", get(rec_mix))
        .route("/recommend/radio/{id}", get(rec_radio))
        .route("/recommend/similar/{id}", get(rec_similar))
        .route("/recommend/shuffle", post(rec_shuffle))
        .route("/home", get(home))
        .merge(crate::ext::routes())
        .merge(crate::algo::routes())
        .merge(crate::taste::routes())
        .merge(crate::mixes::routes())
        .merge(crate::wrapped::routes())
        .merge(crate::offline::routes())
        .merge(crate::presence::routes())
        .merge(crate::update::routes())
        .merge(crate::invite::routes())
        .merge(crate::podcast::routes())
        .merge(crate::spotify::routes())
        .merge(crate::tailnet::routes())
        .fallback(|| async { ApiError::new(404, "not_found") });
    // the server on the device answers only its own pages
    let origin = if crate::local::enabled() {
        let port = std::env::var("PORT").ok().and_then(|p| p.trim().parse::<u16>().ok()).unwrap_or(8484);
        let own = [format!("http://127.0.0.1:{port}"), format!("http://localhost:{port}")];
        tower_http::cors::AllowOrigin::predicate(move |o: &HeaderValue, _| o.to_str().map(|o| own.iter().any(|x| x == o)).unwrap_or(false))
    } else {
        tower_http::cors::AllowOrigin::from(Any)
    };
    let cors = CorsLayer::new()
        .allow_origin(origin)
        .allow_methods([
            Method::GET,
            Method::HEAD,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::RANGE, header::HeaderName::from_static("x-musik-key")])
        .expose_headers([
            header::CONTENT_RANGE,
            header::CONTENT_LENGTH,
            header::ACCEPT_RANGES,
        ])
        .max_age(std::time::Duration::from_secs(86400));
    Router::new()
        .nest("/api", api.layer(axum::middleware::from_fn(gzip_json)))
        .fallback(web)
        .layer(cors)
        .layer(axum::middleware::from_fn(|req: Request, next: axum::middleware::Next| async move {
            if crate::local::enabled() && !crate::local::host_ok(req.headers().get(header::HOST).and_then(|h| h.to_str().ok())) {
                return ApiError::new(403, "forbidden").into_response();
            }
            next.run(req).await
        }))
        .layer(axum::middleware::map_response(
            |mut res: Response| async move {
                res.headers_mut().insert(
                    "x-content-type-options",
                    HeaderValue::from_static("nosniff"),
                );
                res
            },
        ))
        .with_state(st)
}

#[cfg(test)]
mod lib_hidden_tests {
    use super::*;

    #[test]
    fn library_lists_drop_left_out_albums_and_artists() {
        let db = crate::db::open(None).unwrap();
        db.execute_batch("INSERT INTO users (id, name, pass_hash, admin, created) VALUES (1,'a','x',1,0)").unwrap();
        for (id, artist, album) in [(1, "Party Band", "Saufen"), (2, "Party Band", "Saufen"), (3, "Mixed", "Half"), (4, "Mixed", "Half")] {
            db.execute(
                "INSERT INTO tracks (id, path, title, artist, album, duration, added) VALUES (?,?,?,?,?,?,?)",
                params![id, format!("/m/{id}.mp3"), format!("Song {id}"), artist, album, 200.0, 0],
            )
            .unwrap();
        }
        assert_eq!(left_out_list(&db, 1), "[]");
        // the whole "Saufen" album as a playlist, one song of "Half" by itself
        db.execute_batch("INSERT INTO playlists (id, user_id, name, created, updated) VALUES (1, 1, 'Party', 0, 0)").unwrap();
        db.execute_batch("INSERT INTO playlist_tracks (playlist_id, track_id, pos) VALUES (1, 1, 0), (1, 2, 1)").unwrap();
        let s = json!({ "tastePlaylists": [{ "ref": "playlist:1", "name": "Party" }], "tasteExclude": [{ "id": 3, "artist": "Mixed", "title": "Song 3" }, { "artist": "", "title": "Song 4" }] });
        db.execute("INSERT INTO user_settings (user_id, data) VALUES (1, ?)", [s.to_string()]).unwrap();
        let out = left_out_list(&db, 1);
        assert_eq!(out, "[1,2,3]");
        let albums = albums_rows(&db, &out).unwrap();
        assert_eq!(albums.as_array().unwrap().len(), 1);
        assert_eq!(albums[0]["album"], "Half");
        assert_eq!(albums[0]["tracks"], 1);
        assert_eq!(albums[0]["cover_id"], 4);
        let artists = artists_rows(&db, &out).unwrap();
        assert_eq!(artists.as_array().unwrap().len(), 1);
        assert_eq!(artists[0]["name"], "Mixed");
        let gone = gone_albums(&db, &out);
        assert!(gone.contains(&("saufen".to_string(), "party band".to_string())) && gone.len() == 1);
        assert_eq!(albums_rows(&db, "[]").unwrap().as_array().unwrap().len(), 2);
    }
}
