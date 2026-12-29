//! Spotify sign-in in the system browser. The server runs the PKCE flow and keeps the tokens
//! (including the refresh token) per user, so every app stays connected, also after a reinstall.
//!
//! 1. POST /api/spotify/start  {client_id, origin} -> {url}   (the app opens it in the browser)
//! 2. Spotify asks "connect?" and sends the browser to https://musik.labtoso.de/spotify.html,
//!    which forwards code and state to <origin>/api/spotify/callback
//! 3. The server swaps the code for tokens; the app sees it through GET /api/spotify/status
use crate::api::{body_json, ApiError, Auth, St, R};
use crate::db::now_ms;
use axum::extract::{Query, Request, State};
use axum::http::header;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

pub const REDIRECT: &str = "https://musik.labtoso.de/spotify.html";
const SCOPES: &str = "playlist-read-private playlist-read-collaborative user-library-read user-top-read user-read-recently-played user-follow-read streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state";

pub fn routes() -> Router<St> {
    Router::new()
        .route("/spotify/start", post(start))
        .route("/spotify/callback", get(callback))
        .route("/spotify/status", get(status))
        .route("/spotify/token", get(token))
        .route("/spotify/disconnect", post(disconnect))
        .route("/spotify/embed", get(embed))
        .route("/spotify/covers", get(covers))
}

struct Pending {
    user: i64,
    client: String,
    verifier: String,
    at: i64,
}
static PENDING: Mutex<Option<HashMap<String, Pending>>> = Mutex::new(None);

fn b64url(bytes: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..=c.len() {
            out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}
fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}
fn random(n: usize) -> Vec<u8> {
    use rand::RngCore;
    let mut v = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut v);
    v
}

#[derive(Deserialize, Default)]
struct StartBody {
    client_id: String,
    origin: String,
}

async fn start(Auth(u, _): Auth, req: Request) -> R {
    let b: StartBody = body_json(req).await?;
    let client = b.client_id.trim().to_string();
    if client.len() < 16 || !client.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(ApiError::new(400, "spotify_no_client"));
    }
    let origin = b.origin.trim().trim_end_matches('/').to_string();
    if !(origin.starts_with("http://") || origin.starts_with("https://")) {
        return Err(ApiError::new(400, "bad_link"));
    }
    let verifier = b64url(&random(48));
    let challenge = b64url(&Sha256::digest(verifier.as_bytes()));
    let nonce = b64url(&random(12));
    // the callback page on the website reads the server address from the state
    let state = b64url(json!({ "s": origin, "n": nonce }).to_string().as_bytes());
    {
        let mut g = PENDING.lock().unwrap();
        let m = g.get_or_insert_with(HashMap::new);
        let now = now_ms();
        m.retain(|_, p| now - p.at < 15 * 60 * 1000);
        m.insert(nonce, Pending { user: u.id, client: client.clone(), verifier, at: now });
    }
    let url = format!(
        "https://accounts.spotify.com/authorize?response_type=code&client_id={}&scope={}&redirect_uri={}&code_challenge_method=S256&code_challenge={}&state={}&show_dialog=true",
        enc(&client), enc(SCOPES), enc(REDIRECT), challenge, state
    );
    Ok(Json(json!({ "url": url, "redirect": REDIRECT })))
}

