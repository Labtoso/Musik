//! Taking the whole algorithm to another account, server or device and back.
//!
//! `GET /api/algo/export?parts=…` gives everything the suggestions, the start page, Wrapped and the
//! yearly top songs learn from, as one readable JSON file. `POST /api/algo/import` lays such a file
//! over the account: nothing is deleted, plays already there are not counted twice, playlists that
//! are already there are not made again.
//!
//! Own files are written with their title, artist, album and file path; on import they are looked
//! up by path first, then by artist + title (+ album). Plays and likes of own files that this
//! server does not have are left out and counted in the answer.

use crate::api::{ApiError, Auth, St, R};
use crate::db::now_ms;
use crate::ext::norm;
use axum::extract::{Query, Request, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

pub const FORMAT: &str = "streyn-algo";
pub const FORMAT_VERSION: i64 = 1;
/// The parts the server knows (the app adds "recent", the songs this device played lately).
pub const PARTS: [&str; 7] = ["history", "wrapped", "likes", "library", "podcasts", "settings", "spotify"];
/// Biggest file taken on import.
const MAX_IMPORT: usize = 64 << 20;
/// Most plays taken per part of a file (a lifetime of daily listening fits easily).
const MAX_PLAYS: usize = 300_000;
/// Longest a play can count (one day): nonsense values must not tip the taste or Wrapped minutes.
const MAX_SECS: f64 = 86_400.0;
/// Two plays of the same streaming song closer than this are one play (90 s).
const SAME_PLAY: i64 = 90_000;

/// One export or import at a time on the whole server: both hold the database for a moment.
static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
struct Busy;
impl Busy {
    fn take() -> Result<Busy, ApiError> {
        if BUSY.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return Err(ApiError::new(429, "too_many"));
        }
        Ok(Busy)
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, std::sync::atomic::Ordering::Release);
    }
}

pub fn routes() -> Router<St> {
    Router::new()
        .route("/algo/export", get(export_route))
        .route("/algo/import", post(import_route))
}

fn parts_of(q: Option<&str>) -> HashSet<&'static str> {
    match q {
        None | Some("") | Some("all") => PARTS.into_iter().collect(),
        Some(s) => {
            let want: HashSet<&str> = s.split(',').map(str::trim).collect();
            PARTS.into_iter().filter(|p| want.contains(p)).collect()
        }
    }
}

/// Milliseconds since 1970 as "2026-12-24T20:11:03Z" (UTC), for people reading the file.
fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // days since 1970-01-01 to a calendar date (H. Hinnant's civil_from_days)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

