// Built-in Tailscale for the apps ("on the go"). The apps carry their own Tailscale connection
// (streyn-net); the first time they reach this server (at home, or through a Tailscale app) they
// ask here for a key, log in with it once and keep the login. With an OAuth client saved, every
// device gets its own one-time key, tagged so the tailnet policy can limit it to Streyn; the
// client secret never leaves this server. A plain auth key also works, but it is handed out as it
// is (it may be reusable), so then only admin accounts get it.
use crate::api::{admin, body_json, db_err, remote_url, ApiError, Auth, St, R};
use axum::extract::{Request, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const API: &str = "https://api.tailscale.com/api/v2";
const DEFAULT_TAG: &str = "tag:streyn-client";
/// Keys handed out per hour, for all accounts together. A household needs a handful.
const KEYS_PER_HOUR: usize = 20;

pub fn routes() -> Router<St> {
    Router::new().route("/tailnet", get(get_cfg).put(set_cfg)).route("/tailnet/enroll", post(enroll))
}

fn kv(st: &St, k: &str) -> Option<String> {
    st.db.lock().unwrap().query_row("SELECT v FROM kv WHERE k = ?", [k], |r| r.get::<_, String>(0)).ok().filter(|v| !v.is_empty())
}
fn set_kv(st: &St, k: &str, v: &str) -> Result<(), ApiError> {
    st.db
        .lock()
        .unwrap()
        .execute("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [k, v])
        .map(|_| ())
        .map_err(db_err)
}

fn mode(st: &St) -> Option<&'static str> {
    if kv(st, "ts_client_id").is_some() && kv(st, "ts_client_secret").is_some() {
        Some("oauth")
    } else if kv(st, "ts_auth_key").is_some() {
        Some("key")
    } else {
        None
    }
}
fn tag(st: &St) -> String {
    kv(st, "ts_tag").unwrap_or_else(|| DEFAULT_TAG.to_string())
}
/// Whether apps can get a key here: a way to make keys and an address in the tailnet.
pub fn ready(st: &St) -> bool {
    mode(st).is_some() && remote_url(st).is_some()
}

fn valid_tag(t: &str) -> bool {
    t.len() <= 60 && t.strip_prefix("tag:").is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

async fn get_cfg(State(st): State<St>, Auth(u, _): Auth) -> R {
    admin(&u)?;
    // secrets are never sent back, only whether they are there
    Ok(Json(json!({
        "mode": mode(&st),
        "clientId": kv(&st, "ts_client_id"),
        "tag": tag(&st),
        "remote": remote_url(&st),
        "ready": ready(&st),
    })))
}

async fn set_cfg(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    admin(&u)?;
    let v: Value = body_json(req).await?;
    let s = |k: &str| v[k].as_str().map(|x| x.trim().to_string());
    if v["clear"].as_bool() == Some(true) {
        for k in ["ts_client_id", "ts_client_secret", "ts_auth_key"] {
            set_kv(&st, k, "")?;
        }
        return get_cfg(State(st), Auth(u, String::new())).await;
    }
    let new_tag = s("tag").filter(|t| !t.is_empty());
    if new_tag.as_deref().is_some_and(|t| !valid_tag(t)) {
        return Err(ApiError::new(400, "bad_tag"));
    }
    let id = s("clientId").unwrap_or_default();
    let secret = s("clientSecret").unwrap_or_default();
    let key = s("authKey").unwrap_or_default();
    if id.len() > 200 || secret.len() > 300 || !secret.is_empty() && !secret.starts_with("tskey-client-") {
        return Err(ApiError::new(400, "bad_secret"));
    }
    if !key.is_empty() && (key.len() > 300 || !key.starts_with("tskey-auth-")) {
        return Err(ApiError::new(400, "bad_key"));
    }
    // the client as it would be after saving: tried first (with the tag), saved only when Tailscale
    // accepts it, so a wrong secret shows up here and not on a phone far from home
    let cid = if id.is_empty() { kv(&st, "ts_client_id") } else { Some(id.clone()) };
    let csec = if secret.is_empty() { kv(&st, "ts_client_secret") } else { Some(secret.clone()) };
    let t = new_tag.clone().unwrap_or_else(|| tag(&st));
    // tried only when something of the client really changes (the form always sends id and tag along)
    let id_new = !id.is_empty() && kv(&st, "ts_client_id").as_deref() != Some(id.as_str());
    let tag_new = new_tag.as_deref().is_some_and(|n| n != tag(&st)) && key.is_empty() && mode(&st) == Some("oauth");
    let changes_client = id_new || !secret.is_empty() || tag_new;
    if changes_client {
        if let (Some(cid), Some(csec)) = (cid, csec) {
            let t = t.clone();
            tokio::task::spawn_blocking(move || token(&cid, &csec).and_then(|tok| mint(&tok, &t, true)))
                .await
                .map_err(|_| ApiError::new(500, "internal"))??;
        }
    }
    if let Some(t) = &new_tag {
        set_kv(&st, "ts_tag", t)?;
    }
    if !id.is_empty() {
        set_kv(&st, "ts_client_id", &id)?;
    }
    if !secret.is_empty() {
        set_kv(&st, "ts_client_secret", &secret)?;
    }
    if !key.is_empty() {
        set_kv(&st, "ts_auth_key", &key)?;
    }
    get_cfg(State(st), Auth(u, String::new())).await
}

static HANDED_OUT: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
fn refund() {
    HANDED_OUT.lock().unwrap().pop();
}
fn budget() -> bool {
    let mut l = HANDED_OUT.lock().unwrap();
    l.retain(|t| t.elapsed() < Duration::from_secs(3600));
    if l.len() >= KEYS_PER_HOUR {
        return false;
    }
    l.push(Instant::now());
    true
}

/// A key for this device's own Tailscale connection, plus the server's address in the tailnet.
async fn enroll(State(st): State<St>, Auth(u, _): Auth) -> R {
    let target = remote_url(&st).ok_or(ApiError::new(409, "no_remote"))?;
    let m = mode(&st).ok_or(ApiError::new(409, "not_set_up"))?;
    // a plain auth key may be reusable: only for admins, invited listeners need the OAuth client
    if m == "key" {
        admin(&u)?;
    }
    if !budget() {
        return Err(ApiError::new(429, "too_many"));
    }
    let key = match m {
        "oauth" => {
            let (cid, csec, t) = (kv(&st, "ts_client_id").unwrap_or_default(), kv(&st, "ts_client_secret").unwrap_or_default(), tag(&st));
            let r = tokio::task::spawn_blocking(move || token(&cid, &csec).and_then(|tok| mint(&tok, &t, false)))
                .await
                .map_err(|_| ApiError::new(500, "internal"))?;
            r.inspect_err(|_| refund())?
        }
        _ => kv(&st, "ts_auth_key").unwrap_or_default(),
    };
    Ok(Json(json!({ "key": key, "target": target })))
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(20)).build()
}

/// Access token for the OAuth client (valid for an hour; fetched per key, keys are rare).
fn token(id: &str, secret: &str) -> Result<String, ApiError> {
    let res = agent()
        .post(&format!("{API}/oauth/token"))
        .send_form(&[("client_id", id), ("client_secret", secret), ("grant_type", "client_credentials")])
        .map_err(|e| ts_err("token", e))?;
    let v: Value = res.into_json().map_err(|_| ApiError::new(502, "tailscale_bad_answer"))?;
    v["access_token"].as_str().map(str::to_string).ok_or(ApiError::new(502, "tailscale_bad_answer"))
}

/// A one-time, pre-approved key for one device with the Streyn tag. `check` makes a key that
/// expires at once (only to test the saved client).
fn mint(token: &str, tag: &str, check: bool) -> Result<String, ApiError> {
    let body = json!({
        "capabilities": { "devices": { "create": {
            "reusable": false, "ephemeral": false, "preauthorized": true, "tags": [tag]
        } } },
        "expirySeconds": if check { 60 } else { 3600 },
        "description": if check { "Streyn check" } else { "Streyn app" },
    });
    let res = agent()
        .post(&format!("{API}/tailnet/-/keys"))
        .set("Authorization", &format!("Bearer {token}"))
        .send_json(body)
        .map_err(|e| ts_err("keys", e))?;
    let v: Value = res.into_json().map_err(|_| ApiError::new(502, "tailscale_bad_answer"))?;
    v["key"].as_str().map(str::to_string).ok_or(ApiError::new(502, "tailscale_bad_answer"))
}

fn ts_err(step: &str, e: ureq::Error) -> ApiError {
    match e {
        ureq::Error::Status(code, res) => {
            let msg = res.into_string().unwrap_or_default();
            eprintln!("Tailscale {step}: HTTP {code}: {}", msg.chars().take(300).collect::<String>());
            match code {
                400 if msg.contains("tag") => ApiError::new(400, "tailscale_tag"),
                401 | 403 => ApiError::new(400, "tailscale_denied"),
                _ => ApiError::new(502, "tailscale_failed"),
            }
        }
        e => {
            eprintln!("Tailscale {step}: {e}");
            ApiError::new(502, "tailscale_unreachable")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::valid_tag;
    #[test]
    fn tags() {
        assert!(valid_tag("tag:streyn-client"));
        assert!(!valid_tag("streyn"));
        assert!(!valid_tag("tag:"));
        assert!(!valid_tag("tag:a b"));
    }
}