fn page(ok: bool, msg: &str) -> Response {
    let html = format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Streyn</title>
<style>html,body{{background:#111214;color:#ececee;font:16px/1.5 system-ui,sans-serif;margin:0;height:100%;display:grid;place-items:center;text-align:center}}div{{padding:24px;max-width:420px}}b{{display:block;font-size:22px;margin-bottom:8px;color:{}}}</style></head>
<body><div><b>{}</b>{}</div></body></html>"#,
        if ok { "#3dbb7a" } else { "#ff6b6b" },
        if ok { "Spotify connected · Spotify verbunden" } else { "Spotify" },
        msg
    );
    ([(header::CACHE_CONTROL, "no-store")], Html(html)).into_response()
}

/// Spotify (through the website) sends the browser here with ?code=&state=
async fn callback(State(st): State<St>, Query(q): Query<HashMap<String, String>>) -> Response {
    if let Some(e) = q.get("error") {
        return page(false, &format!("Not connected ({}). You can close this window. · Nicht verbunden. Du kannst dieses Fenster schließen.", html_escape(e)));
    }
    let (Some(code), Some(state)) = (q.get("code").cloned(), q.get("state").cloned()) else {
        return page(false, "Missing code. · Code fehlt.");
    };
    let nonce = decode_state(&state).and_then(|v| v["n"].as_str().map(str::to_string)).unwrap_or_default();
    // old states are only pruned when a new sign-in starts: check the age here too
    let Some(p) = PENDING
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .remove(&nonce)
        .filter(|p| now_ms() - p.at < 15 * 60 * 1000)
    else {
        return page(false, "This sign-in link has expired. Start again in the app. · Der Link ist abgelaufen, bitte in der App neu starten.");
    };
    let res = tokio::task::spawn_blocking(move || {
        ureq::post("https://accounts.spotify.com/api/token")
            .timeout(Duration::from_secs(15))
            .send_form(&[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", REDIRECT),
                ("client_id", &p.client),
                ("code_verifier", &p.verifier),
            ])
            .ok()
            .and_then(|r| r.into_json::<Value>().ok())
            .map(|v| (p, v))
    })
    .await
    .ok()
    .flatten();
    let Some((p, v)) = res else {
        return page(false, "Spotify did not accept the sign-in. Check the client ID and the redirect address in your Spotify app. · Spotify hat die Anmeldung abgelehnt. Prüf Client-ID und Weiterleitungsadresse.");
    };
    let Some(access) = v["access_token"].as_str() else {
        return page(false, "Spotify did not send a token. · Spotify hat keinen Token geschickt.");
    };
    let exp = now_ms() + (v["expires_in"].as_i64().unwrap_or(3600) - 60) * 1000;
    let saved = st.db.lock().unwrap().execute(
        "INSERT INTO spotify_tokens (user_id, client_id, access, refresh, exp) VALUES (?,?,?,?,?)
         ON CONFLICT(user_id) DO UPDATE SET client_id = excluded.client_id, access = excluded.access, refresh = excluded.refresh, exp = excluded.exp",
        params![p.user, p.client, access, v["refresh_token"].as_str().unwrap_or(""), exp],
    );
    if let Err(e) = saved {
        eprintln!("spotify: could not save the sign-in: {e}");
        return page(false, "The sign-in could not be saved. Start again in the app. · Die Anmeldung konnte nicht gespeichert werden, bitte in der App neu starten.");
    }
    page(true, "You can close this window and go back to Streyn. · Du kannst dieses Fenster schließen und zurück zu Streyn gehen.")
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn decode_state(s: &str) -> Option<Value> {
    let mut bits = 0u32;
    let mut n = 0;
    let mut out = vec![];
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => continue,
        } as u32;
        bits = bits << 6 | v;
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((bits >> n & 0xff) as u8);
        }
    }
    serde_json::from_slice(&out).ok()
}

async fn status(State(st): State<St>, Auth(u, _): Auth) -> R {
    let has: bool = st.db.lock().unwrap().query_row("SELECT 1 FROM spotify_tokens WHERE user_id = ?", [u.id], |_| Ok(())).optional().ok().flatten().is_some();
    Ok(Json(json!({ "connected": has, "redirect": REDIRECT })))
}