async fn export_route(State(st): State<St>, Auth(u, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let parts = parts_of(q.get("parts").map(String::as_str));
    let (uid, name) = (u.id, u.name.clone());
    let busy = Busy::take()?;
    let out = tokio::task::spawn_blocking(move || {
        let _busy = busy;
        let db = st.db.lock().unwrap();
        export(&db, uid, &name, &parts).map_err(|e| {
            eprintln!("algo export: {e}");
            ApiError::new(500, "internal")
        })
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))??;
    Ok(Json(out))
}

/// An own file as it is written into the file.
fn track_json(title: String, artist: String, album: String, file: String, duration: f64) -> Value {
    json!({ "title": title, "artist": artist, "album": album, "file": file, "duration": duration })
}
const TRACK_COLS: &str = "t.title, t.artist, t.album, t.path, t.duration";
fn track_at(r: &rusqlite::Row, i: usize) -> rusqlite::Result<Value> {
    Ok(track_json(r.get(i)?, r.get(i + 1)?, r.get(i + 2)?, r.get(i + 3)?, r.get(i + 4)?))
}

pub fn export(db: &Connection, uid: i64, name: &str, parts: &HashSet<&str>) -> rusqlite::Result<Value> {
    let now = now_ms();
    let mut out = Map::new();
    out.insert("format".into(), json!(FORMAT));
    out.insert("version".into(), json!(FORMAT_VERSION));
    out.insert("app".into(), json!(crate::api::VERSION));
    out.insert("exported".into(), json!(iso(now)));
    out.insert("account".into(), json!(name));
    let list: Vec<&str> = PARTS.into_iter().filter(|p| parts.contains(p)).collect();
    out.insert("parts".into(), json!(list));
    let mut counts = Map::new();

    // plays: own files and songs from other platforms, newest first
    let plays = |live: bool| -> rusqlite::Result<Vec<Value>> {
        let (own, ext) = if live { ("plays", "ext_plays") } else { ("plays_archive", "ext_plays_archive") };
        let mut rows: Vec<(i64, Value)> = Vec::new();
        let mut s = db.prepare(&format!(
            "SELECT p.ts, p.kind, p.played, p.duration, {TRACK_COLS} FROM {own} p JOIN tracks t ON t.id = p.track_id WHERE p.user_id = ?"
        ))?;
        for r in s.query_map([uid], |r| {
            let ts: i64 = r.get(0)?;
            Ok((ts, json!({ "at": iso(ts), "ts": ts, "kind": r.get::<_, String>(1)?, "played": r.get::<_, f64>(2)?, "length": r.get::<_, f64>(3)?, "own": track_at(r, 4)? })))
        })? {
            rows.push(r?);
        }
        let mut s = db.prepare(&format!("SELECT ts, kind, played, duration, data FROM {ext} WHERE user_id = ?"))?;
        for r in s.query_map([uid], |r| {
            let ts: i64 = r.get(0)?;
            let data: String = r.get(4)?;
            let song: Value = serde_json::from_str(&data).unwrap_or(Value::Null);
            Ok((ts, json!({ "at": iso(ts), "ts": ts, "kind": r.get::<_, String>(1)?, "played": r.get::<_, f64>(2)?, "length": r.get::<_, f64>(3)?, "song": song })))
        })? {
            let (ts, v) = r?;
            if v["song"].is_object() {
                rows.push((ts, v));
            }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.0));
        Ok(rows.into_iter().map(|(_, v)| v).collect())
    };
    if parts.contains("history") {
        let p = plays(true)?;
        counts.insert("plays".into(), json!(p.len()));
        out.insert("history".into(), json!({ "about": "Plays the suggestions learn from (newest first). kind: complete, partial or skip; played and length in seconds.", "plays": p }));
    }
    if parts.contains("wrapped") {
        let p = plays(false)?;
        counts.insert("wrappedPlays".into(), json!(p.len()));
        out.insert("wrapped".into(), json!({ "about": "Older plays from before an algorithm reset: only Wrapped and the yearly top songs count them.", "plays": p }));
    }

    if parts.contains("likes") {
        let mut own = Vec::new();
        let mut s = db.prepare(&format!("SELECT l.created, {TRACK_COLS} FROM likes l JOIN tracks t ON t.id = l.track_id WHERE l.user_id = ? ORDER BY l.created DESC"))?;
        for r in s.query_map([uid], |r| Ok(json!({ "at": iso(r.get(0)?), "ts": r.get::<_, i64>(0)?, "own": track_at(r, 1)? })))? {
            own.push(r?);
        }
        let mut ext = Vec::new();
        let mut s = db.prepare("SELECT key, data, created FROM ext_likes WHERE user_id = ? ORDER BY created DESC")?;
        for r in s.query_map([uid], |r| {
            let data: String = r.get(1)?;
            Ok(json!({ "at": iso(r.get(2)?), "ts": r.get::<_, i64>(2)?, "key": r.get::<_, String>(0)?, "song": serde_json::from_str::<Value>(&data).unwrap_or(Value::Null) }))
        })? {
            ext.push(r?);
        }
        counts.insert("likes".into(), json!(own.len() + ext.len()));
        out.insert("likes".into(), json!({ "own": own, "catalog": ext }));
    }

    if parts.contains("library") {
        let mut pls = Vec::new();
        let mut s = db.prepare("SELECT id, name, description, created, updated FROM playlists WHERE user_id = ? ORDER BY id")?;
        let heads: Vec<(i64, String, String, i64, i64)> = s.query_map([uid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<Result<_, _>>()?;
        let mut ts = db.prepare(&format!("SELECT {TRACK_COLS} FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id WHERE pt.playlist_id = ? ORDER BY pt.pos"))?;
        for (id, name, desc, created, updated) in heads {
            let songs: Vec<Value> = ts.query_map([id], |r| track_at(r, 0))?.collect::<Result<_, _>>()?;
            pls.push(json!({ "name": name, "description": desc, "created": created, "updated": updated, "songs": songs }));
        }
        let mut imps = Vec::new();
        let mut s = db.prepare("SELECT id, source, name, url, cover, created, updated, meta, kept FROM imports WHERE user_id = ? ORDER BY id")?;
        let heads: Vec<(i64, Value)> = s
            .query_map([uid], |r| {
                let meta: String = r.get(7)?;
                Ok((
                    r.get(0)?,
                    json!({ "source": r.get::<_, String>(1)?, "name": r.get::<_, String>(2)?, "url": r.get::<_, String>(3)?, "cover": r.get::<_, String>(4)?,
                            "created": r.get::<_, i64>(5)?, "updated": r.get::<_, i64>(6)?, "meta": serde_json::from_str::<Value>(&meta).unwrap_or(json!({})), "kept": r.get::<_, i64>(8)? != 0 }),
                ))
            })?
            .collect::<Result<_, _>>()?;
        let mut is = db.prepare(&format!(
            "SELECT i.source, i.ext_id, i.title, i.artist, i.album, i.duration, i.cover, i.url, i.track_id, {TRACK_COLS}
             FROM import_items i LEFT JOIN tracks t ON t.id = i.track_id WHERE i.import_id = ? ORDER BY i.pos"
        ))?;
        for (id, mut head) in heads {
            let songs: Vec<Value> = is
                .query_map([id], |r| {
                    let mut v = json!({ "source": r.get::<_, String>(0)?, "id": r.get::<_, String>(1)?, "title": r.get::<_, String>(2)?, "artist": r.get::<_, String>(3)?,
                                        "album": r.get::<_, String>(4)?, "duration": r.get::<_, f64>(5)?, "cover": r.get::<_, String>(6)?, "url": r.get::<_, String>(7)? });
                    if r.get::<_, Option<i64>>(8)?.is_some() {
                        v["own"] = track_at(r, 9)?;
                    }
                    Ok(v)
                })?
                .collect::<Result<_, _>>()?;
            head["songs"] = json!(songs);
            imps.push(head);
        }
        let mut fol = Vec::new();
        let mut s = db.prepare("SELECT kind, ref, name, cover, created FROM follows WHERE user_id = ? ORDER BY created DESC")?;
        for r in s.query_map([uid], |r| Ok(json!({ "kind": r.get::<_, String>(0)?, "ref": r.get::<_, String>(1)?, "name": r.get::<_, String>(2)?, "cover": r.get::<_, String>(3)?, "created": r.get::<_, i64>(4)? })))? {
            fol.push(r?);
        }
        counts.insert("playlists".into(), json!(pls.len()));
        counts.insert("imported".into(), json!(imps.len()));
        counts.insert("follows".into(), json!(fol.len()));
        out.insert("library".into(), json!({ "playlists": pls, "imported": imps, "follows": fol }));
    }

    if parts.contains("podcasts") {
        let mut subs = Vec::new();
        let mut s = db.prepare("SELECT s.show_id, COALESCE(p.feed,''), COALESCE(p.title,''), COALESCE(p.author,''), COALESCE(p.cover,''), s.created, s.seen FROM pod_subs s LEFT JOIN pod_shows p ON p.id = s.show_id WHERE s.user_id = ? ORDER BY s.created")?;
        for r in s.query_map([uid], |r| Ok(json!({ "show": r.get::<_, i64>(0)?, "feed": r.get::<_, String>(1)?, "title": r.get::<_, String>(2)?, "author": r.get::<_, String>(3)?, "cover": r.get::<_, String>(4)?, "created": r.get::<_, i64>(5)?, "seen": r.get::<_, i64>(6)? })))? {
            subs.push(r?);
        }
        let mut prog = Vec::new();
        let mut s = db.prepare("SELECT show_id, ep, pos, dur, done, data, updated FROM pod_progress WHERE user_id = ? ORDER BY updated DESC")?;
        for r in s.query_map([uid], |r| {
            let data: String = r.get(5)?;
            Ok(json!({ "show": r.get::<_, i64>(0)?, "episode": r.get::<_, String>(1)?, "pos": r.get::<_, f64>(2)?, "length": r.get::<_, f64>(3)?, "done": r.get::<_, i64>(4)? != 0,
                       "data": serde_json::from_str::<Value>(&data).unwrap_or(json!({})), "updated": r.get::<_, i64>(6)? }))
        })? {
            prog.push(r?);
        }
        counts.insert("podcasts".into(), json!(subs.len()));
        out.insert("podcasts".into(), json!({ "shows": subs, "progress": prog }));
    }

    if parts.contains("settings") {
        let data: Option<String> = db.query_row("SELECT data FROM user_settings WHERE user_id = ?", [uid], |r| r.get(0)).optional()?;
        let v = data.and_then(|d| serde_json::from_str::<Value>(&d).ok()).unwrap_or(json!({}));
        out.insert("settings".into(), json!({ "about": "Account settings: songs and playlists left out of the taste profile, mixes, Wrapped, sources, setup choices.", "data": v }));
    }
    if parts.contains("spotify") {
        if let Some(v) = crate::sptaste::export(db, uid)? {
            counts.insert("spotify".into(), json!(v["artists"].as_array().map_or(0, Vec::len) + v["tracks"].as_array().map_or(0, Vec::len)));
            out.insert("spotify".into(), v);
        }
    }
    out.insert("counts".into(), Value::Object(counts));
    Ok(Value::Object(out))
}

// ---------- import ----------

async fn import_route(State(st): State<St>, Auth(u, _): Auth, Query(q): Query<HashMap<String, String>>, req: Request) -> R {
    // nothing is taken without being asked for
    let wanted = q.get("parts").filter(|s| !s.is_empty() && s.as_str() != "all").cloned().unwrap_or_else(|| "none".into());
    let bytes = axum::body::to_bytes(req.into_body(), MAX_IMPORT).await.map_err(|_| ApiError::new(413, "too_large"))?;
    let file: Value = serde_json::from_slice(&bytes).map_err(|_| ApiError::new(400, "algo_bad_file"))?;
    if file["format"].as_str() != Some(FORMAT) {
        return Err(ApiError::new(400, "algo_bad_file"));
    }
    if file["version"].as_i64().unwrap_or(0) > FORMAT_VERSION {
        return Err(ApiError::new(400, "algo_newer_file"));
    }
    let busy = Busy::take()?;
    let parts = parts_of(Some(&wanted));
    let uid = u.id;
    let out = tokio::task::spawn_blocking(move || {
        let _busy = busy;
        let mut db = st.db.lock().unwrap();
        let r = import(&mut db, uid, &file, &parts).map_err(|e| {
            eprintln!("algo import: {e}");
            ApiError::new(500, "internal")
        });
        if r.is_ok() {
            st.rec.invalidate();
        }
        r
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))??;
    Ok(Json(out))
}

/// Own files of this server, found by path, by artist + title + album, or by artist + title.
struct Tracks {
    path: HashMap<String, i64>,
    full: HashMap<(String, String, String), i64>,
    short: HashMap<(String, String), i64>,
}
impl Tracks {
    fn load(db: &Connection) -> rusqlite::Result<Tracks> {
        let mut t = Tracks { path: HashMap::new(), full: HashMap::new(), short: HashMap::new() };
        let mut s = db.prepare("SELECT id, path, title, artist, album FROM tracks ORDER BY id")?;
        let rows = s.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?)))?;
        for r in rows {
            let (id, path, title, artist, album) = r?;
            let (a, ti) = (norm(&artist), norm(&title));
            t.path.insert(path, id);
            t.full.entry((a.clone(), ti.clone(), norm(&album))).or_insert(id);
            t.short.entry((a, ti)).or_insert(id);
        }
        Ok(t)
    }
    fn find(&self, v: &Value) -> Option<i64> {
        let s = |k: &str| v[k].as_str().unwrap_or("");
        if let Some(id) = self.path.get(s("file")) {
            return Some(*id);
        }
        let (a, ti) = (norm(s("artist")), norm(s("title")));
        if a.is_empty() || ti.is_empty() {
            return None;
        }
        self.full.get(&(a.clone(), ti.clone(), norm(s("album")))).or_else(|| self.short.get(&(a, ti))).copied()
    }
}