/// A valid access token, refreshed with the stored refresh token when needed.
/// "Signed out of Spotify" answers 404, never 401: a 401 means the Streyn session itself is gone
/// and makes the app sign out of the server.
async fn token(State(st): State<St>, Auth(u, _): Auth) -> R {
    // one refresh at a time per person: Spotify may hand out a new refresh token and retire the
    // old one, so a second refresh running alongside would fail with the old token. Other people
    // do not wait for it.
    static REFRESH: std::sync::Mutex<Option<HashMap<i64, std::sync::Arc<tokio::sync::Mutex<()>>>>> = std::sync::Mutex::new(None);
    let read = |st: &St| -> Option<(String, String, String, i64)> {
        st.db
            .lock()
            .unwrap()
            .query_row("SELECT client_id, access, refresh, exp FROM spotify_tokens WHERE user_id = ?", [u.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .optional()
            .ok()
            .flatten()
    };
    let Some((_, access, _, exp)) = read(&st) else { return Err(ApiError::new(404, "spotify_login")) };
    if exp > now_ms() {
        return Ok(Json(json!({ "access": access, "exp": exp })));
    }
    let mine = REFRESH.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).entry(u.id).or_default().clone();
    let _one = mine.lock().await;
    // another request may have refreshed it while this one waited
    let Some((client, access, refresh, exp)) = read(&st) else { return Err(ApiError::new(404, "spotify_login")) };
    if exp > now_ms() {
        return Ok(Json(json!({ "access": access, "exp": exp })));
    }
    if refresh.is_empty() {
        return Err(ApiError::new(404, "spotify_login"));
    }
    let r2 = refresh.clone();
    // only a refusal of the refresh token (400/401) means signing in again; network trouble,
    // timeouts and server errors are temporary and keep the stored token
    let res: Result<Value, ApiError> = tokio::task::spawn_blocking(move || {
        match ureq::post("https://accounts.spotify.com/api/token")
            .timeout(Duration::from_secs(15))
            .send_form(&[("grant_type", "refresh_token"), ("refresh_token", &r2), ("client_id", &client)])
        {
            Ok(r) => r.into_json::<Value>().map_err(|_| ApiError::new(502, "spotify_unreachable")),
            // only "invalid_grant" says the refresh token itself is dead; another refusal (a wrong client id)
            // still means signing in again here, but keeps the stored tokens
            Err(ureq::Error::Status(400 | 401, r)) => {
                let dead = r.into_json::<Value>().ok().is_some_and(|v| v["error"] == "invalid_grant");
                Err(ApiError::new(404, if dead { "spotify_dead" } else { "spotify_login" }))
            }
            Err(_) => Err(ApiError::new(502, "spotify_unreachable")),
        }
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))?;
    let v = match res {
        Ok(v) => v,
        Err(ApiError(_, "spotify_dead")) => {
            // the refresh token is dead: forget it, so the status no longer says connected and no
            // further request tries it again (a sign-in made meanwhile has another token and stays)
            let (st, uid) = (st.clone(), u.id);
            tokio::task::spawn_blocking(move || {
                if let Err(e) = st.db.lock().unwrap().execute("DELETE FROM spotify_tokens WHERE user_id = ? AND refresh = ?", params![uid, refresh]) {
                    eprintln!("spotify: could not remove the refused token: {e}");
                }
            })
            .await
            .ok();
            return Err(ApiError::new(404, "spotify_login"));
        }
        Err(e) => return Err(e),
    };
    let Some(access) = v["access_token"].as_str().map(str::to_string) else {
        return Err(ApiError::new(404, "spotify_login"));
    };
    let exp = now_ms() + (v["expires_in"].as_i64().unwrap_or(3600) - 60) * 1000;
    let old = refresh.clone();
    let refresh = v["refresh_token"].as_str().map(str::to_string).unwrap_or(refresh);
    let (st2, uid, a2) = (st.clone(), u.id, access.clone());
    // only the sign-in that was refreshed: one made meanwhile (another account) has another token
    let saved = tokio::task::spawn_blocking(move || {
        st2.db
            .lock()
            .unwrap()
            .execute("UPDATE spotify_tokens SET access = ?, refresh = ?, exp = ? WHERE user_id = ? AND refresh = ?", params![a2, refresh, exp, uid, old])
    })
    .await
    .map_err(|e| {
        eprintln!("spotify: saving the refreshed token stopped: {e}");
        ApiError::new(500, "internal")
    })?
    .map_err(|e| {
        eprintln!("spotify: could not save the refreshed token: {e}");
        ApiError::new(500, "internal")
    })?;
    if saved == 0 {
        // signed in anew or signed out while this refresh ran: hand out what is stored now
        let Some((_, access, _, exp)) = read(&st) else { return Err(ApiError::new(404, "spotify_login")) };
        return Ok(Json(json!({ "access": access, "exp": exp })));
    }
    Ok(Json(json!({ "access": access, "exp": exp })))
}

async fn disconnect(State(st): State<St>, Auth(u, _): Auth) -> R {
    st.db.lock().unwrap().execute("DELETE FROM spotify_tokens WHERE user_id = ?", [u.id]).map_err(crate::api::db_err)?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn state_roundtrip() {
        let s = b64url(json!({ "s": "http://192.168.1.5:8484", "n": "abc" }).to_string().as_bytes());
        assert_eq!(decode_state(&s).unwrap()["s"], "http://192.168.1.5:8484");
        // challenge checked against Python hashlib + urlsafe_b64encode
        assert_eq!(b64url(&Sha256::digest(b"dBjftJeZ4CVP-mB92K2uhbUjZOdmqmEWU6XU7O8_9HTr")), "ctfj756xmMF6Drt7ZK833vhgUh5lDGBouHTGenP8aNM");
    }
}

/// The track list from Spotify's public embed page, like the Msik bot reads it: works for every
/// public playlist, album or track, also those the Web API no longer lists (not your own).
pub fn parse_embed(html: &str) -> Option<Value> {
    let start = html.find("<script id=\"__NEXT_DATA__\"")?;
    let body = &html[start..];
    let open = body.find('>')? + 1;
    let close = body[open..].find("</script>")?;
    let data: Value = serde_json::from_str(&body[open..open + close]).ok()?;
    let e = &data["props"]["pageProps"]["state"]["data"]["entity"];
    if !e.is_object() {
        return None;
    }
    let mut imgs: Vec<&Value> = e["visualIdentity"]["image"]
        .as_array()
        .or_else(|| e["coverArt"]["sources"].as_array())
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    imgs.sort_by_key(|i| -(i["maxWidth"].as_i64().unwrap_or(0)));
    let cover = imgs.first().and_then(|i| i["url"].as_str()).unwrap_or("").to_string();
    let name = e["name"].as_str().or_else(|| e["title"].as_str()).unwrap_or("").to_string();
    let id_of = |uri: &str| uri.rsplit(':').next().unwrap_or("").to_string();
    let tracks: Vec<Value> = if let Some(list) = e["trackList"].as_array() {
        list.iter()
            .filter(|t| t["uri"].as_str().map(|u| u.starts_with("spotify:track:") || u.starts_with("spotify:episode:")).unwrap_or(false))
            .map(|t| {
                let uri = t["uri"].as_str().unwrap_or("");
                let mut o = json!({ "id": id_of(uri), "title": t["title"], "artist": t["subtitle"].as_str().unwrap_or("").replace('\u{a0}', " "), "duration": t["duration"].as_f64().unwrap_or(0.0) / 1000.0 });
                // podcast episodes in a playlist: the subtitle is the show's name
                if uri.starts_with("spotify:episode:") {
                    o["episode"] = json!(true);
                }
                o
            })
            .collect()
    } else {
        let artist = e["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
        vec![json!({ "id": id_of(e["uri"].as_str().unwrap_or("")), "title": name, "artist": artist, "duration": e["duration"].as_f64().unwrap_or(0.0) / 1000.0, "cover": cover })]
    };
    Some(json!({ "name": name, "cover": cover, "description": e["description"].as_str().unwrap_or(""), "owner": e["subtitle"].as_str().unwrap_or(""), "tracks": tracks }))
}

/// ?kind=playlist|album|track|artist&id= (an artist gives the songs Spotify lists as popular) → { name, cover, description, owner, tracks:[{id,title,artist,duration}] }
async fn embed(Auth(_, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let kind = q.get("kind").map(String::as_str).unwrap_or("playlist").to_string();
    let id: String = q.get("id").map(|s| s.chars().filter(|c| c.is_ascii_alphanumeric()).take(40).collect()).unwrap_or_default();
    if !["playlist", "album", "track", "artist"].contains(&kind.as_str()) || id.is_empty() {
        return Err(ApiError::new(400, "bad_query"));
    }
    let html = tokio::task::spawn_blocking(move || {
        ureq::get(&format!("https://open.spotify.com/embed/{kind}/{id}"))
            .set("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")
            .timeout(std::time::Duration::from_secs(10))
            .call()
            .ok()
            .and_then(|r| r.into_string().ok())
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))?
    .ok_or_else(|| ApiError::new(502, "spotify_unreachable"))?;
    parse_embed(&html).map(Json).ok_or_else(|| ApiError::new(404, "notfound"))
}

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

/// The album cover of one Spotify song without a sign-in: the public oEmbed answer first (small JSON),
/// then the song's embed page. Same metadata the Msik bot shows.
fn track_cover(id: &str) -> Option<String> {
    let t = std::time::Duration::from_secs(8);
    let o = ureq::get(&format!("https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F{id}"))
        .set("user-agent", BROWSER_UA)
        .timeout(t)
        .call()
        .ok()
        .and_then(|r| r.into_json::<Value>().ok())
        .and_then(|v| v["thumbnail_url"].as_str().map(str::to_string))
        .filter(|u| u.starts_with("https://"));
    if o.is_some() {
        return o;
    }
    let html = ureq::get(&format!("https://open.spotify.com/embed/track/{id}")).set("user-agent", BROWSER_UA).timeout(t).call().ok()?.into_string().ok()?;
    parse_embed(&html).and_then(|v| v["cover"].as_str().map(str::to_string)).filter(|u| u.starts_with("https://"))
}

/// ?ids=a,b,c (Spotify song ids, up to 50) -> { id: cover url }. Kept on the server, so every device and every
/// later visit gets them at once; imported playlists that stored no cover or the playlist's cover get the right one.
async fn covers(State(st): State<St>, Auth(_, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let mut ids: Vec<String> = vec![];
    for x in q.get("ids").map(String::as_str).unwrap_or("").split(',') {
        let x: String = x.chars().filter(|c| c.is_ascii_alphanumeric()).take(40).collect();
        if x.len() >= 10 && !ids.contains(&x) && ids.len() < 50 {
            ids.push(x);
        }
    }
    let now = now_ms();
    let mut out = serde_json::Map::new();
    let mut todo = vec![];
    {
        let db = st.db.lock().unwrap();
        for id in &ids {
            let row: Option<(String, i64)> = db.query_row("SELECT url, at FROM sp_covers WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten();
            match row {
                Some((u, _)) if !u.is_empty() => {
                    out.insert(id.clone(), json!(u));
                }
                // not found lately: ask Spotify again only after a day
                Some((_, at)) if now - at < 86_400_000 => {}
                _ => todo.push(id.clone()),
            }
        }
    }
    let mut found = vec![];
    for chunk in todo.chunks(8) {
        let hs: Vec<_> = chunk.iter().cloned().map(|id| tokio::task::spawn_blocking(move || { let c = track_cover(&id); (id, c) })).collect();
        for h in hs {
            if let Ok(r) = h.await {
                found.push(r);
            }
        }
    }
    if !found.is_empty() {
        let db = st.db.lock().unwrap();
        for (id, c) in found {
            let u = c.unwrap_or_default();
            let _ = db.execute("INSERT INTO sp_covers (id, url, at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET url = excluded.url, at = excluded.at", params![id, u, now]);
            if !u.is_empty() {
                let _ = db.execute(
                    "UPDATE import_items SET cover = ?1 WHERE source = 'spotify' AND ext_id = ?2 AND cover <> ?1
                     AND (cover = '' OR cover = (SELECT cover FROM imports WHERE imports.id = import_items.import_id))",
                    params![u, id],
                );
                out.insert(id, json!(u));
            }
        }
    }
    Ok(Json(Value::Object(out)))
}

#[cfg(test)]
mod embed_tests {
    #[test]
    fn reads_the_embed_page() {
        let data = r#"{"props":{"pageProps":{"state":{"data":{"entity":{"name":"Rock","subtitle":"Spotify","coverArt":{"sources":[{"url":"s","maxWidth":60},{"url":"big","maxWidth":640}]},"trackList":[{"uri":"spotify:track:abc","title":"Song","subtitle":"Band A, Band B","duration":200000},{"uri":"spotify:episode:x","title":"Pod","subtitle":"Show","duration":1000}]}}}}}}"#;
        let html = format!("<html><script id=\"__NEXT_DATA__\" type=\"application/json\">{data}</script></html>");
        let v = super::parse_embed(&html).unwrap();
        assert_eq!(v["name"], "Rock");
        assert_eq!(v["cover"], "big");
        // podcast episodes come along, marked, with the show's name as the artist
        assert_eq!(v["tracks"].as_array().unwrap().len(), 2);
        assert_eq!(v["tracks"][1]["episode"], true);
        assert_eq!(v["tracks"][1]["artist"], "Show");
        assert!(v["tracks"][0]["episode"].is_null());
        assert_eq!(v["tracks"][0]["id"], "abc");
        assert_eq!(v["tracks"][0]["artist"], "Band A, Band B");
        assert_eq!(v["tracks"][0]["duration"], 200.0);
    }
}