fn names_own(file: &Value) -> bool {
    let own = |l: &[Value]| l.iter().any(|x| x["own"].is_object());
    own(arr(&file["history"], "plays"))
        || own(arr(&file["wrapped"], "plays"))
        || !arr(&file["likes"], "own").is_empty()
        || !arr(&file["library"], "playlists").is_empty()
        || arr(&file["library"], "imported").iter().any(|p| own(arr(p, "songs")))
}

fn arr<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn st_(v: &Value, k: &str, max: usize) -> String {
    let s = v[k].as_str().unwrap_or("");
    s.chars().take(max).collect()
}
fn num(v: &Value, k: &str) -> f64 {
    v[k].as_f64().filter(|f| f.is_finite()).unwrap_or(0.0).clamp(0.0, MAX_SECS)
}
/// A moment from the file, when it is a real one (after 1970, not in the future); else `or`.
fn when(v: &Value, k: &str, now: i64, or: i64) -> i64 {
    v[k].as_i64().filter(|t| *t > 0 && *t < now + 86_400_000).unwrap_or(or)
}

pub fn import(db: &mut Connection, uid: i64, file: &Value, parts: &HashSet<&str>) -> rusqlite::Result<Value> {
    // own files are only looked up when the file names any (a Spotify import names none)
    let tracks = if names_own(file) { Tracks::load(db)? } else { Tracks { path: HashMap::new(), full: HashMap::new(), short: HashMap::new() } };
    let now = now_ms();
    let tx = db.transaction()?;
    let mut res = Map::new();
    let mut missing = 0usize;

    for (part, live) in [("history", true), ("wrapped", false)] {
        if !parts.contains(part) || !file[part].is_object() {
            continue;
        }
        let (added, miss) = import_plays(&tx, uid, arr(&file[part], "plays"), live, &tracks, now)?;
        res.insert(if live { "plays".into() } else { "wrappedPlays".into() }, json!(added));
        missing += miss;
    }

    if parts.contains("likes") && file["likes"].is_object() {
        let mut n = 0;
        for l in arr(&file["likes"], "own") {
            let Some(id) = tracks.find(&l["own"]) else {
                missing += 1;
                continue;
            };
            let ts = when(l, "ts", now, now);
            n += tx.execute("INSERT OR IGNORE INTO likes (user_id, track_id, created) VALUES (?,?,?)", params![uid, id, ts])?;
        }
        // a song liked already (under its id or, from older files, under its name) is not liked twice
        let mut liked: HashSet<String> = HashSet::new();
        if !arr(&file["likes"], "catalog").is_empty() {
            let mut s = tx.prepare("SELECT key, data FROM ext_likes WHERE user_id = ?")?;
            for r in s.query_map([uid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
                let (k, d) = r?;
                liked.insert(k);
                if let Ok(v) = serde_json::from_str::<Value>(&d) {
                    liked.insert(crate::taste::song_key(v["artist"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or("")));
                }
            }
        }
        for l in arr(&file["likes"], "catalog") {
            let song = &l["song"];
            let (artist, title) = (song["artist"].as_str().unwrap_or(""), song["title"].as_str().unwrap_or(""));
            let data = song.to_string();
            if !song.is_object() || artist.is_empty() || title.is_empty() || data.len() > 4096 {
                continue;
            }
            // the key is the song's id in the app ("spotify:…"), so it can be unliked there again;
            // anything that does not look like one gets the name key, never free text from the file
            let by_name = crate::taste::song_key(artist, title);
            let key = like_key(song).unwrap_or_else(|| by_name.clone());
            if liked.contains(&key) || !liked.insert(by_name) {
                continue;
            }
            liked.insert(key.clone());
            n += tx.execute("INSERT OR IGNORE INTO ext_likes (user_id, key, data, created) VALUES (?,?,?,?)", params![uid, key, data, when(l, "ts", now, now)])?;
        }
        res.insert("likes".into(), json!(n));
    }

    if parts.contains("library") && file["library"].is_object() {
        let lib = &file["library"];
        // own playlists: one with the same name and the same songs is not made twice
        let mut have: HashSet<(String, Vec<i64>)> = HashSet::new();
        {
            let mut s = tx.prepare("SELECT id, name FROM playlists WHERE user_id = ?")?;
            let heads: Vec<(i64, String)> = s.query_map([uid], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
            let mut ts = tx.prepare("SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY pos")?;
            for (id, name) in heads {
                let ids: Vec<i64> = ts.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?;
                have.insert((name, ids));
            }
        }
        let mut n = 0;
        for p in arr(lib, "playlists") {
            let name = st_(p, "name", 200);
            if name.trim().is_empty() {
                continue;
            }
            let ids: Vec<i64> = arr(p, "songs").iter().filter_map(|s| tracks.find(s)).take(10_000).collect();
            let listed = arr(p, "songs").len().min(10_000);
            missing += listed.saturating_sub(ids.len());
            // none of its songs are here: no empty playlist
            if listed > 0 && ids.is_empty() {
                continue;
            }
            if !have.insert((name.clone(), ids.clone())) {
                continue;
            }
            let created = when(p, "created", now, now);
            tx.execute(
                "INSERT INTO playlists (user_id, name, description, created, updated) VALUES (?,?,?,?,?)",
                params![uid, name, st_(p, "description", 2000), created, when(p, "updated", now, created)],
            )?;
            let pid = tx.last_insert_rowid();
            let mut ins = tx.prepare_cached("INSERT INTO playlist_tracks (playlist_id, pos, track_id) VALUES (?,?,?)")?;
            for (i, id) in ids.iter().enumerate() {
                ins.execute(params![pid, i as i64, id])?;
            }
            n += 1;
        }
        res.insert("playlists".into(), json!(n));

        // imported playlists: one with the same source and address (or name, without address) is kept as it is
        let mut n = 0;
        for p in arr(lib, "imported") {
            let (source, name, url) = (st_(p, "source", 20), st_(p, "name", 200), st_(p, "url", 1000));
            if source.is_empty() || name.trim().is_empty() {
                continue;
            }
            let there: Option<i64> = if url.is_empty() {
                tx.query_row("SELECT id FROM imports WHERE user_id = ? AND source = ? AND url = '' AND name = ?", params![uid, source, name], |r| r.get(0)).optional()?
            } else {
                tx.query_row("SELECT id FROM imports WHERE user_id = ? AND source = ? AND url = ?", params![uid, source, url], |r| r.get(0)).optional()?
            };
            if there.is_some() {
                continue;
            }
            let meta = if p["meta"].is_object() { p["meta"].to_string() } else { "{}".into() };
            let created = when(p, "created", now, now);
            tx.execute(
                "INSERT INTO imports (user_id, source, name, url, cover, created, updated, meta, kept) VALUES (?,?,?,?,?,?,?,?,?)",
                params![uid, source, name, url, st_(p, "cover", 1000), created, when(p, "updated", now, created), if meta.len() > 16_384 { "{}".into() } else { meta }, p["kept"].as_bool().unwrap_or(false) as i64],
            )?;
            let iid = tx.last_insert_rowid();
            let mut ins = tx.prepare_cached(
                "INSERT INTO import_items (import_id, pos, source, ext_id, title, artist, album, duration, cover, url, track_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            )?;
            for (i, s) in arr(p, "songs").iter().take(20_000).enumerate() {
                let title = st_(s, "title", 500);
                if title.is_empty() {
                    continue;
                }
                let own = if s["own"].is_object() { tracks.find(&s["own"]) } else { None };
                ins.execute(params![iid, i as i64, st_(s, "source", 20), st_(s, "id", 200), title, st_(s, "artist", 500), st_(s, "album", 500), num(s, "duration"), st_(s, "cover", 1000), st_(s, "url", 1000), own])?;
            }
            n += 1;
        }
        res.insert("imported".into(), json!(n));

        let mut n = 0;
        for f in arr(lib, "follows") {
            let (kind, r, name) = (st_(f, "kind", 20), st_(f, "ref", 300), st_(f, "name", 300));
            if !["local", "spotify", "deezer"].contains(&kind.as_str()) || r.is_empty() || name.is_empty() {
                continue;
            }
            n += tx.execute(
                "INSERT OR IGNORE INTO follows (user_id, kind, ref, name, cover, created) VALUES (?,?,?,?,?,?)",
                params![uid, kind, r, name, st_(f, "cover", 1000), when(f, "created", now, now)],
            )?;
        }
        res.insert("follows".into(), json!(n));
    }

    if parts.contains("podcasts") && file["podcasts"].is_object() {
        let pod = &file["podcasts"];
        let mut n = 0;
        for s in arr(pod, "shows") {
            let Some(show) = s["show"].as_i64().filter(|i| *i > 0) else { continue };
            // the show's feed is shared by all accounts and always comes from the podcast directory: a
            // file never sets it; name and cover only fill empty fields, exactly like following in the app
            tx.execute(
                "INSERT INTO pod_shows (id, feed, title, author, cover, updated) VALUES (?, '', ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = CASE WHEN title = '' THEN excluded.title ELSE title END, author = CASE WHEN author = '' THEN excluded.author ELSE author END, cover = CASE WHEN cover = '' THEN excluded.cover ELSE cover END",
                params![show, st_(s, "title", 1000), st_(s, "author", 1000), st_(s, "cover", 1000), now],
            )?;
            n += tx.execute(
                "INSERT OR IGNORE INTO pod_subs (user_id, show_id, created, seen) VALUES (?,?,?,?)",
                params![uid, show, when(s, "created", now, now), when(s, "seen", now, 0)],
            )?;
        }
        for p in arr(pod, "progress").iter().take(50_000) {
            let (Some(show), ep) = (p["show"].as_i64(), st_(p, "episode", 1000)) else { continue };
            if ep.is_empty() {
                continue;
            }
            let data = if p["data"].is_object() { p["data"].to_string() } else { "{}".into() };
            // the newer of the two stays
            tx.execute(
                "INSERT INTO pod_progress (user_id, show_id, ep, pos, dur, done, data, updated) VALUES (?,?,?,?,?,?,?,?)
                 ON CONFLICT(user_id, show_id, ep) DO UPDATE SET pos = excluded.pos, dur = excluded.dur, done = excluded.done, data = excluded.data, updated = excluded.updated
                 WHERE excluded.updated > pod_progress.updated",
                params![uid, show, ep, num(p, "pos"), num(p, "length"), p["done"].as_bool().unwrap_or(false) as i64, if data.len() > 8192 { "{}".into() } else { data }, when(p, "updated", now, 0)],
            )?;
        }
        res.insert("podcasts".into(), json!(n));
    }

    if parts.contains("settings") {
        if let Some(Value::Object(incoming)) = file["settings"].get("data") {
            let stored: Option<String> = tx.query_row("SELECT data FROM user_settings WHERE user_id = ?", [uid], |r| r.get(0)).optional()?;
            let merged = crate::ext::merge_settings(stored.and_then(|d| serde_json::from_str(&d).ok()), incoming.clone());
            let text = merged.to_string();
            if text.len() <= 64 * 1024 {
                tx.execute("INSERT INTO user_settings (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data", params![uid, text])?;
                res.insert("settings".into(), json!(true));
            } else {
                res.insert("settings".into(), json!(false));
            }
        }
    }
    if parts.contains("spotify") && file["spotify"].is_object() {
        res.insert("spotify".into(), json!(crate::sptaste::import(&tx, uid, &file["spotify"], now)?));
    }
    tx.commit()?;
    res.insert("missing".into(), json!(missing));
    Ok(Value::Object(res))
}

/// The app's id of a song from another platform ("spotify:4uLU6hMCjMI75M1A2tKUQC"), which it
/// uses as the key of a like.
fn like_key(song: &Value) -> Option<String> {
    let id = song["id"].as_str()?;
    let (src, rest) = id.split_once(':')?;
    let ok = (2..=10).contains(&src.len())
        && src.chars().all(|c| c.is_ascii_lowercase())
        && (1..=80).contains(&rest.len())
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    ok.then(|| id.to_string())
}

/// Adds the plays that are not there yet (same song at the same moment = the same play).
fn import_plays(tx: &Transaction, uid: i64, plays: &[Value], live: bool, tracks: &Tracks, now: i64) -> rusqlite::Result<(usize, usize)> {
    let (own_t, ext_t) = if live { ("plays", "ext_plays") } else { ("plays_archive", "ext_plays_archive") };
    // only the moments this piece covers are read (an import comes in pieces, and a long history
    // holds hundreds of thousands of plays); nonsense moments are skipped below and do not count here
    let span = plays
        .iter()
        .take(MAX_PLAYS)
        .filter_map(|p| p["ts"].as_i64().filter(|t| *t > 0 && *t < now + 86_400_000))
        .fold(None, |m: Option<(i64, i64)>, t| Some(m.map_or((t, t), |(a, b)| (a.min(t), b.max(t)))));
    let Some((lo, hi)) = span else { return Ok((0, 0)) };
    // plays already there, in both the live list and the archive, so a reset in between does not double them
    let mut own_seen: HashSet<(i64, i64)> = HashSet::new();
    for t in ["plays", "plays_archive"] {
        let mut s = tx.prepare(&format!("SELECT track_id, ts FROM {t} WHERE user_id = ? AND ts BETWEEN ? AND ?"))?;
        for r in s.query_map(params![uid, lo, hi], |r| Ok((r.get(0)?, r.get(1)?)))? {
            own_seen.insert(r?);
        }
    }
    // songs from other platforms: a play already here of the same song less than SAME_PLAY away is
    // the same play, timed by another source (minutes, seconds, milliseconds); inside the piece only
    // the exact same moment is, so real repeats of a short song stay
    let mut ext_seen: HashMap<String, Vec<i64>> = HashMap::new();
    for t in ["ext_plays", "ext_plays_archive"] {
        let mut s = tx.prepare(&format!("SELECT key, ts FROM {t} WHERE user_id = ? AND ts BETWEEN ? AND ?"))?;
        for r in s.query_map(params![uid, lo - SAME_PLAY, hi + SAME_PLAY], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (k, ts) = r?;
            ext_seen.entry(k).or_default().push(ts);
        }
    }
    let mut ext_new: HashSet<(String, i64)> = HashSet::new();
    let (mut added, mut missing) = (0, 0);
    let mut own_ins = tx.prepare(&format!("INSERT INTO {own_t} (user_id, track_id, ts, played, duration, kind) VALUES (?,?,?,?,?,?)"))?;
    let mut ext_ins = tx.prepare(&format!("INSERT INTO {ext_t} (user_id, key, artist, ts, played, duration, kind, data) VALUES (?,?,?,?,?,?,?,?)"))?;
    for p in plays.iter().take(MAX_PLAYS) {
        let kind = p["kind"].as_str().unwrap_or("");
        let Some(ts) = p["ts"].as_i64().filter(|t| *t > 0 && *t < now + 86_400_000) else { continue };
        if !["complete", "skip", "partial"].contains(&kind) {
            continue;
        }
        let length = num(p, "length");
        let played = if length > 0.0 { num(p, "played").min(length) } else { num(p, "played") };
        if p["own"].is_object() {
            let Some(id) = tracks.find(&p["own"]) else {
                missing += 1;
                continue;
            };
            if own_seen.insert((id, ts)) {
                own_ins.execute(params![uid, id, ts, played, length, kind])?;
                added += 1;
            }
        } else if p["song"].is_object() {
            let song = &p["song"];
            let (artist, title) = (song["artist"].as_str().unwrap_or(""), song["title"].as_str().unwrap_or(""));
            let data = song.to_string();
            if artist.is_empty() || title.is_empty() || data.len() > 4096 {
                continue;
            }
            let key = crate::taste::song_key(artist, title);
            let near = ext_seen.get(&key).is_some_and(|l| l.iter().any(|t| (t - ts).abs() < SAME_PLAY));
            if !near && ext_new.insert((key.clone(), ts)) {
                ext_ins.execute(params![uid, key, artist, ts, played, length, kind, data])?;
                added += 1;
            }
        }
    }
    Ok((added, missing))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let db = crate::db::open(None).unwrap();
        db.execute_batch(
            "INSERT INTO users (id, name, pass_hash, created) VALUES (1,'a','x',0),(2,'b','x',0);
             INSERT INTO tracks (id, path, title, artist, album, duration, added) VALUES (1,'/m/a.mp3','Song A','Band','Album',200,0),(2,'/m/b.mp3','Song B','Band','Album',180,0);
             INSERT INTO plays (user_id, track_id, ts, played, duration, kind) VALUES (1,1,1000,200,200,'complete'),(1,2,2000,20,180,'skip');
             INSERT INTO plays_archive (user_id, track_id, ts, played, duration, kind) VALUES (1,1,500,200,200,'complete');
             INSERT INTO ext_plays (user_id, key, artist, ts, played, duration, kind, data) VALUES (1,'x|y','X',3000,100,100,'complete','{\"title\":\"Y\",\"artist\":\"X\",\"ext\":{\"source\":\"spotify\",\"id\":\"1\"}}');
             INSERT INTO likes (user_id, track_id, created) VALUES (1,2,5);
             INSERT INTO ext_likes (user_id, key, data, created) VALUES (1,'x|y','{\"title\":\"Y\",\"artist\":\"X\"}',6);
             INSERT INTO playlists (id, user_id, name, created, updated) VALUES (1,1,'Mine',0,0);
             INSERT INTO playlist_tracks (playlist_id, pos, track_id) VALUES (1,0,2),(1,1,1);
             INSERT INTO imports (id, user_id, source, name, url, created, updated) VALUES (1,1,'spotify','Imp','https://x/1',0,0);
             INSERT INTO import_items (import_id, pos, source, ext_id, title, artist, track_id) VALUES (1,0,'spotify','9','Song A','Band',1),(1,1,'spotify','8','Other','Who',NULL);
             INSERT INTO follows (user_id, kind, ref, name, created) VALUES (1,'deezer','7','Band',0);
             INSERT INTO pod_shows (id, feed, title, updated) VALUES (42,'https://f/rss','Pod',0);
             INSERT INTO pod_subs (user_id, show_id, created) VALUES (1,42,0);
             INSERT INTO pod_progress (user_id, show_id, ep, pos, dur, done, updated) VALUES (1,42,'e1',30,60,0,10);
             INSERT INTO user_settings (user_id, data) VALUES (1,'{\"tasteExclude\":[\"x y\"],\"wrapped\":true}');",
        )
        .unwrap();
        db
    }

    fn count(db: &Connection, sql: &str) -> i64 {
        db.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Everything of one account goes into the file and comes out the same in another account;
    /// a second import adds nothing.
    #[test]
    fn round_trip_into_other_account() {
        let mut db = setup();
        let all: HashSet<&str> = PARTS.into_iter().collect();
        let file = export(&db, 1, "a", &all).unwrap();
        assert_eq!(file["format"], FORMAT);
        assert_eq!(file["history"]["plays"].as_array().unwrap().len(), 3);
        assert_eq!(file["history"]["plays"][0]["ts"], 3000, "newest first");
        assert_eq!(file["wrapped"]["plays"].as_array().unwrap().len(), 1);
        assert_eq!(file["library"]["playlists"][0]["songs"][0]["title"], "Song B");
        // through text, as a real file
        let file: Value = serde_json::from_str(&serde_json::to_string_pretty(&file).unwrap()).unwrap();
        let r = import(&mut db, 2, &file, &all).unwrap();
        assert_eq!(r["plays"], 3);
        assert_eq!(r["wrappedPlays"], 1);
        assert_eq!(r["missing"], 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM plays WHERE user_id = 2"), 2);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM plays_archive WHERE user_id = 2"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM ext_plays WHERE user_id = 2"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM likes WHERE user_id = 2"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM ext_likes WHERE user_id = 2"), 1);
        assert_eq!(count(&db, "SELECT track_id FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id WHERE p.user_id = 2 AND pt.pos = 0"), 2);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM import_items i JOIN imports m ON m.id = i.import_id WHERE m.user_id = 2"), 2);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM import_items i JOIN imports m ON m.id = i.import_id WHERE m.user_id = 2 AND i.track_id = 1"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM follows WHERE user_id = 2"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM pod_subs WHERE user_id = 2"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM pod_progress WHERE user_id = 2"), 1);
        let s: String = db.query_row("SELECT data FROM user_settings WHERE user_id = 2", [], |r| r.get(0)).unwrap();
        assert!(s.contains("tasteExclude"));
        // again: nothing twice
        let r = import(&mut db, 2, &file, &all).unwrap();
        assert_eq!(r["plays"], 0);
        assert_eq!(r["playlists"], 0);
        assert_eq!(r["imported"], 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM playlists WHERE user_id = 2"), 1);
    }

    /// Only the chosen parts; own files this server lacks are counted, found by name when the path changed.
    #[test]
    fn parts_and_matching() {
        let mut db = setup();
        let file = export(&db, 1, "a", &["history"].into_iter().collect()).unwrap();
        assert!(file.get("likes").is_none() && file.get("settings").is_none());
        let mut file = file;
        file["history"]["plays"][1]["own"]["file"] = json!("/other/place/a.mp3");
        file["history"]["plays"][2]["own"] = json!({ "title": "Gone", "artist": "Nobody", "file": "/x" });
        let r = import(&mut db, 2, &file, &PARTS.into_iter().collect()).unwrap();
        assert_eq!(parts_of(Some("none")).len(), 0);
        assert_eq!(iso(1_798_160_400_000), "2026-12-25T01:00:00Z");
        assert_eq!(r["plays"], 2);
        assert_eq!(r["missing"], 1);
        assert!(r.get("likes").is_none());
        assert_eq!(parts_of(Some("likes,nope")), ["likes"].into_iter().collect());
    }

    /// Spotify's picture and likes from Spotify keep the app's song id as the like key.
    #[test]
    fn spotify_part_and_like_keys() {
        let mut db = setup();
        let file = json!({ "format": FORMAT, "version": 1,
            "likes": { "own": [], "catalog": [
                { "ts": 10, "song": { "id": "spotify:4uLU6hMCjMI75M1A2tKUQC", "title": "Liked", "artist": "Band" } },
                { "ts": 11, "song": { "id": "bad key with spaces", "title": "Other", "artist": "Band" } }
            ] },
            "spotify": { "artists": [{ "name": "Band", "top": { "short": 0 } }], "tracks": [] } });
        let r = import(&mut db, 2, &file, &["likes", "spotify"].into_iter().collect()).unwrap();
        assert_eq!(r["likes"], 2);
        assert_eq!(r["spotify"], 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM ext_likes WHERE user_id = 2 AND key = 'spotify:4uLU6hMCjMI75M1A2tKUQC'"), 1);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM ext_likes WHERE user_id = 2 AND key = 'band|other'"), 1);
        let out = export(&db, 2, "b", &["spotify"].into_iter().collect()).unwrap();
        assert_eq!(out["spotify"]["artists"][0]["name"], "Band");
    }
}
