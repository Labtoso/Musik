//! Suggestions for songs from the public catalog (Spotify / Deezer songs that play through YouTube).
//!
//! Works like a streaming service: every play, skip and like of a catalog song is kept on the
//! server (`ext_plays`, `ext_likes`). From that, followed artists, the genres picked in the setup
//! assistant and the artists of the own library it builds a taste profile. Candidates come from the
//! catalog (artist radio, top songs, similar artists); they are scored against the taste,
//! songs heard a moment ago or skipped again and again drop out, and the list is spread so no
//! artist plays twice in a row and no song shows up twice.
//!
//! - Autoplay: `POST /api/catalog/radio` keeps playing in the mood of the last songs.
//! - Start page: `GET /api/catalog/foryou` gives Daily Mixes, a weekly discovery list of artists
//!   not heard yet, "on repeat", "because you listen to …", suggested artists and playlists.

use crate::api::{body_json, ApiError, Auth, St, R};
use crate::db::now_ms;
use crate::ext::{dz_artist, dz_track, http_get, norm, urlencode};
use crate::recommend::event_weight;
use axum::extract::{Query, Request, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS ext_plays (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  artist TEXT NOT NULL,
  ts INTEGER NOT NULL,
  played REAL NOT NULL,
  duration REAL NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ext_plays_user ON ext_plays(user_id, ts);
-- streaming plays from before an algorithm reset (kept for the yearly look backs)
CREATE TABLE IF NOT EXISTS ext_plays_archive (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  artist TEXT NOT NULL,
  ts INTEGER NOT NULL,
  played REAL NOT NULL,
  duration REAL NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ext_plays_archive_user ON ext_plays_archive(user_id, ts);
DROP VIEW IF EXISTS all_ext_plays;
CREATE VIEW all_ext_plays AS
  SELECT user_id, key, artist, ts, played, duration, kind, data FROM ext_plays
  UNION ALL SELECT user_id, key, artist, ts, played, duration, kind, data FROM ext_plays_archive;
"#;

const DAY: i64 = 86_400_000;
const HALF_LIFE: f64 = 45.0 * DAY as f64;

/// Setup assistant genre → catalog genre id (same table as in the app).
const GENRES: [(&str, u32); 20] = [
    ("pop", 132), ("rap", 116), ("rock", 152), ("alt", 85), ("dance", 113), ("electro", 106), ("rnb", 165),
    ("soul", 169), ("metal", 464), ("jazz", 129), ("classic", 98), ("latin", 197), ("reggae", 144), ("folk", 466),
    ("country", 84), ("blues", 153), ("film", 173), ("asia", 16), ("africa", 2), ("kids", 95),
];

/// A genre tag of a file ("Hip-Hop/Rap", "Alternative Rock" …) → catalog genre id.
pub fn genre_of_tag(tag: &str) -> Option<u32> {
    let t = tag.to_lowercase();
    const WORDS: [(&str, &str); 26] = [
        ("metal", "metal"), ("hip hop", "rap"), ("hip-hop", "rap"), ("hiphop", "rap"), ("rap", "rap"), ("trap", "rap"),
        ("r&b", "rnb"), ("rnb", "rnb"), ("soul", "soul"), ("jazz", "jazz"), ("classical", "classic"), ("klassik", "classic"),
        ("latin", "latin"), ("reggae", "reggae"), ("folk", "folk"), ("country", "country"), ("blues", "blues"),
        ("soundtrack", "film"), ("indie", "alt"), ("alternative", "alt"), ("punk", "rock"), ("rock", "rock"),
        ("techno", "electro"), ("house", "dance"), ("electro", "electro"), ("pop", "pop"),
    ];
    let key = WORDS.iter().find(|(w, _)| t.contains(w)).map(|x| x.1).or_else(|| (t.contains("dance") || t.contains("edm")).then_some("dance"))?;
    GENRES.iter().find(|(k, _)| *k == key).map(|x| x.1)
}
pub fn genre_name_key(id: u32) -> &'static str {
    genre_key(id)
}
fn genre_key(id: u32) -> &'static str {
    GENRES.iter().find(|x| x.1 == id).map(|x| x.0).unwrap_or("")
}

// ---------- party songs ----------
//
// The catalog's artist radio and its playlist search like to throw in Ballermann / après-ski /
// drinking songs ("Sauflieder"), because they are popular everywhere. They only come up for people
// who actually listen to them (or while a party playlist is playing).

/// Lower case, accents folded, everything else than letters and digits a space.
fn plain(s: &str) -> String {
    let t: String = s.to_lowercase().chars().map(crate::ext::fold).map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    format!(" {} ", t.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// Words in a title or album name that mark a party / drinking song (folded, with spaces around
/// them so only whole words match).
const PARTY_WORDS: &[&str] = &[
    " ballermann ", " mallorca ", " malle ", " apres ski ", " apresski ", " oktoberfest ", " wiesn ", " saufen ", " sauflied ",
    " saufi ", " schlagerparty ", " partyschlager ", " bierkonig ", " megapark ", " karneval ", " fasching ", " huttengaudi ", " huttenparty ",
    " skihutte ", " zeltfest ", " malle anja ",
];
/// Artists that make almost only party / drinking songs (folded main artist names).
const PARTY_ARTISTS: &[&str] = &[
    "ikke huftgold", "mia julia", "lorenz buffel", "peter wackel", "mickie krause", "jurgen drews", "ina colada", "almklausi",
    "tim toupet", "markus becker", "dj robin", "schurze", "julian sommer", "mallorca cowboys", "zipfelbuben", "dj otzi",
    "anton aus tirol", "isi gluck", "honk", "jurgen milski", "willi herren", "michael wendler", "tobee", "stefan sturmer",
    "matze knop", "melanie muller", "die draufganger", "dorfrocker", "malle anja", "krumel", "lollies", "bierkapitan",
    "dj mox", "partyshaker", "ingo ohne flamingo", "olaf henning", "axel fischer", "jorg bausch", "dj ostkurve", "partygeier", "lisa pac",
];

/// A Ballermann / après-ski / drinking song?
pub fn is_party(artist: &str, title: &str, album: &str) -> bool {
    let a = main_artist(artist);
    if PARTY_ARTISTS.contains(&a.as_str()) {
        return true;
    }
    let text = plain(&format!("{title} {album}"));
    PARTY_WORDS.iter().any(|w| text.contains(w))
}
fn song_is_party(s: &Song) -> bool {
    is_party(s.v["artist"].as_str().unwrap_or(""), s.v["title"].as_str().unwrap_or(""), s.v["album"].as_str().unwrap_or(""))
}
/// A playlist of the catalog made for parties ("Ballermann Hits", "Après Ski 2025", "Sauflieder" …).
fn party_playlist(title: &str) -> bool {
    let t = plain(title);
    is_party("", title, "") || [" party ", " party hits ", " sauf", " feiern ", " schlager "].iter().any(|w| t.contains(w))
}

// ---------- songs ----------

/// The first named artist: "A, B & C feat. D" → "a".
/// Catalog songs (artist|title keys) the user left out of the taste profile.
pub fn excluded_keys(db: &Connection, user_id: i64) -> HashSet<String> {
    excluded_all(db, user_id).1
}

/// Everything the user left out of the taste profile, read once: (local track ids, artist|title keys),
/// from single songs (settings: tasteExclude) and from whole playlists (settings: tastePlaylists).
/// The keys also cover other copies of a left-out song and survive a file getting a new id on a rescan;
/// the app marks a song as left out by the same key.
pub fn excluded_all(db: &Connection, user_id: i64) -> (HashSet<i64>, HashSet<String>) {
    let songs = db
        .query_row("SELECT data FROM user_settings WHERE user_id = ?", [user_id], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("tasteExclude").and_then(|a| a.as_array()).cloned())
        .unwrap_or_default();
    let (mut ids, mut keys) = (HashSet::new(), HashSet::new());
    for (tid, a, ti) in excluded_playlist_rows(db, user_id) {
        if let Some(id) = tid {
            ids.insert(id);
        }
        if !a.is_empty() && !ti.is_empty() {
            keys.insert(song_key(&a, &ti));
        }
    }
    for x in &songs {
        let id = x.get("id").and_then(|i| i.as_i64());
        if let Some(id) = id {
            ids.insert(id);
        }
        let a = x.get("artist").and_then(|a| a.as_str()).unwrap_or("");
        let t = x.get("title").and_then(|t| t.as_str()).unwrap_or("");
        if !a.is_empty() && !t.is_empty() {
            keys.insert(song_key(a, t));
        }
    }
    (ids, keys)
}

/// The songs of the playlists the user left out of the taste profile (settings: tastePlaylists,
/// refs like "playlist:12", "import:5" or "likes", also as { ref, name }).
/// Only the user's own playlists and the ones shared with them count.
/// (local track id, artist, title) of every song in the left-out playlists (names may be empty for local files).
fn excluded_playlist_rows(db: &Connection, user_id: i64) -> Vec<(Option<i64>, String, String)> {
    let refs: Vec<String> = db
        .query_row("SELECT data FROM user_settings WHERE user_id = ?", [user_id], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("tastePlaylists").and_then(|a| a.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        // "import:5" or { "ref": "import:5", "name": "…" }
        .filter_map(|x| x.as_str().or_else(|| x.get("ref").and_then(|r| r.as_str())).map(str::to_string))
        .take(500)
        .collect::<std::collections::BTreeSet<String>>()
        .into_iter()
        .collect();
    let mut out = Vec::new();
    for r in refs {
        let (kind, id) = r.split_once(':').unwrap_or((r.as_str(), ""));
        let id: i64 = id.parse().unwrap_or(0);
        let rows: Vec<(Option<i64>, String, String)> = match kind {
            "playlist" => rows_or_log(
                db,
                "SELECT t.id, t.artist, t.title FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id JOIN playlists p ON p.id = pt.playlist_id \
                 WHERE pt.playlist_id = ?1 AND (p.user_id = ?2 OR EXISTS (SELECT 1 FROM playlist_members m WHERE m.playlist_id = p.id AND m.user_id = ?2))",
                params![id, user_id],
                |r| Ok((Some(r.get(0)?), r.get(1)?, r.get(2)?)),
            ),
            "import" => rows_or_log(
                db,
                "SELECT it.track_id, it.artist, it.title FROM import_items it JOIN imports i ON i.id = it.import_id WHERE i.id = ?1 AND i.user_id = ?2",
                params![id, user_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            ),
            "likes" => {
                let mut v: Vec<(Option<i64>, String, String)> = rows_or_log(
                    db,
                    "SELECT t.id, t.artist, t.title FROM likes l JOIN tracks t ON t.id = l.track_id WHERE l.user_id = ?",
                    [user_id],
                    |r| Ok((Some(r.get(0)?), r.get(1)?, r.get(2)?)),
                );
                for d in rows_or_log(db, "SELECT data FROM ext_likes WHERE user_id = ?", [user_id], |r| r.get::<_, String>(0)) {
                    if let Ok(x) = serde_json::from_str::<Value>(&d) {
                        v.push((None, x["artist"].as_str().unwrap_or("").to_string(), x["title"].as_str().unwrap_or("").to_string()));
                    }
                }
                v
            }
            _ => Vec::new(),
        };
        out.extend(rows.into_iter().filter(|(tid, a, ti)| tid.is_some() || (!a.is_empty() && !ti.is_empty())));
    }
    out
}

/// The catalog's name for an artist is close enough to the asked one ("The Weeknd" ~ "Weeknd",
/// "Apache 207" ~ "Apache207"), so a search hit is the same artist and not someone else.
fn names_close(found: &str, asked: &str) -> bool {
    let (f, a) = (norm(found).replace(' ', ""), norm(asked).replace(' ', ""));
    let strip = |s: &str| s.strip_prefix("the").map(str::to_string).unwrap_or_else(|| s.to_string());
    let (f, a) = (strip(&f), strip(&a));
    !f.is_empty() && !a.is_empty() && (f == a || (a.len() >= 4 && f.starts_with(&a)) || (f.len() >= 4 && a.starts_with(&f)))
}

pub fn main_artist(a: &str) -> String {
    let l = a.to_lowercase();
    let mut cut = l.len();
    for sep in [",", " & ", " feat", " ft.", " x ", " und ", " and ", " with ", ";", "/"] {
        if let Some(i) = l.find(sep) {
            cut = cut.min(i);
        }
    }
    norm(&l[..cut])
}

/// Same song = same main artist + same title without "(Remastered)", "- Live", "feat." …
pub fn song_key(artist: &str, title: &str) -> String {
    format!("{}|{}", main_artist(artist), norm(title))
}

#[derive(Clone, Debug)]
pub struct Song {
    pub v: Value,
    pub artist: String,
    pub key: String,
    pub rank: f64,
}

impl Song {
    pub fn from(v: Value, rank: f64) -> Option<Song> {
        let artist = main_artist(v["artist"].as_str()?);
        let title = v["title"].as_str()?;
        if artist.is_empty() || title.is_empty() {
            return None;
        }
        Some(Song { key: format!("{artist}|{}", norm(title)), artist, v, rank })
    }
}

#[derive(Clone, Debug)]
pub struct ArtistRef {
    pub id: String,
    pub name: String,
    pub v: Value,
}

/// Where songs and similar artists come from. The real one asks Deezer's public API; tests use a fake.
pub trait Catalog: Send + Sync {
    fn find_artist(&self, name: &str) -> Option<ArtistRef>;
    fn related(&self, id: &str) -> Vec<ArtistRef>;
    fn top(&self, id: &str) -> Vec<Song>;
    /// Songs that fit an artist (the catalog's own artist radio).
    fn radio(&self, id: &str) -> Vec<Song>;
    fn genre_artists(&self, genre: u32) -> Vec<ArtistRef>;
    fn playlists(&self, q: &str) -> Vec<Value>;
}

// ---------- Deezer, with a small cache so the start page is quick and the API is not hammered ----------

pub struct Deezer;

fn cached(url: &str) -> Option<Value> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Value)>>> = OnceLock::new();
    let c = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some((at, v)) = c.lock().unwrap().get(url) {
        if at.elapsed() < Duration::from_secs(6 * 3600) {
            return Some(v.clone());
        }
    }
    let v = http_get(url).ok()?;
    if v.get("error").is_some() {
        return None;
    }
    let mut m = c.lock().unwrap();
    if m.len() > 3000 {
        m.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(6 * 3600));
        if m.len() > 3000 {
            m.clear();
        }
    }
    m.insert(url.to_string(), (Instant::now(), v.clone()));
    Some(v)
}

fn dz_songs(v: Option<Value>) -> Vec<Song> {
    let list = v.and_then(|v| v["data"].as_array().cloned()).unwrap_or_default();
    list.iter()
        .filter(|t| t["readable"].as_bool() != Some(false))
        .filter_map(|t| Song::from(dz_track(t), t["rank"].as_f64().unwrap_or(0.0)))
        .collect()
}
fn dz_artists(v: Option<Value>) -> Vec<ArtistRef> {
    let list = v.and_then(|v| v["data"].as_array().cloned()).unwrap_or_default();
    list.iter()
        .map(|a| ArtistRef { id: a["id"].to_string(), name: a["name"].as_str().unwrap_or("").to_string(), v: dz_artist(a) })
        .filter(|a| !a.name.is_empty())
        .collect()
}

impl Catalog for Deezer {
    fn find_artist(&self, name: &str) -> Option<ArtistRef> {
        let list = dz_artists(cached(&format!("https://api.deezer.com/search/artist?limit=5&q={}", urlencode(name))));
        let want = norm(name);
        // the exact name wins, else the first hit (the catalog sorts by fans) if its name is close;
        // a wrong artist would fill whole rows and mixes with music of a different corner
        list.iter().find(|a| norm(&a.name) == want).or_else(|| list.first().filter(|a| names_close(&a.name, name))).cloned()
    }
    fn related(&self, id: &str) -> Vec<ArtistRef> {
        dz_artists(cached(&format!("https://api.deezer.com/artist/{id}/related?limit=20")))
    }
    fn top(&self, id: &str) -> Vec<Song> {
        dz_songs(cached(&format!("https://api.deezer.com/artist/{id}/top?limit=15")))
    }
    fn radio(&self, id: &str) -> Vec<Song> {
        dz_songs(cached(&format!("https://api.deezer.com/artist/{id}/radio?limit=40")))
    }
    fn genre_artists(&self, genre: u32) -> Vec<ArtistRef> {
        dz_artists(cached(&format!("https://api.deezer.com/genre/{genre}/artists")))
    }
    fn playlists(&self, q: &str) -> Vec<Value> {
        let list = cached(&format!("https://api.deezer.com/search/playlist?limit=4&q={}", urlencode(q)))
            .and_then(|v| v["data"].as_array().cloned())
            .unwrap_or_default();
        list.into_iter()
            .filter(|p| p["nb_tracks"].as_i64().unwrap_or(0) >= 8)
            .map(|p| {
                json!({
                    "id": p["id"].to_string(), "title": p["title"].as_str().unwrap_or(""),
                    "cover": p["picture_medium"].as_str().unwrap_or(""),
                    "owner": p["user"]["name"].as_str().unwrap_or(""),
                    "count": p["nb_tracks"].as_i64().unwrap_or(0),
                })
            })
            .collect()
    }
}

// ---------- taste ----------

#[derive(Default, Debug)]
pub struct Taste {
    /// main artist → liking (likes, plays, follows; skips pull it down)
    pub artists: HashMap<String, f64>,
    /// main artist → how it is written
    pub names: HashMap<String, String>,
    /// song key → liking of that exact song
    pub songs: HashMap<String, f64>,
    /// song key → last time it played
    pub last: HashMap<String, i64>,
    /// song key → song data, for songs someone liked or played
    pub known: HashMap<String, Value>,
    pub liked: HashSet<String>,
    pub followed: HashSet<String>,
    /// main artists someone has heard at all (also the ones with a negative score)
    pub heard: HashSet<String>,
    pub genres: Vec<u32>,
    /// on repeat: most played lately
    pub repeat: Vec<(String, f64)>,
    /// genre id → how much of it plays from the own files (genre tags), for the genre mixes
    pub lib_genres: HashMap<u32, f64>,
    /// party / drinking songs are part of this person's taste (they play or like some)
    pub party_ok: bool,
    /// real plays of the last ~10 weeks (time, song key, weight), for the monthly mixes
    pub month_hist: Vec<(i64, String, f64)>,
    /// the user's offset from UTC in minutes, so months start at local midnight
    pub tz_min: i64,
    /// per folded main artist: (party songs, all songs) among the songs heard here
    party_counts: HashMap<String, (u32, u32)>,
}

impl Taste {
    pub fn artist_score(&self, a: &str) -> f64 {
        let max = self.artists.values().fold(1.0f64, |m, v| m.max(*v));
        (self.artists.get(a).copied().unwrap_or(0.0) / max).clamp(-1.0, 1.0)
    }
    /// The artists someone likes most, best first.
    pub fn top_artists(&self, n: usize) -> Vec<String> {
        let mut v: Vec<(&String, &f64)> = self.artists.iter().filter(|(_, s)| **s > 0.4).collect();
        v.sort_by(|a, b| b.1.partial_cmp(a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(b.0)));
        v.into_iter().take(n).map(|(k, _)| self.names.get(k).cloned().unwrap_or_else(|| k.clone())).collect()
    }
    pub fn knows(&self, artist: &str) -> bool {
        self.heard.contains(artist) || self.followed.contains(artist)
    }
    /// Liking for an artist without marking it as heard (Spotify's listener levels).
    pub(crate) fn add_liking(&mut self, name: &str, w: f64) {
        let k = main_artist(name);
        if k.is_empty() {
            return;
        }
        *self.artists.entry(k.clone()).or_insert(0.0) += w;
        let first = name.split([',', '&', ';']).next().unwrap_or(name).trim();
        self.names.entry(k).or_insert_with(|| first.to_string());
    }
    pub(crate) fn add_artist(&mut self, name: &str, w: f64) {
        let k = main_artist(name);
        if k.is_empty() {
            return;
        }
        *self.artists.entry(k.clone()).or_insert(0.0) += w;
        self.heard.insert(k.clone());
        let first = name.split([',', '&', ';']).next().unwrap_or(name).trim();
        self.names.entry(k).or_insert_with(|| first.to_string());
    }
}

/// Runs a read query; an error is logged and gives no rows instead of a panic
/// (a panic would poison the shared database mutex).
fn rows_or_log<T, P: rusqlite::Params>(db: &Connection, sql: &str, params: P, f: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>) -> Vec<T> {
    let res = db.prepare(sql).and_then(|mut st| Ok(st.query_map(params, f)?.filter_map(Result::ok).collect::<Vec<T>>()));
    match res {
        Ok(v) => v,
        Err(e) => {
            eprintln!("taste: query failed: {e}");
            Vec::new()
        }
    }
}

pub fn taste(db: &Connection, st_rec: Option<&crate::recommend::Recommender>, user_id: i64, now: i64) -> Taste {
    let mut t = Taste::default();
    // plays of catalog songs
    let rows: Vec<(String, String, i64, f64, f64, String, String)> = rows_or_log(
        db,
        "SELECT key, artist, ts, played, duration, kind, data FROM ext_plays WHERE user_id = ? ORDER BY ts DESC LIMIT 5000",
        [user_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
    );
    let mut repeat: HashMap<String, f64> = HashMap::new();
    // what was really played (no like bonus): the share of party songs is measured on this
    let mut played_w: HashMap<String, f64> = HashMap::new();
    // songs the user took out of the taste profile (settings: tasteExclude) do not count
    let left_out = excluded_keys(db, user_id);
    for (key, artist, ts, played, duration, kind, data) in rows {
        if left_out.contains(&key) {
            continue;
        }
        let w = event_weight(&crate::recommend::Event { track_id: 0, ts, played, duration, kind });
        let decay = 0.5f64.powf((now - ts).max(0) as f64 / HALF_LIFE);
        *t.songs.entry(key.clone()).or_insert(0.0) += w * decay;
        *played_w.entry(key.clone()).or_insert(0.0) += w * decay;
        t.add_artist(&artist, w * decay);
        t.last.entry(key.clone()).or_insert(ts);
        if w > 0.5 && now - ts < 30 * DAY {
            *repeat.entry(key.clone()).or_insert(0.0) += w;
        }
        if w > 0.5 && now - ts < 70 * DAY {
            t.month_hist.push((ts, key.clone(), w));
        }
        if !t.known.contains_key(&key) {
            if let Ok(v) = serde_json::from_str::<Value>(&data) {
                t.known.insert(key, v);
            }
        }
    }
    // liked catalog songs
    for d in rows_or_log(db, "SELECT data FROM ext_likes WHERE user_id = ?", [user_id], |r| r.get::<_, String>(0)) {
        let Ok(v) = serde_json::from_str::<Value>(&d) else { continue };
        let (a, ti) = (v["artist"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or(""));
        if a.is_empty() || ti.is_empty() {
            continue;
        }
        let key = song_key(a, ti);
        if left_out.contains(&key) {
            continue;
        }
        *t.songs.entry(key.clone()).or_insert(0.0) += 3.0;
        t.add_artist(a, 2.0);
        t.liked.insert(key.clone());
        t.known.entry(key).or_insert(v);
    }
    // followed artists (also the ones picked in the setup assistant)
    for n in rows_or_log(db, "SELECT name FROM follows WHERE user_id = ?", [user_id], |r| r.get::<_, String>(0)) {
        t.add_artist(&n, 4.0);
        t.followed.insert(main_artist(&n));
    }
    // artists of the own library
    if let Some(rec) = st_rec {
        let p = rec.profile_now(db, user_id);
        let mut v: Vec<(&String, &f64)> = p.artist_aff.iter().filter(|(_, s)| **s > 0.0).collect();
        v.sort_by(|a, b| b.1.partial_cmp(a.1).unwrap_or(std::cmp::Ordering::Equal));
        for (name, s) in v.into_iter().take(30) {
            t.add_artist(name, s.min(6.0));
        }
    }
    // genres from the setup assistant
    let settings: Option<String> = db.query_row("SELECT data FROM user_settings WHERE user_id = ?", [user_id], |r| r.get(0)).ok();
    if let Some(v) = settings.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
        for g in v["genres"].as_array().cloned().unwrap_or_default() {
            if let Some(id) = GENRES.iter().find(|(k, _)| Some(*k) == g.as_str()).map(|x| x.1) {
                t.genres.push(id);
            }
        }
    }
    // genre tags of the own files played this last year
    if let Ok(mut s) = db.prepare(
        "SELECT p.track_id, lower(t.genre), COUNT(*) FROM plays p JOIN tracks t ON t.id = p.track_id WHERE p.user_id = ? AND p.ts > ? AND p.kind != 'skip' AND t.genre != '' GROUP BY 1, 2",
    ) {
        let rows: Vec<(i64, String, i64)> = s
            .query_map(params![user_id, now - 365 * DAY], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default();
        // files taken out of the taste profile don't shape the genre mixes either
        let left_out_tracks = crate::recommend::excluded(db, user_id);
        for (_, tag, n) in rows.into_iter().filter(|(id, _, _)| !left_out_tracks.contains(id)) {
            if let Some(g) = genre_of_tag(&tag) {
                *t.lib_genres.entry(g).or_insert(0.0) += n as f64;
            }
        }
    }
    // what Spotify learned about this listener (imported top lists, segments, saved albums)
    crate::sptaste::apply(db, user_id, now, &left_out, &mut t);
    // party songs only count as taste when they are a real part of the listening: a few plays at one
    // party (or an autoplay that ran into them) must not fill the start page with them for weeks
    for v in t.known.values() {
        let e = t.party_counts.entry(main_artist(v["artist"].as_str().unwrap_or(""))).or_insert((0, 0));
        e.1 += 1;
        if is_party("", v["title"].as_str().unwrap_or(""), v["album"].as_str().unwrap_or("")) {
            e.0 += 1;
        }
    }
    t.party_ok = party_taste(&t, &played_w);
    // after the party check: a party playlist that only sits in the library does not open the door for them
    imported_playlists(db, user_id, &left_out, &mut t);
    let mut r: Vec<(String, f64)> = repeat.into_iter().filter(|(_, n)| *n >= 2.0).collect();
    r.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    t.repeat = r;
    t
}

/// Party / drinking songs are part of this person's taste: liked on purpose, an artist of them followed,
/// or a fair share (15 %) of everything played lately.
fn party_taste(t: &Taste, played: &HashMap<String, f64>) -> bool {
    let party_key = |k: &String| t.known.get(k).is_some_and(|v| is_party(v["artist"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or(""), v["album"].as_str().unwrap_or("")));
    if t.liked.iter().filter(|k| party_key(k)).count() >= 3 || t.followed.iter().any(|a| PARTY_ARTISTS.contains(&a.as_str())) {
        return true;
    }
    let (mut all, mut party, mut n) = (0.0, 0.0, 0);
    for (k, s) in played.iter().filter(|(_, s)| **s > 0.0) {
        all += s;
        if party_key(k) {
            party += s;
            if *s > 0.5 {
                n += 1;
            }
        }
    }
    n >= 3 && party >= 0.15 * all
}

/// An artist of mostly party songs: one of the known ones, or most of their songs heard here are party songs.
fn party_artist(t: &Taste, name: &str) -> bool {
    let a = main_artist(name);
    if PARTY_ARTISTS.contains(&a.as_str()) {
        return true;
    }
    let (party, all) = t.party_counts.get(&a).copied().unwrap_or((0, 0));
    party >= 2 && party * 2 >= all
}

/// The own files that are party / drinking songs, for someone whose taste they are not (None = they are).
/// A song counts when its name says so or when it sits in a party playlist of this user ("Party",
/// "Ballermann", "Après Ski" …, own or imported); all songs of an artist count when most of theirs do.
/// Songs this person plays themselves never count. Kept for a minute per user (the start page asks often).
pub fn party_library(db: &Connection, rec: &crate::recommend::Recommender, user_id: i64, now: i64) -> Option<HashSet<i64>> {
    type Kept = HashMap<i64, (i64, Option<std::sync::Arc<HashSet<i64>>>)>;
    static KEPT: std::sync::OnceLock<std::sync::Mutex<Kept>> = std::sync::OnceLock::new();
    let kept = KEPT.get_or_init(Default::default);
    if let Some((at, v)) = kept.lock().unwrap().get(&user_id) {
        if (now - at).abs() < 60_000 {
            return v.as_ref().map(|s| (**s).clone());
        }
    }
    let v = party_library_now(db, rec, user_id, now);
    let mut k = kept.lock().unwrap();
    k.retain(|_, (at, _)| (now - *at).abs() < 60_000);
    k.insert(user_id, (now, v.clone().map(std::sync::Arc::new)));
    v
}

fn party_library_now(db: &Connection, rec: &crate::recommend::Recommender, user_id: i64, now: i64) -> Option<HashSet<i64>> {
    if taste(db, Some(rec), user_id, now).party_ok {
        return None;
    }
    // (id, folded main artist, party by its name, song key)
    let tracks: Vec<(i64, String, bool, String)> = rows_or_log(db, "SELECT id, COALESCE(NULLIF(artist,''), album_artist), title, album FROM tracks", [], |r| {
        let (a, ti, al): (String, String, String) = (r.get(1)?, r.get(2)?, r.get(3)?);
        Ok((r.get(0)?, main_artist(&a), is_party(&a, &ti, &al), song_key(&a, &ti)))
    });
    let by_name: HashSet<i64> = tracks.iter().filter(|t| t.2).map(|t| t.0).collect();
    // every playlist of this user (own and imported) as (name, its songs on the server, its party songs by name, all its songs)
    let mut lists: HashMap<String, (String, Vec<i64>, u32, u32)> = HashMap::new();
    for (pid, name, tid) in rows_or_log(db, "SELECT p.id, p.name, pt.track_id FROM playlists p JOIN playlist_tracks pt ON pt.playlist_id = p.id WHERE p.user_id = ?", [user_id], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
    }) {
        let e = lists.entry(format!("p{pid}")).or_insert_with(|| (name, Vec::new(), 0, 0));
        e.1.push(tid);
        e.2 += u32::from(by_name.contains(&tid));
        e.3 += 1;
    }
    // the same song can be on the server more than once (album + best-of): all copies
    let mut keys: HashMap<&str, Vec<i64>> = HashMap::new();
    for (id, _, _, k) in &tracks {
        keys.entry(k.as_str()).or_default().push(*id);
    }
    for (iid, name, a, ti, al, tid) in rows_or_log(
        db,
        "SELECT i.id, i.name, it.artist, it.title, it.album, it.track_id FROM imports i JOIN import_items it ON it.import_id = i.id WHERE i.user_id = ? LIMIT 20000",
        [user_id],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, Option<i64>>(5)?)),
    ) {
        let e = lists.entry(format!("i{iid}")).or_insert_with(|| (name, Vec::new(), 0, 0));
        e.2 += u32::from(is_party(&a, &ti, &al));
        e.3 += 1;
        e.1.extend(tid);
        if let Some(ids) = keys.get(song_key(&a, &ti).as_str()) {
            e.1.extend(ids.iter().copied());
        }
    }
    // a party playlist: by its name, or because a fair part of it (a quarter, at least three) are party songs.
    // Its songs are downloaded to the server for it, but are no taste of their own.
    let mut party: HashSet<i64> = HashSet::new();
    // the share is taken of the whole playlist, not of the part that is on the server
    for (name, ids, n_party, n) in lists.values() {
        if party_playlist(name) || (*n_party >= 3 && n_party * 4 >= *n) {
            party.extend(ids.iter().copied());
        }
    }
    for (id, _, by_name, _) in &tracks {
        if *by_name {
            party.insert(*id);
        }
    }
    // an artist most of whose songs here are party songs (at least two): all of theirs
    let mut per_artist: HashMap<&str, (u32, u32)> = HashMap::new();
    for (id, a, _, _) in &tracks {
        let e = per_artist.entry(a.as_str()).or_default();
        e.1 += 1;
        if party.contains(id) {
            e.0 += 1;
        }
    }
    for (id, a, _, _) in &tracks {
        if !a.is_empty() && per_artist.get(a.as_str()).is_some_and(|(p, all)| *p >= 2 && p * 2 > *all) {
            party.insert(*id);
        }
    }
    // own files played lately: a party song played twice stays, and a real share of party plays opens the door
    let plays: Vec<(i64, i64)> = rows_or_log(
        db,
        "SELECT track_id, COUNT(*) FROM plays WHERE user_id = ? AND ts > ? AND (kind = 'complete' OR played >= 30) GROUP BY track_id",
        params![user_id, now - 90 * DAY],
        |r| Ok((r.get(0)?, r.get(1)?)),
    );
    let all: i64 = plays.iter().map(|x| x.1).sum();
    let in_party: i64 = plays.iter().filter(|x| party.contains(&x.0)).map(|x| x.1).sum();
    if in_party >= 3 && in_party * 100 >= all * 15 {
        return None;
    }
    for (id, n) in plays {
        if n >= 2 {
            party.remove(&id);
        }
    }
    Some(party)
}

/// All imported playlists count towards the taste, each by how much of it is really played:
/// a playlist that only sits there gives its artists a small push, one that runs every day a big one.
fn imported_playlists(db: &Connection, user_id: i64, left_out: &HashSet<String>, t: &mut Taste) {
    let items: Vec<(i64, String, String, String, String)> = rows_or_log(
        db,
        "SELECT i.id, i.name, it.artist, it.title, it.album FROM imports i JOIN import_items it ON it.import_id = i.id WHERE i.user_id = ? AND it.artist != '' ORDER BY i.updated DESC, i.id, it.pos LIMIT 20000",
        [user_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    );
    // capped, so a huge collection does not hold the shared database lock for long (newest imports first)
    let mut lists: std::collections::BTreeMap<i64, Vec<(String, String)>> = std::collections::BTreeMap::new();
    // per import: (name, party songs by name, songs)
    let mut kind: HashMap<i64, (String, usize, usize)> = HashMap::new();
    for (id, name, a, ti, al) in items {
        let e = kind.entry(id).or_insert_with(|| (name, 0, 0));
        e.2 += 1;
        e.1 += usize::from(is_party(&a, &ti, &al));
        let key = song_key(&a, &ti);
        if !left_out.contains(&key) {
            lists.entry(id).or_default().push((a, key));
        }
    }
    for (id, list) in &lists {
        // a party playlist (by name or mostly party songs) only shapes the taste of someone who listens to party songs
        let (name, n_party, n) = &kind[id];
        if !t.party_ok && (party_playlist(name) || (*n_party >= 3 && n_party * 4 >= *n)) {
            continue;
        }
        // how much of this playlist was played lately (plays and likes of its songs, already decayed)
        let heard: f64 = list.iter().map(|(_, k)| t.songs.get(k).copied().unwrap_or(0.0).max(0.0)).sum();
        let listened = (heard / (list.len() as f64 * 0.3).clamp(5.0, 40.0)).min(1.0);
        let w = 0.2 + 1.3 * listened;
        let mut per_artist: HashMap<String, (String, f64)> = HashMap::new();
        for (a, _) in list {
            let e = per_artist.entry(main_artist(a)).or_insert_with(|| (a.clone(), 0.0));
            e.1 += 1.0;
        }
        // in name order, so the first spelling kept for an artist does not depend on HashMap order
        let mut per_artist: Vec<(String, (String, f64))> = per_artist.into_iter().collect();
        per_artist.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, (name, n)) in per_artist {
            t.add_artist(&name, (w * n.sqrt()).min(4.0));
        }
    }
}

// ---------- scoring + spreading ----------

#[derive(Clone)]
struct Cand {
    s: Song,
    score: f64,
}

/// What a song is worth to this person right now. None = leave it out.
/// `party`: party / drinking songs may come up (they are part of the taste or a party playlist plays).
fn judge(t: &Taste, s: &Song, now: i64, party: bool) -> Option<f64> {
    let song = t.songs.get(&s.key).copied().unwrap_or(0.0);
    if song <= -1.5 {
        return None; // skipped again and again
    }
    // a party song nobody here asked for (a song they play themselves always stays)
    if !party && song <= 0.5 && !t.liked.contains(&s.key) && song_is_party(s) {
        return None;
    }
    let art = t.artist_score(&s.artist);
    // the taste decides, popularity only breaks ties (else the same chart hits come up for everyone)
    let mut v = 0.9 * art + 0.15 * (s.rank / 900_000.0).min(1.0);
    if song < 0.0 {
        v += 0.5 * song; // skipped once
    }
    if t.liked.contains(&s.key) {
        v += 0.3;
    }
    if let Some(last) = t.last.get(&s.key) {
        let age = now - last;
        if age < 3 * 3_600_000 {
            return None;
        } else if age < DAY {
            v -= 0.7;
        } else if age < 4 * DAY {
            v -= 0.25;
        }
    }
    Some(v)
}

/// Greedy spread: best first, never the same artist twice in a row, at most `per_artist`
/// songs of one artist in any 8, no song twice.
fn spread(mut pool: Vec<Cand>, limit: usize, per_artist: usize, taken: &mut HashSet<String>) -> Vec<Song> {
    pool.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.s.key.cmp(&b.s.key)));
    let mut out: Vec<Song> = Vec::new();
    let mut seen_title: HashSet<String> = HashSet::new();
    while out.len() < limit {
        let recent: Vec<&str> = out.iter().rev().take(7).map(|s| s.artist.as_str()).collect();
        let last = out.last().map(|s| s.artist.clone());
        let mut best: Option<(usize, f64)> = None;
        for (i, c) in pool.iter().enumerate().take(300) {
            if taken.contains(&c.s.key) {
                continue;
            }
            let title = c.s.key.split('|').nth(1).unwrap_or("").to_string();
            if seen_title.contains(&format!("{}|{title}", c.s.artist)) {
                continue;
            }
            let n = recent.iter().filter(|a| **a == c.s.artist).count();
            let mut v = c.score - 0.3 * n as f64;
            if Some(&c.s.artist) == last.as_ref() {
                v -= 10.0;
            }
            if n >= per_artist {
                v -= 5.0;
            }
            if best.map(|b| v > b.1).unwrap_or(true) {
                best = Some((i, v));
            }
        }
        let Some((i, _)) = best else { break };
        let c = pool.remove(i);
        taken.insert(c.s.key.clone());
        seen_title.insert(c.s.key.clone());
        out.push(c.s);
    }
    out
}

fn add_cands(pool: &mut HashMap<String, Cand>, t: &Taste, list: Vec<Song>, weight: f64, now: i64, rng: &mut StdRng) {
    add_cands_party(pool, t, list, weight, now, rng, t.party_ok)
}
fn add_cands_party(pool: &mut HashMap<String, Cand>, t: &Taste, list: Vec<Song>, weight: f64, now: i64, rng: &mut StdRng, party: bool) {
    let n = list.len().max(1) as f64;
    for (i, s) in list.into_iter().enumerate() {
        let Some(j) = judge(t, &s, now, party) else { continue };
        // earlier in the catalog's own list = fits better
        let score = weight * (1.0 - 0.5 * i as f64 / n) + j + rng.gen::<f64>() * 0.12;
        match pool.get_mut(&s.key) {
            // a song that several sources suggest is a safer bet
            Some(c) => c.score = c.score.max(score) + 0.15,
            None => {
                pool.insert(s.key.clone(), Cand { s, score });
            }
        }
    }
}

/// Runs the closures at the same time (the catalog answers one request at a time).
fn parallel<T: Send>(jobs: Vec<Box<dyn FnOnce() -> T + Send + '_>>) -> Vec<T> {
    std::thread::scope(|sc| {
        let hs: Vec<_> = jobs.into_iter().map(|j| sc.spawn(j)).collect();
        hs.into_iter().map(|h| h.join().ok()).collect::<Vec<_>>()
    })
    .into_iter()
    .flatten()
    .collect()
}

// ---------- autoplay ----------

#[derive(Clone)]
pub struct Seed {
    pub artist: String,
    pub title: String,
    /// only sent for the playing list (helps to spot a party playlist); may be empty
    pub album: String,
}

/// Songs that keep the mood of the last songs: the catalog's radio of their artists, the
/// artists' best songs and songs of similar artists, scored against the taste.
///
/// `context`: the songs of the list that is playing (the playlist or album someone started, without
/// the songs autoplay added). Its artists steer the radio as much as the last songs, so after a
/// playlist the music keeps that playlist's style instead of drifting off with one song.
#[allow(clippy::too_many_arguments)]
pub fn radio(cat: &dyn Catalog, t: &Taste, seeds: &[Seed], context: &[Seed], exclude: &HashSet<String>, limit: usize, now: i64, seed: u64) -> Vec<Value> {
    let mut rng = StdRng::seed_from_u64(seed);
    // most recent seed counts most
    let mut artists: Vec<(String, f64)> = Vec::new();
    for (i, s) in seeds.iter().rev().enumerate() {
        let k = main_artist(&s.artist);
        if k.is_empty() {
            continue;
        }
        let w = 1.0 / (1.0 + i as f64 * 0.5);
        match artists.iter_mut().find(|a| main_artist(&a.0) == k) {
            Some(a) => a.1 += w * 0.5,
            // the full name ("Earth, Wind & Fire"); the lookup falls back to the first name
            None => artists.push((s.artist.trim().to_string(), w)),
        }
    }
    artists.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    artists.truncate(3);
    // the playlist: how often each artist is in it
    let mut ctx: HashMap<String, (String, f64)> = HashMap::new();
    for s in context {
        let k = main_artist(&s.artist);
        if !k.is_empty() {
            ctx.entry(k).or_insert_with(|| (first_name(&s.artist), 0.0)).1 += 1.0;
        }
    }
    let ctx_max = ctx.values().fold(0.0f64, |m, v| m.max(v.1));
    let party_ctx = !context.is_empty() && context.iter().filter(|s| is_party(&s.artist, &s.title, &s.album)).count() * 5 >= context.len();
    if context.len() >= 6 {
        // a real playlist: its main artists join the seeds, the last songs count a little less
        for a in artists.iter_mut() {
            a.1 *= 0.7;
        }
        let mut top: Vec<(&String, &(String, f64))> = ctx.iter().collect();
        top.sort_by(|a, b| b.1 .1.partial_cmp(&a.1 .1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(b.0)));
        // a few of the playlist's artists, picked by how often they are in it, a bit different each time
        let mut picks: Vec<(String, f64)> = top.iter().take(12).map(|(_, (n, c))| (n.clone(), c / ctx_max * (0.6 + 0.4 * rng.gen::<f64>()))).collect();
        picks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        for (n, w) in picks {
            if artists.len() >= 5 {
                break;
            }
            if !artists.iter().any(|a| main_artist(&a.0) == main_artist(&n)) {
                artists.push((n, 0.5 + 0.5 * w));
            }
        }
    }
    if artists.is_empty() {
        return vec![];
    }
    let found: Vec<Option<ArtistRef>> =
        parallel(artists.iter().map(|(n, _)| Box::new(move || find_full_or_first(cat, n)) as Box<dyn FnOnce() -> _ + Send>).collect());
    let mut jobs: Vec<Box<dyn FnOnce() -> (f64, Vec<Song>) + Send>> = Vec::new();
    for (i, a) in found.iter().enumerate() {
        let Some(a) = a.clone() else { continue };
        let w = artists[i].1;
        let id = a.id.clone();
        jobs.push(Box::new(move || (1.0 * w, cat.radio(&id))));
        let id = a.id.clone();
        jobs.push(Box::new(move || (0.55 * w, cat.top(&id).into_iter().take(6).collect())));
    }
    // similar artists of three of them: more songs, and the "corner" the radio has to stay in.
    // After a playlist the corner is the playlist's: its most frequent artists come first, and an
    // artist that is in it only once (or not at all) does not widen it.
    let ctx_n = |a: &ArtistRef| ctx.get(&main_artist(&a.name)).map(|x| x.1).unwrap_or(0.0);
    let mut corner: Vec<&ArtistRef> = found.iter().flatten().collect();
    if context.len() >= 6 {
        // a playlist where every artist is in it once: then all of the found ones span the corner
        if corner.iter().any(|a| ctx_n(a) >= 2.0) {
            corner.retain(|a| ctx_n(a) >= 2.0);
        }
        corner.sort_by(|a, b| ctx_n(b).partial_cmp(&ctx_n(a)).unwrap_or(std::cmp::Ordering::Equal));
    }
    let ids: Vec<String> = corner.iter().take(3).map(|a| a.id.clone()).collect();
    let related: Vec<Vec<ArtistRef>> = parallel(ids.iter().map(|id| Box::new(move || cat.related(id)) as Box<dyn FnOnce() -> _ + Send>).collect());
    let mut near: HashSet<String> = corner.iter().map(|a| main_artist(&a.name)).collect();
    near.extend(ctx.keys().cloned());
    let mut more: Vec<ArtistRef> = Vec::new();
    for (i, list) in related.iter().enumerate() {
        near.extend(list.iter().take(15).map(|r| main_artist(&r.name)));
        // the first artist gets five similar ones, the others two each
        for r in list.iter().take(if i == 0 { 5 } else { 2 }) {
            if !more.iter().any(|m| m.id == r.id) {
                more.push(r.clone());
            }
        }
    }
    for r in more {
        jobs.push(Box::new(move || (0.7, cat.top(&r.id).into_iter().take(4).collect())));
    }
    let lists = parallel(jobs);
    let party = t.party_ok || party_ctx;
    let mut pool: HashMap<String, Cand> = HashMap::new();
    for (w, l) in lists {
        add_cands_party(&mut pool, t, l, w, now, &mut rng, party);
    }
    // the songs that just played: not again
    let mut taken: HashSet<String> = exclude.clone();
    for s in seeds {
        taken.insert(song_key(&s.artist, &s.title));
    }
    // the seed artist itself is fine, but not every other song
    let seed_artists: HashSet<String> = artists.iter().map(|a| main_artist(&a.0)).collect();
    let pool: Vec<Cand> = pool
        .into_values()
        .map(|mut c| {
            if seed_artists.contains(&c.s.artist) {
                c.score -= 0.25;
            }
            if let Some((_, n)) = ctx.get(&c.s.artist) {
                // an artist of the playlist: fits for sure
                c.score += 0.3 * (n / 3.0).min(1.0);
            } else if near.len() >= 5 && !near.contains(&c.s.artist) {
                // nobody in the playlist or around it: a different style
                c.score -= 0.45;
            }
            c
        })
        .collect();
    spread(pool, limit, 2, &mut taken).into_iter().map(|s| s.v).collect()
}

/// The artist by the full name first (bands like "Earth, Wind & Fire"), else by the first named one.
fn find_full_or_first(cat: &dyn Catalog, name: &str) -> Option<ArtistRef> {
    let first = first_name(name);
    cat.find_artist(name).or_else(|| (first != name).then(|| cat.find_artist(&first)).flatten())
}

/// "A, B & C" → "A".
fn first_name(artist: &str) -> String {
    artist.split([',', '&']).next().unwrap_or("").trim().to_string()
}

// ---------- start page ----------

fn day_seed(user: i64, now: i64, days: i64) -> u64 {
    (user as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ ((now / (days * DAY)) as u64)
}

/// Who is in a mix: the first artists, each once, the given one first.
fn mix_artists(songs: &[Song], first: Option<&str>) -> Vec<String> {
    let mut who: Vec<String> = first.map(|f| vec![f.to_string()]).unwrap_or_default();
    for s in songs {
        let n = s.v["artist"].as_str().unwrap_or("").split([',', '&']).next().unwrap_or("").trim().to_string();
        if !n.is_empty() && !who.iter().any(|w| main_artist(w) == main_artist(&n)) {
            who.push(n);
        }
    }
    who.truncate(4);
    who
}

/// Streyn Mixes by genre ("Rock Mix"): the genres someone plays most, from the artists they like
/// (the catalog's artists of each genre), the genre tags of the own files and the setup assistant.
/// Each mix: own favourites of that genre plus the best songs of its artists. New every day.
pub fn genre_mixes(cat: &dyn Catalog, t: &Taste, user: i64, now: i64) -> Vec<Value> {
    let lists: Vec<Vec<ArtistRef>> = parallel(GENRES.iter().map(|(_, g)| Box::new(move || cat.genre_artists(*g)) as Box<dyn FnOnce() -> _ + Send>).collect());
    let lib_max = t.lib_genres.values().fold(1.0f64, |m, v| m.max(*v));
    let mut scored: Vec<(u32, f64, &Vec<ArtistRef>)> = GENRES
        .iter()
        .zip(lists.iter())
        .map(|((_, g), l)| {
            let mut v: f64 = l.iter().map(|a| t.artist_score(&main_artist(&a.name)).max(0.0)).sum();
            v += 1.5 * t.lib_genres.get(g).copied().unwrap_or(0.0) / lib_max;
            if t.genres.contains(g) {
                v += 0.8;
            }
            (*g, v, l)
        })
        .filter(|x| x.1 >= 0.5 && !x.2.is_empty())
        .collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    let mut out = Vec::new();
    let mut rng = StdRng::seed_from_u64(day_seed(user, now, 1) ^ 0x6e);
    for (g, _, list) in scored.into_iter().take(4) {
        if out.len() >= 3 {
            break;
        }
        let names: HashSet<String> = list.iter().map(|a| main_artist(&a.name)).collect();
        // the genre's artists this person likes most, else the genre's best known ones
        let mut mine: Vec<&ArtistRef> = list.iter().filter(|a| t.artist_score(&main_artist(&a.name)) > 0.0).collect();
        mine.sort_by(|a, b| t.artist_score(&main_artist(&b.name)).partial_cmp(&t.artist_score(&main_artist(&a.name))).unwrap_or(std::cmp::Ordering::Equal));
        let mut seeds: Vec<&ArtistRef> = mine.into_iter().filter(|a| t.party_ok || !party_artist(t, &a.name)).take(3).collect();
        for a in list.iter().filter(|a| t.party_ok || !party_artist(t, &a.name)) {
            if seeds.len() >= 4 {
                break;
            }
            if !seeds.iter().any(|s| s.id == a.id) {
                seeds.push(a);
            }
        }
        let tops: Vec<Vec<Song>> = parallel(seeds.iter().map(|a| Box::new(move || cat.top(&a.id)) as Box<dyn FnOnce() -> _ + Send>).collect());
        let radio = seeds.first().map(|a| cat.radio(&a.id)).unwrap_or_default();
        let mut pool: HashMap<String, Cand> = HashMap::new();
        // in key order: the random values handed out per candidate must not depend on HashMap order
        let own: Vec<Song> = t
            .known
            .iter()
            .collect::<std::collections::BTreeMap<_, _>>()
            .into_iter()
            .filter(|(k, _)| t.songs.get(*k).copied().unwrap_or(0.0) > 0.5)
            .filter_map(|(_, v)| Song::from(as_catalog(v), 0.0))
            .filter(|s| names.contains(&s.artist))
            .collect();
        add_cands(&mut pool, t, own, 1.0, now, &mut rng);
        for l in tops {
            add_cands(&mut pool, t, l.into_iter().take(8).collect(), 0.8, now, &mut rng);
        }
        add_cands(&mut pool, t, radio, 0.6, now, &mut rng);
        let mut mt = HashSet::new();
        let songs = spread(pool.into_values().collect(), 30, 2, &mut mt);
        if songs.len() < 10 {
            continue;
        }
        let key = genre_key(g);
        out.push(json!({
            "id": format!("genre-{key}"), "kind": "genre", "genre": key,
            "artists": mix_artists(&songs, seeds.first().map(|a| a.name.as_str())),
            "picture": seeds.first().map(|a| a.v["picture"].clone()).unwrap_or(Value::Null),
            "tracks": songs.into_iter().map(|s| s.v).collect::<Vec<_>>(),
        }));
    }
    out
}

/// Streyn Mixes around one artist ("Linkin Park Mix"): their best songs and the songs around them.
fn artist_mixes(t: &Taste, infos: &[ArtistLike], user: i64, now: i64) -> Vec<Value> {
    let mut out = Vec::new();
    let mut rng = StdRng::seed_from_u64(day_seed(user, now, 1) ^ 0xa7);
    for inf in infos.iter().take(3) {
        let mut pool: HashMap<String, Cand> = HashMap::new();
        add_cands(&mut pool, t, inf.top.clone(), 1.2, now, &mut rng);
        add_cands(&mut pool, t, inf.radio.clone(), 0.8, now, &mut rng);
        let mut mt = HashSet::new();
        let songs = spread(pool.into_values().collect(), 30, 3, &mut mt);
        if songs.len() < 10 {
            continue;
        }
        out.push(json!({
            "id": format!("artist-{}", main_artist(&inf.a.name).replace(' ', "-")), "kind": "artist", "artist": inf.a.name,
            "artists": mix_artists(&songs, Some(&inf.a.name)),
            "picture": inf.a.v["picture"],
            "tracks": songs.into_iter().map(|s| s.v).collect::<Vec<_>>(),
        }));
    }
    out
}

/// (year, month) of a moment in the user's time zone.
fn local_month(ts: i64, tz_min: i64) -> (i32, u32) {
    let (y, m, _) = crate::wrapped::civil((ts + tz_min * 60_000).div_euclid(DAY));
    (y, m)
}

/// Monthly mixes: "December Mix" = what someone plays most this month plus new songs around it
/// (new every day while the month runs), and a look back at last month's most played songs.
/// `days`: the days of that month with listening, drawn on the cover.
fn monthly_mixes(t: &Taste, infos: &[ArtistLike], user: i64, now: i64) -> Vec<Value> {
    let this = local_month(now, t.tz_min);
    let last = if this.1 == 1 { (this.0 - 1, 12) } else { (this.0, this.1 - 1) };
    let mut out = Vec::new();
    for (ym, current) in [(this, true), (last, false)] {
        let mut per: HashMap<&str, f64> = HashMap::new();
        let mut days: std::collections::BTreeSet<u32> = std::collections::BTreeSet::new();
        for (ts, key, w) in &t.month_hist {
            if local_month(*ts, t.tz_min) != ym {
                continue;
            }
            *per.entry(key.as_str()).or_insert(0.0) += w;
            days.insert(crate::wrapped::civil((ts + t.tz_min * 60_000).div_euclid(DAY)).2);
        }
        let mut top: Vec<(&str, f64)> = per.into_iter().collect();
        top.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(b.0)));
        let heard: Vec<Song> = top
            .iter()
            .filter_map(|(k, _)| t.known.get(*k))
            .filter(|v| t.party_ok || !is_party(v["artist"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or(""), v["album"].as_str().unwrap_or("")))
            .filter_map(|v| Song::from(as_catalog(v), 0.0))
            .collect();
        // a month needs a little listening before it gets a mix of its own
        if heard.len() < if current { 6 } else { 10 } {
            continue;
        }
        let songs: Vec<Song> = if current {
            // the month's favourites lead (most played first), new songs from their corner fill up to 30
            let mut pool: HashMap<String, Cand> = HashMap::new();
            let n = heard.len().max(1) as f64;
            for (i, s) in heard.iter().take(18).enumerate() {
                pool.insert(s.key.clone(), Cand { s: s.clone(), score: 3.0 - i as f64 / n });
            }
            let month_artists: HashSet<&str> = heard.iter().take(18).map(|s| s.artist.as_str()).collect();
            let mut rng = StdRng::seed_from_u64(day_seed(user, now, 1) ^ 0x30);
            for inf in infos.iter().filter(|i| month_artists.contains(main_artist(&i.a.name).as_str())) {
                let fresh: Vec<Song> = inf.radio.iter().filter(|s| !pool.contains_key(&s.key)).cloned().collect();
                add_cands(&mut pool, t, fresh, 0.7, now, &mut rng);
            }
            let mut mt = HashSet::new();
            spread(pool.into_values().collect(), 30, 3, &mut mt)
        } else {
            // last month as it was: the most played songs in order, still never one artist twice in a row
            let mut pool: Vec<Cand> = Vec::new();
            let n = heard.len().max(1) as f64;
            for (i, s) in heard.into_iter().take(40).enumerate() {
                pool.push(Cand { s, score: 3.0 - i as f64 / n });
            }
            let mut mt = HashSet::new();
            spread(pool, 30, 4, &mut mt)
        };
        if songs.is_empty() {
            continue;
        }
        let lead = songs.first().map(|s| s.artist.clone()).unwrap_or_default();
        let picture = infos.iter().find(|i| main_artist(&i.a.name) == lead).map(|i| i.a.v["picture"].clone()).unwrap_or(Value::Null);
        out.push(json!({
            "id": format!("month-{}-{:02}", ym.0, ym.1), "kind": "month", "year": ym.0, "month": ym.1, "current": current,
            "days": days.into_iter().collect::<Vec<_>>(),
            "artists": mix_artists(&songs, None),
            "picture": picture,
            "tracks": songs.into_iter().map(|s| s.v).collect::<Vec<_>>(),
        }));
    }
    out
}

/// What the mixes need to know about one favourite artist.
pub struct ArtistLike {
    a: ArtistRef,
    related: Vec<ArtistRef>,
    top: Vec<Song>,
    radio: Vec<Song>,
}

/// `streyn` = make the Streyn Mixes (they can be switched off in the settings).
pub fn for_you(cat: &dyn Catalog, t: &Taste, extra: &[String], user: i64, now: i64, streyn: bool) -> Value {
    // the start page grows from the favourite artists: party artists only seed it for people who listen to them
    let fits = |n: &String| t.party_ok || !party_artist(t, n);
    let mut names: Vec<String> = t.top_artists(14).into_iter().filter(fits).take(6).collect();
    for e in extra.iter().filter(|e| fits(e)) {
        if names.len() < 6 && !names.iter().any(|n| main_artist(n) == main_artist(e)) {
            names.push(e.clone());
        }
    }
    let cold = names.is_empty();
    // nothing heard yet: start from the genres picked in the setup assistant
    if cold {
        // no genres picked either: what is popular everywhere (genre 0 = all)
        let genres: Vec<u32> = if t.genres.is_empty() { vec![0] } else { t.genres.clone() };
        let lists: Vec<Vec<ArtistRef>> = parallel(genres.iter().take(4).map(|g| Box::new(move || cat.genre_artists(*g)) as Box<dyn FnOnce() -> _ + Send>).collect());
        for i in 0..3 {
            for l in &lists {
                if let Some(a) = l.get(i) {
                    names.push(a.name.clone());
                }
            }
        }
        names.truncate(5);
    }
    if names.is_empty() {
        return json!({ "rows": [], "artists": [], "playlists": [], "mixes": [], "genreMixes": [], "artistMixes": [], "monthMixes": [], "discover": [], "onRepeat": on_repeat(t), "cold": cold });
    }
    // per artist: who they are, similar artists, best songs and the radio
    type Info = ArtistLike;
    let infos: Vec<Option<Info>> = parallel(
        names
            .iter()
            .map(|n| {
                Box::new(move || {
                    let a = cat.find_artist(n)?;
                    let (related, (top, radio)) = std::thread::scope(|sc| {
                        let r = sc.spawn(|| cat.related(&a.id));
                        let tp = sc.spawn(|| cat.top(&a.id));
                        let rd = sc.spawn(|| cat.radio(&a.id));
                        (r.join().unwrap_or_default(), (tp.join().unwrap_or_default(), rd.join().unwrap_or_default()))
                    });
                    Some(Info { a, related, top, radio })
                }) as Box<dyn FnOnce() -> _ + Send>
            })
            .collect(),
    );
    // the catalog can answer a name with another (party) artist
    let infos: Vec<Info> = infos.into_iter().flatten().filter(|i| fits(&i.a.name)).collect();
    let playlists_for: Vec<String> = names.iter().take(3).cloned().collect();
    let pls: Vec<Vec<Value>> = parallel(playlists_for.iter().map(|n| Box::new(move || cat.playlists(n)) as Box<dyn FnOnce() -> _ + Send>).collect());

    // artists that several favourites point to are the best new ones (like "fans also like")
    let mut votes: HashMap<String, (f64, Value)> = HashMap::new();
    for inf in &infos {
        for (i, r) in inf.related.iter().enumerate() {
            let k = main_artist(&r.name);
            let e = votes.entry(k).or_insert((0.0, r.v.clone()));
            e.0 += 1.0 - i as f64 / 40.0;
        }
    }
    let mut taken: HashSet<String> = HashSet::new();

    // Daily Mixes: one per favourite, own favourites of that corner mixed with new songs, new each day
    let mut mixes = Vec::new();
    let mut rng = StdRng::seed_from_u64(day_seed(user, now, 1));
    let mut used_seed: HashSet<String> = HashSet::new();
    for inf in infos.iter().take(4) {
        let ak = main_artist(&inf.a.name);
        // an artist that is already "similar" to an earlier mix belongs to that one
        if used_seed.iter().any(|s| infos.iter().any(|o| main_artist(&o.a.name) == *s && o.related.iter().take(8).any(|r| main_artist(&r.name) == ak))) {
            continue;
        }
        used_seed.insert(ak.clone());
        let near: HashSet<String> = std::iter::once(ak.clone()).chain(inf.related.iter().take(10).map(|r| main_artist(&r.name))).collect();
        let mut pool: HashMap<String, Cand> = HashMap::new();
        // songs this person already loves from this corner
        // in key order: the random values handed out per candidate must not depend on HashMap order
        let own: Vec<Song> = t
            .known
            .iter()
            .collect::<std::collections::BTreeMap<_, _>>()
            .into_iter()
            .filter(|(k, _)| t.songs.get(*k).copied().unwrap_or(0.0) > 0.8)
            .filter_map(|(_, v)| Song::from(as_catalog(v), 0.0))
            .filter(|s| near.contains(&s.artist))
            .collect();
        add_cands(&mut pool, t, own, 1.0, now, &mut rng);
        add_cands(&mut pool, t, inf.top.iter().take(8).cloned().collect(), 0.8, now, &mut rng);
        add_cands(&mut pool, t, inf.radio.clone(), 0.9, now, &mut rng);
        let mut mt = HashSet::new();
        let songs = spread(pool.into_values().collect(), 30, 2, &mut mt);
        if songs.len() < 8 {
            continue;
        }
        let mut who: Vec<String> = Vec::new();
        for s in &songs {
            let n = s.v["artist"].as_str().unwrap_or("").split([',', '&']).next().unwrap_or("").trim().to_string();
            if !n.is_empty() && !who.iter().any(|w| main_artist(w) == main_artist(&n)) {
                who.push(n);
            }
        }
        // the seed artist first, then who else is in it
        who.retain(|w| main_artist(w) != ak);
        who.insert(0, inf.a.name.clone());
        who.truncate(4);
        mixes.push(json!({
            "id": format!("daily-{}", mixes.len() + 1),
            "kind": "daily",
            "n": mixes.len() + 1,
            "title": format!("Daily Mix {}", mixes.len() + 1),
            "artists": who,
            "picture": inf.a.v["picture"],
            "tracks": songs.into_iter().map(|s| s.v).collect::<Vec<_>>(),
        }));
    }

    let (genre_mixes, artist_mixes, month_mixes) = if streyn { (genre_mixes(cat, t, user, now), artist_mixes(t, &infos, user, now), monthly_mixes(t, &infos, user, now)) } else { (vec![], vec![], vec![]) };
    if !streyn {
        mixes.clear();
    }

    // Discover: songs of artists not heard yet, new every week
    let mut rng = StdRng::seed_from_u64(day_seed(user, now, 7));
    let mut pool: HashMap<String, Cand> = HashMap::new();
    for inf in &infos {
        let fresh: Vec<Song> = inf.radio.iter().filter(|s| !t.knows(&s.artist) && main_artist(&inf.a.name) != s.artist).cloned().collect();
        add_cands(&mut pool, t, fresh, 0.6, now, &mut rng);
    }
    let pool: Vec<Cand> = pool
        .into_values()
        .map(|mut c| {
            c.score += 0.4 * votes.get(&c.s.artist).map(|v| v.0).unwrap_or(0.0).min(3.0) / 3.0 + rng.gen::<f64>() * 0.3;
            c
        })
        .collect();
    let discover: Vec<Value> = spread(pool, 30, 1, &mut taken).into_iter().map(|s| s.v).collect();

    // "Because you listen to …": the radio of each favourite, without the favourite itself
    let mut rows = Vec::new();
    let mut rng = StdRng::seed_from_u64(day_seed(user, now, 1) ^ 7);
    for inf in infos.iter().take(4) {
        let ak = main_artist(&inf.a.name);
        let mut pool = HashMap::new();
        add_cands(&mut pool, t, inf.radio.iter().filter(|s| s.artist != ak).cloned().collect(), 1.0, now, &mut rng);
        let tracks: Vec<Value> = spread(pool.into_values().collect(), 12, 1, &mut taken).into_iter().map(|s| s.v).collect();
        if tracks.len() >= 4 {
            rows.push(json!({ "because": inf.a.name, "picture": inf.a.v["picture"], "tracks": tracks }));
        }
    }

    // artists to try: most votes, not known yet
    let mut va: Vec<(String, (f64, Value))> = votes.into_iter().filter(|(k, _)| !t.knows(k) && (t.party_ok || !PARTY_ARTISTS.contains(&k.as_str()))).collect();
    va.sort_by(|a, b| b.1 .0.partial_cmp(&a.1 .0).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    let artists: Vec<Value> = va.into_iter().take(16).map(|(_, (_, v))| v).collect();

    let mut playlists = Vec::new();
    let mut seen_p = HashSet::new();
    for l in pls {
        for p in l {
            // the playlist search likes party compilations ("Ballermann Hits 2025" with one song of the artist)
            if !t.party_ok && party_playlist(p["title"].as_str().unwrap_or("")) {
                continue;
            }
            if seen_p.insert(p["id"].to_string()) {
                playlists.push(p);
            }
        }
    }
    playlists.truncate(12);
    json!({
        "mixes": mixes, "genreMixes": genre_mixes, "artistMixes": artist_mixes, "monthMixes": month_mixes,
        "discover": discover, "onRepeat": on_repeat(t), "rows": rows,
        "artists": artists, "playlists": playlists, "cold": cold,
    })
}

fn on_repeat(t: &Taste) -> Vec<Value> {
    t.repeat
        .iter()
        .filter_map(|(k, _)| t.known.get(k).filter(|v| t.party_ok || t.liked.contains(k) || !is_party(v["artist"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or(""), v["album"].as_str().unwrap_or(""))))
        .map(as_catalog)
        .take(30)
        .collect()
}

// ---------- recording plays of catalog songs ----------

/// A play of a catalog song (from POST /api/events). `song` is the song as the app shows it.
/// Stores a play of a catalog song. Ok(false): the input was rejected; Err: the write failed.
pub fn record(db: &Connection, user_id: i64, song: &Value, kind: &str, played: f64, duration: f64, ts: i64) -> rusqlite::Result<bool> {
    let (artist, title) = (song["artist"].as_str().unwrap_or(""), song["title"].as_str().unwrap_or(""));
    if artist.is_empty() || title.is_empty() || !["complete", "skip", "partial"].contains(&kind) {
        return Ok(false);
    }
    let data = song.to_string();
    if data.len() > 4096 {
        return Ok(false);
    }
    db.execute(
        "INSERT INTO ext_plays (user_id, key, artist, ts, played, duration, kind, data) VALUES (?,?,?,?,?,?,?,?)",
        params![user_id, song_key(artist, title), artist, ts, played, duration, kind, data],
    )?;
    Ok(true)
}

// ---------- HTTP ----------

pub fn routes() -> Router<St> {
    Router::new()
        .route("/catalog/radio", post(radio_route))
        .route("/catalog/foryou", get(foryou_route))
        .route("/catalog/playlists", get(playlists_route))
        .route("/taste/excluded", get(excluded_route))
        .route("/taste/reset", post(reset_route))
        .route("/taste/history/delete", post(history_delete_route))
}

/// Deletes this user's whole listening history for good: the live plays and the archive that
/// Wrapped and the top songs read. Likes, follows, playlists and settings stay.
async fn history_delete_route(State(st): State<St>, Auth(u, _): Auth) -> R {
    let uid = u.id;
    let n = tokio::task::spawn_blocking(move || -> Result<usize, ApiError> {
        let fail = |step: &str, e: rusqlite::Error| {
            eprintln!("history delete: {step}: {e}");
            ApiError::new(500, "internal")
        };
        let mut db = st.db.lock().unwrap();
        let tx = db.transaction().map_err(|e| fail("begin", e))?;
        let mut n = 0;
        for t in ["ext_plays", "ext_plays_archive", "plays", "plays_archive"] {
            n += tx
                .execute(&format!("DELETE FROM {t} WHERE user_id = ?"), [uid])
                .map_err(|e| fail(t, e))?;
        }
        n += crate::sptaste::forget(&tx, uid).map_err(|e| fail("sp_taste", e))?;
        tx.commit().map_err(|e| fail("commit", e))?;
        st.rec.invalidate();
        Ok(n)
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))??;
    Ok(Json(json!({ "ok": true, "removed": n })))
}

/// Starts the suggestions over: forgets what this user played (own files and other platforms), so
/// mixes, autoplay and the start page learn anew. The plays move to the archive, so Wrapped and the
/// yearly top songs keep them. Likes, follows, playlists and settings stay.
async fn reset_route(State(st): State<St>, Auth(u, _): Auth) -> R {
    let uid = u.id;
    let n = tokio::task::spawn_blocking(move || -> Result<usize, ApiError> {
        let fail = |step: &str, e: rusqlite::Error| {
            eprintln!("taste reset: {step}: {e}");
            ApiError::new(500, "internal")
        };
        let mut db = st.db.lock().unwrap();
        let tx = db.transaction().map_err(|e| fail("begin", e))?;
        // the suggestions forget the plays, Wrapped and the yearly top songs keep them (archive)
        tx.execute(
            "INSERT INTO ext_plays_archive (user_id, key, artist, ts, played, duration, kind, data) SELECT user_id, key, artist, ts, played, duration, kind, data FROM ext_plays WHERE user_id = ?",
            [uid],
        )
        .map_err(|e| fail("archive ext_plays", e))?;
        tx.execute(
            "INSERT INTO plays_archive (user_id, track_id, ts, played, duration, kind) SELECT user_id, track_id, ts, played, duration, kind FROM plays WHERE user_id = ?",
            [uid],
        )
        .map_err(|e| fail("archive plays", e))?;
        let a = tx.execute("DELETE FROM ext_plays WHERE user_id = ?", [uid]).map_err(|e| fail("delete ext_plays", e))?;
        let b = tx.execute("DELETE FROM plays WHERE user_id = ?", [uid]).map_err(|e| fail("delete plays", e))?;
        // the picture brought over from Spotify is listening too
        crate::sptaste::forget(&tx, uid).map_err(|e| fail("delete sp_taste", e))?;
        tx.commit().map_err(|e| fail("commit", e))?;
        // here and not after the await: also when the app hangs up before the answer
        st.rec.invalidate();
        Ok(a + b)
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))??;
    Ok(Json(json!({ "ok": true, "removed": n })))
}

/// The songs of the playlists left out of the taste profile, so the app can skip them too
/// (its own artist count for the start page).
async fn excluded_route(State(st): State<St>, Auth(u, _): Auth) -> R {
    let uid = u.id;
    let out = tokio::task::spawn_blocking(move || {
        let db = st.db.lock().unwrap();
        let mut seen = HashSet::new();
        excluded_playlist_rows(&db, uid)
            .into_iter()
            // the app makes its own keys from these, so only exact repeats are left out
            .filter(|(_, a, ti)| !a.is_empty() && !ti.is_empty() && seen.insert((a.to_lowercase(), ti.to_lowercase())))
            .map(|(_, a, ti)| json!({ "artist": a, "title": ti }))
            .collect::<Vec<Value>>()
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))?;
    Ok(Json(json!({ "songs": out })))
}

/// The song in the shape the catalog gives it (source, ext_id, title, artist, …).
pub fn as_catalog(v: &Value) -> Value {
    let ext = &v["ext"];
    json!({
        "source": v["source"].as_str().or(ext["source"].as_str()).unwrap_or(""),
        "ext_id": v["ext_id"].as_str().or(ext["id"].as_str()).unwrap_or(""),
        "title": v["title"].as_str().unwrap_or(""), "artist": v["artist"].as_str().unwrap_or(""),
        "album": v["album"].as_str().unwrap_or(""), "duration": v["duration"].as_f64().unwrap_or(0.0),
        "cover": v["cover"].as_str().unwrap_or(""), "url": v["url"].as_str().or(ext["url"].as_str()).unwrap_or(""),
    })
}

/// { seeds: [{title, artist}], context: [{title, artist}], exclude: ["artist|title" or song keys], limit }
async fn radio_route(State(st): State<St>, Auth(u, _): Auth, req: Request) -> R {
    let b: Value = body_json(req).await?;
    let seeds: Vec<Seed> = b["seeds"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .rev()
        .take(5)
        .rev()
        .filter_map(|s| {
            let (a, ti) = (s["artist"].as_str()?.trim(), s["title"].as_str()?.trim());
            (!a.is_empty() && !ti.is_empty()).then(|| Seed { artist: a.chars().take(200).collect(), title: ti.chars().take(200).collect(), album: String::new() })
        })
        .collect();
    if seeds.is_empty() {
        return Err(ApiError::new(400, "bad_json"));
    }
    let exclude: HashSet<String> = b["exclude"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .take(500)
        .filter_map(|x| {
            // a ready song key ("artist|title") or a song object
            if let Some(k) = x.as_str() {
                let k = k.trim();
                return (!k.is_empty()).then(|| k.to_string());
            }
            let (a, ti) = (x["artist"].as_str()?, x["title"].as_str()?);
            Some(song_key(a, ti))
        })
        .collect();
    // the list that is playing (playlist, album …): up to 300 of its songs
    let context: Vec<Seed> = b["context"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .take(300)
        .filter_map(|s| {
            let (a, ti, al) = (s["artist"].as_str()?.trim(), s["title"].as_str().unwrap_or("").trim(), s["album"].as_str().unwrap_or("").trim());
            (!a.is_empty()).then(|| Seed { artist: a.chars().take(200).collect(), title: ti.chars().take(200).collect(), album: al.chars().take(200).collect() })
        })
        .collect();
    let limit = b["limit"].as_u64().unwrap_or(15).clamp(1, 50) as usize;
    let now = now_ms();
    let uid = u.id;
    let out = tokio::task::spawn_blocking(move || {
        let (t, left_out) = {
            let db = st.db.lock().unwrap();
            (taste(&db, Some(&st.rec), uid, now), excluded_keys(&db, uid))
        };
        let (seeds, context) = steer_without(seeds, context, &left_out);
        radio(&Deezer, &t, &seeds, &context, &exclude, limit, now, now as u64)
    })
        .await
        .map_err(|_| ApiError::new(500, "internal"))?;
    Ok(Json(json!(out)))
}

/// Songs left out of the taste profile do not steer autoplay: they leave the seeds and the playing
/// list. When only such songs were played, the rest of the list leads; when nothing is left at all,
/// the songs stay, so the music still goes on (the picks are scored against the taste either way).
fn steer_without(seeds: Vec<Seed>, context: Vec<Seed>, left_out: &HashSet<String>) -> (Vec<Seed>, Vec<Seed>) {
    if left_out.is_empty() {
        return (seeds, context);
    }
    let keep = |s: &Seed| s.title.is_empty() || !left_out.contains(&song_key(&s.artist, &s.title));
    let ctx: Vec<Seed> = context.iter().filter(|s| keep(s)).cloned().collect();
    let mut kept: Vec<Seed> = seeds.iter().filter(|s| keep(s)).cloned().collect();
    if kept.is_empty() {
        // the radio steers by artist, so list songs without a title still do
        kept = ctx[ctx.len().saturating_sub(5)..].iter().map(|s| Seed { album: String::new(), ..s.clone() }).collect();
    }
    if kept.is_empty() {
        return (seeds, context);
    }
    (kept, ctx)
}

/// Playlists of the catalog for a category name (browse without Spotify). ?q=rock
async fn playlists_route(Auth(_, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let q: String = q.get("q").map(|s| s.chars().take(80).collect()).unwrap_or_default();
    if q.trim().is_empty() {
        return Ok(Json(json!([])));
    }
    let out = tokio::task::spawn_blocking(move || {
        let list = cached(&format!("https://api.deezer.com/search/playlist?limit=50&q={}", urlencode(&q)))
            .and_then(|v| v["data"].as_array().cloned())
            .unwrap_or_default();
        list.into_iter()
            .filter(|p| p["nb_tracks"].as_i64().unwrap_or(0) >= 5)
            .map(|p| {
                json!({
                    "id": p["id"].to_string(), "title": p["title"].as_str().unwrap_or(""),
                    "cover": p["picture_xl"].as_str().or(p["picture_medium"].as_str()).unwrap_or(""),
                    "owner": p["user"]["name"].as_str().unwrap_or(""), "count": p["nb_tracks"].as_i64().unwrap_or(0),
                })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| ApiError::new(500, "internal"))?;
    Ok(Json(json!(out)))
}

/// Start page suggestions. ?artists=a|b also counts (artists the app knows of, e.g. from imports).
async fn foryou_route(State(st): State<St>, Auth(u, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let extra: Vec<String> = q
        .get("artists")
        .map(|s| s.split('|').map(|x| x.trim().chars().take(80).collect::<String>()).filter(|x| !x.is_empty()).take(5).collect())
        .unwrap_or_default();
    let now = now_ms();
    let uid = u.id;
    let out = tokio::task::spawn_blocking(move || {
        // profile and settings under one lock, released before the catalog requests start
        let (t, streyn) = {
            let db = st.db.lock().unwrap();
            let mut t = taste(&db, Some(&st.rec), uid, now);
            t.tz_min = q.get("tz").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0).clamp(-840, 840);
            // the Streyn Mixes can be switched off in the settings (account setting "streynMixes")
            let streyn = db
                .query_row("SELECT data FROM user_settings WHERE user_id = ?", [uid], |r| r.get::<_, String>(0))
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .map(|v| v["streynMixes"].as_bool() != Some(false))
                .unwrap_or(true);
            (t, streyn)
        };
        for_you(&Deezer, &t, &extra, uid, now, streyn)
    })
        .await
        .map_err(|_| ApiError::new(500, "internal"))?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_794_398_400_000;

    fn song(artist: &str, title: &str, rank: f64) -> Song {
        Song::from(json!({ "source": "deezer", "ext_id": format!("{artist}-{title}"), "title": title, "artist": artist }), rank).unwrap()
    }
    fn art(name: &str) -> ArtistRef {
        ArtistRef { id: name.to_lowercase(), name: name.into(), v: json!({ "id": name, "name": name }) }
    }

    /// A small catalog: three corners (rock, pop, jazz), each artist has 6 songs.
    struct Fake;
    const CORNERS: [[&str; 4]; 3] = [["Rocker", "Stoner", "Indie", "Grunge"], ["Popstar", "Idol", "Diva", "Boyband"], ["Jazzman", "Sax", "Swing", "Bebop"]];
    fn corner(a: &str) -> Option<&'static [&'static str; 4]> {
        CORNERS.iter().find(|c| c.iter().any(|x| x.eq_ignore_ascii_case(a)))
    }
    fn songs_of(a: &str) -> Vec<Song> {
        (0..6).map(|i| song(a, &format!("{a} Song {i}"), 900_000.0 - i as f64 * 100_000.0)).collect()
    }
    impl Catalog for Fake {
        fn find_artist(&self, name: &str) -> Option<ArtistRef> {
            corner(name).map(|c| art(c.iter().find(|x| x.eq_ignore_ascii_case(name)).unwrap()))
        }
        fn related(&self, id: &str) -> Vec<ArtistRef> {
            corner(id).map(|c| c.iter().filter(|x| !x.eq_ignore_ascii_case(id)).map(|x| art(x)).collect()).unwrap_or_default()
        }
        fn top(&self, id: &str) -> Vec<Song> {
            corner(id).map(|c| songs_of(c.iter().find(|x| x.eq_ignore_ascii_case(id)).unwrap())).unwrap_or_default()
        }
        fn radio(&self, id: &str) -> Vec<Song> {
            let c = corner(id).unwrap();
            let mut v = Vec::new();
            for i in 0..5 {
                for a in c {
                    v.push(songs_of(a)[i].clone());
                }
            }
            v
        }
        fn genre_artists(&self, g: u32) -> Vec<ArtistRef> {
            if g == 129 { CORNERS[2].iter().map(|x| art(x)).collect() } else { vec![] }
        }
        fn playlists(&self, _q: &str) -> Vec<Value> {
            vec![]
        }
    }

    fn db() -> Connection {
        let db = crate::db::open(None).unwrap();
        db.execute_batch("INSERT INTO users (id, name, pass_hash, admin, created) VALUES (1,'a','x',1,0)").unwrap();
        db
    }
    fn play(db: &Connection, a: &str, ti: &str, kind: &str, played: f64, ts: i64) {
        record(db, 1, &json!({ "title": ti, "artist": a, "ext": { "source": "deezer", "id": "x" } }), kind, played, 200.0, ts).unwrap();
    }

    #[test]
    fn keys_ignore_versions_and_features() {
        assert_eq!(song_key("Daft Punk, Pharrell", "Get Lucky (Radio Edit)"), song_key("Daft Punk", "Get Lucky - Remastered"));
        assert_eq!(main_artist("Beyoncé feat. Jay-Z"), "beyonce");
    }

    #[test]
    fn radio_keeps_the_mood_and_spreads() {
        let d = db();
        let t = taste(&d, None, 1, NOW);
        let seeds = [Seed { artist: "Rocker".into(), title: "Rocker Song 0".into(), album: String::new() }];
        let out = radio(&Fake, &t, &seeds, &[], &HashSet::new(), 15, NOW, 1);
        assert_eq!(out.len(), 15);
        let arts: Vec<String> = out.iter().map(|v| main_artist(v["artist"].as_str().unwrap())).collect();
        assert!(arts.iter().all(|a| corner(a) == corner("rocker")), "{arts:?}");
        for w in arts.windows(2) {
            assert_ne!(w[0], w[1]);
        }
        let keys: HashSet<String> = out.iter().map(|v| song_key(v["artist"].as_str().unwrap(), v["title"].as_str().unwrap())).collect();
        assert_eq!(keys.len(), out.len(), "no duplicates");
        assert!(!keys.contains(&song_key("Rocker", "Rocker Song 0")), "seed not repeated");
    }

    #[test]
    fn skips_and_recent_plays_drop_out() {
        let d = db();
        for _ in 0..2 {
            play(&d, "Stoner", "Stoner Song 0", "skip", 5.0, NOW - DAY);
        }
        play(&d, "Indie", "Indie Song 0", "complete", 200.0, NOW - 3_600_000);
        let t = taste(&d, None, 1, NOW);
        let seeds = [Seed { artist: "Rocker".into(), title: "Rocker Song 1".into(), album: String::new() }];
        let out = radio(&Fake, &t, &seeds, &[], &HashSet::new(), 30, NOW, 2);
        let keys: Vec<String> = out.iter().map(|v| song_key(v["artist"].as_str().unwrap(), v["title"].as_str().unwrap())).collect();
        assert!(!keys.contains(&song_key("Stoner", "Stoner Song 0")));
        assert!(!keys.contains(&song_key("Indie", "Indie Song 0")));
    }

    #[test]
    fn liked_artists_come_first() {
        let d = db();
        for i in 0..3 {
            d.execute(
                "INSERT INTO ext_likes (user_id, key, data, created) VALUES (1, ?, ?, 0)",
                params![format!("k{i}"), json!({ "title": format!("Grunge Song {i}"), "artist": "Grunge" }).to_string()],
            )
            .unwrap();
        }
        let t = taste(&d, None, 1, NOW);
        let seeds = [Seed { artist: "Rocker".into(), title: "Rocker Song 0".into(), album: String::new() }];
        let out = radio(&Fake, &t, &seeds, &[], &HashSet::new(), 10, NOW, 3);
        let grunge = out.iter().take(5).filter(|v| v["artist"] == "Grunge").count();
        assert!(grunge >= 2, "{out:?}");
    }

    #[test]
    fn monthly_mixes_this_month_and_last() {
        let d = db();
        let (y, m) = local_month(NOW, 0);
        // the first day of this month, local midnight (UTC here)
        let start = NOW - (crate::wrapped::civil(NOW.div_euclid(DAY)).2 as i64 - 1) * DAY - NOW.rem_euclid(DAY);
        for i in 0..8 {
            play(&d, &format!("Band {i}"), &format!("Now Song {i}"), "complete", 200.0, start + DAY / 2 + i);
        }
        for i in 0..12 {
            play(&d, &format!("Old Band {}", i % 4), &format!("Old Song {i}"), "complete", 200.0, start - 3 * DAY + i);
        }
        let t = taste(&d, None, 1, NOW);
        let v = monthly_mixes(&t, &[], 1, NOW);
        let ids: Vec<&str> = v.iter().map(|x| x["id"].as_str().unwrap()).collect();
        let last = if m == 1 { format!("month-{}-12", y - 1) } else { format!("month-{y}-{:02}", m - 1) };
        assert_eq!(ids, vec![format!("month-{y}-{m:02}"), last], "{v:?}");
        assert!(v[0]["current"].as_bool().unwrap() && !v[1]["current"].as_bool().unwrap());
        assert_eq!(v[0]["days"].as_array().unwrap().len(), 1);
        // last month's songs never leak into this month's mix
        assert!(v[0]["tracks"].as_array().unwrap().iter().all(|x| x["title"].as_str().unwrap().starts_with("Now")));
        // too little listening: no mix
        let few = taste(&db(), None, 1, NOW);
        assert!(monthly_mixes(&few, &[], 1, NOW).is_empty());
    }

    #[test]
    fn for_you_mixes_discover_and_cold_start() {
        let d = db();
        for i in 0..4 {
            play(&d, "Popstar", &format!("Popstar Song {i}"), "complete", 200.0, NOW - 2 * DAY + i);
            play(&d, "Popstar", &format!("Popstar Song {i}"), "complete", 200.0, NOW - 3 * DAY + i);
        }
        d.execute("INSERT INTO follows (user_id, kind, ref, name, created) VALUES (1,'deezer','1','Jazzman',0)", []).unwrap();
        let t = taste(&d, None, 1, NOW);
        let v = for_you(&Fake, &t, &[], 1, NOW, true);
        let mixes = v["mixes"].as_array().unwrap();
        assert_eq!(mixes.len(), 2, "pop + jazz: {}", serde_json::to_string(&v["mixes"]).unwrap());
        for m in mixes {
            let tr = m["tracks"].as_array().unwrap();
            let c = corner(tr[0]["artist"].as_str().unwrap());
            assert!(tr.iter().all(|x| corner(x["artist"].as_str().unwrap()) == c));
        }
        // discover only has artists not heard or followed yet
        let disc = v["discover"].as_array().unwrap();
        assert!(!disc.is_empty());
        assert!(disc.iter().all(|x| !["Popstar", "Jazzman"].contains(&x["artist"].as_str().unwrap())));
        let rep = v["onRepeat"].as_array().unwrap();
        assert_eq!(rep.len(), 4);
        // same day = same mixes
        let again = for_you(&Fake, &t, &[], 1, NOW + 1000, true);
        assert_eq!(again["mixes"], v["mixes"]);
        // Streyn Mixes: a jazz mix (Jazzman is followed), one mix per favourite artist
        let g = v["genreMixes"].as_array().unwrap();
        assert_eq!(g.len(), 1, "{g:?}");
        assert_eq!(g[0]["id"], "genre-jazz");
        assert!(g[0]["tracks"].as_array().unwrap().iter().all(|x| corner(x["artist"].as_str().unwrap()) == corner("jazzman")));
        assert_eq!(g[0]["artists"][0], "Jazzman");
        let a = v["artistMixes"].as_array().unwrap();
        assert!(a.iter().any(|m| m["artist"] == "Popstar" && m["id"] == "artist-popstar"), "{a:?}");
        // switched off in the settings: no mixes at all
        let off = for_you(&Fake, &t, &[], 1, NOW, false);
        assert!(off["mixes"].as_array().unwrap().is_empty() && off["genreMixes"].as_array().unwrap().is_empty() && off["artistMixes"].as_array().unwrap().is_empty());
        assert!(!off["discover"].as_array().unwrap().is_empty());
        assert_eq!(genre_of_tag("Alternative Rock"), Some(85));
        assert_eq!(genre_of_tag("Hip-Hop/Rap"), Some(116));
        assert_eq!(genre_of_tag("Heavy Metal"), Some(464));

        // nobody heard anything yet: the genres from the setup assistant
        let d2 = db();
        d2.execute("INSERT INTO user_settings (user_id, data) VALUES (1, '{\"genres\":[\"jazz\"]}')", []).unwrap();
        let t2 = taste(&d2, None, 1, NOW);
        let v2 = for_you(&Fake, &t2, &[], 1, NOW, true);
        assert_eq!(v2["cold"], true);
        assert!(!v2["mixes"].as_array().unwrap().is_empty());
        assert_eq!(corner(v2["mixes"][0]["tracks"][0]["artist"].as_str().unwrap()), corner("jazzman"));
    }

    /// The rock corner's radio, with drinking songs mixed in like the real catalog does.
    struct Partying;
    impl Catalog for Partying {
        fn find_artist(&self, name: &str) -> Option<ArtistRef> {
            Fake.find_artist(name)
        }
        fn related(&self, id: &str) -> Vec<ArtistRef> {
            Fake.related(id)
        }
        fn top(&self, id: &str) -> Vec<Song> {
            Fake.top(id)
        }
        fn radio(&self, id: &str) -> Vec<Song> {
            let mut v = vec![song("Ikke Hüftgold", "Dicke Titten, Kartoffelsalat", 900_000.0), song("DJ Party", "Layla (Ballermann Mix)", 900_000.0)];
            v.extend(Fake.radio(id));
            v
        }
        fn genre_artists(&self, g: u32) -> Vec<ArtistRef> {
            Fake.genre_artists(g)
        }
        fn playlists(&self, _q: &str) -> Vec<Value> {
            vec![json!({ "id": "1", "title": "Ballermann Hits 2025" }), json!({ "id": "2", "title": "Rock Classics" })]
        }
    }

    #[test]
    fn party_songs_only_for_party_people() {
        assert!(is_party("Mickie Krause", "Schatzi schenk mir ein Foto", ""));
        assert!(is_party("Someone", "Song", "Après Ski Hits 2025"));
        assert!(is_party("x", "Malle ist nur einmal im Jahr", ""));
        assert!(!is_party("Linkin Park", "Numb", "Meteora"));
        assert!(!is_party("x", "Mallets", "Malleable"));
        let d = db();
        play(&d, "Rocker", "Rocker Song 2", "complete", 200.0, NOW - DAY);
        let t = taste(&d, None, 1, NOW);
        assert!(!t.party_ok);
        let seeds = [Seed { artist: "Rocker".into(), title: "Rocker Song 0".into(), album: String::new() }];
        let out = radio(&Partying, &t, &seeds, &[], &HashSet::new(), 20, NOW, 4);
        assert!(out.iter().all(|v| !is_party(v["artist"].as_str().unwrap(), v["title"].as_str().unwrap(), "")), "{out:?}");
        let v = for_you(&Partying, &t, &[], 1, NOW, true);
        let pl: Vec<&str> = v["playlists"].as_array().unwrap().iter().map(|p| p["title"].as_str().unwrap()).collect();
        assert_eq!(pl, ["Rock Classics"]);
        for key in ["discover", "rows"] {
            assert!(!v[key].to_string().contains("Ikke"), "{key}: {}", v[key]);
        }
        // a party playlist is playing: then they fit
        // (recognised by the album alone)
        let ctx: Vec<Seed> = (0..6).map(|i| Seed { artist: format!("Hut Band {i}"), title: format!("Party {i}"), album: "Après Ski Hits 2025".into() }).collect();
        let out = radio(&Partying, &t, &seeds, &ctx, &HashSet::new(), 20, NOW, 4);
        assert!(out.iter().any(|v| v["artist"] == "Ikke Hüftgold"), "{out:?}");
        // someone who plays them: they fit too
        for i in 0..3 {
            play(&d, "Mia Julia", &format!("Malle Song {i}"), "complete", 200.0, NOW - 2 * DAY);
        }
        assert!(taste(&d, None, 1, NOW).party_ok);
    }

    #[test]
    fn party_files_stay_off_the_start_page() {
        let d = db();
        let ins = |id: i64, a: &str, ti: &str, al: &str| {
            d.execute("INSERT INTO tracks (id, path, title, artist, album, duration, added) VALUES (?,?,?,?,?,200.0,0)", params![id, format!("/m/{id}.mp3"), ti, a, al]).unwrap();
        };
        ins(1, "Ingo ohne Flamingo", "Saufen morgens, mittags, abends", "Saufen morgens, mittags, abends");
        ins(2, "Hut Band", "Ski-Twist", "Ski-Twist");
        ins(3, "Hut Band", "Hurra die Gams", "Hurra die Gams");
        ins(4, "Hut Band", "Noch eins", "Noch eins");
        ins(5, "Rocker", "Rocker Song", "Best Of");
        ins(6, "Loona", "Vamos a la Playa", "Stars");
        ins(7, "Queen", "Bohemian Rhapsody", "A Night at the Opera");
        ins(8, "Queen", "Don't Stop Me Now", "Jazz");
        ins(9, "Queen", "Under Pressure", "Hot Space");
        d.execute_batch("INSERT INTO playlists (id, user_id, name, created, updated) VALUES (1,1,'Party',0,0),(2,1,'Rock',0,0);
             INSERT INTO playlist_tracks (playlist_id, pos, track_id) VALUES (1,0,2),(1,1,3),(1,2,6),(1,3,8),(2,0,5);").unwrap();
        let rec = crate::recommend::Recommender::new(Some(1), None);
        let skip = party_library(&d, &rec, 1, NOW).expect("no party taste");
        // by name, by party playlist, by artist (two party songs make the third one party too)
        for id in [1, 2, 3, 4, 6] {
            assert!(skip.contains(&id), "{id}");
        }
        assert!(!skip.contains(&5));
        // a playlist with an ordinary name that is mostly party songs counts as a party playlist
        ins(10, "Mickie Krause", "Schatzi", "Hits");
        ins(11, "Mia Julia", "Mallorca da bin ich daheim", "Hits");
        ins(12, "Peter Wackel", "Scheiß drauf", "Hits");
        ins(13, "Neue Band", "Sommerlied", "Neu");
        d.execute_batch("INSERT INTO playlists (id, user_id, name, created, updated) VALUES (3,1,'Sommer 2026',0,0);
             INSERT INTO playlist_tracks (playlist_id, pos, track_id) VALUES (3,0,10),(3,1,11),(3,2,12),(3,3,13);").unwrap();
        let skip = party_library_now(&d, &rec, 1, NOW).expect("no party taste");
        assert!(skip.contains(&13) && !skip.contains(&5));
        // a big import with a few party songs is no party playlist, even if only those few are on the server
        d.execute("INSERT INTO imports (id, user_id, source, name, created, updated) VALUES (9,1,'spotify','Alles',0,0)", []).unwrap();
        for i in 0..40 {
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist) VALUES (9, ?, 'spotify', ?, 'Indie')", params![i, format!("Indie {i}")]).unwrap();
        }
        ins(14, "Neue Band 2", "Lied", "Neu");
        d.execute("INSERT INTO import_items (import_id, pos, source, title, artist, track_id) VALUES (9, 40, 'spotify', 'Lied', 'Neue Band 2', 14)", []).unwrap();
        for (i, id) in [(41, 10), (42, 11), (43, 12)] {
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist, track_id) VALUES (9, ?, 'spotify', 'x', 'Mickie Krause', ?)", params![i, id]).unwrap();
        }
        let skip = party_library_now(&d, &rec, 1, NOW).expect("no party taste");
        assert!(!skip.contains(&14));
        // one song of a normal artist in the party playlist does not hide the artist
        assert!(!skip.contains(&7) && skip.contains(&8));
        // someone who plays them: nothing is left out
        for i in 0..3 {
            play(&d, "Mia Julia", &format!("Malle Song {i}"), "complete", 200.0, NOW - 2 * DAY);
        }
        assert!(party_library_now(&d, &rec, 1, NOW).is_none());
    }

    #[test]
    fn a_few_party_plays_do_not_take_over_the_start_page() {
        let d = db();
        // mostly rock, plus one party night with a party artist played a lot
        for i in 0..30 {
            play(&d, "Rocker", &format!("Rocker Song {}", i % 10), "complete", 200.0, NOW - DAY - i * 3600_000);
        }
        for i in 0..4 {
            play(&d, "Mia Julia", &format!("Malle Song {i}"), "complete", 200.0, NOW - 3 * DAY);
        }
        let t = taste(&d, None, 1, NOW);
        assert!(!t.party_ok);
        assert!(t.top_artists(6).iter().any(|a| a == "Mia Julia"));
        // the party artist (also when the app asks for it) neither seeds a mix nor gets a row
        let v = for_you(&Partying, &t, &["Ikke Hüftgold".into()], 1, NOW, true);
        let all = v.to_string();
        assert!(!all.contains("Mia Julia") && !all.contains("Ikke"), "{all}");
        // an artist recognised from their songs alone
        assert!(party_artist(&t, "Mia Julia"));
        assert!(!party_artist(&t, "Rocker"));
    }

    #[test]
    fn autoplay_keeps_the_playlist_style() {
        let d = db();
        let t = taste(&d, None, 1, NOW);
        // a rock playlist whose last song happens to be pop
        let mut ctx: Vec<Seed> = Vec::new();
        for a in ["Rocker", "Stoner", "Indie", "Grunge"] {
            for i in 0..2 {
                ctx.push(Seed { artist: a.into(), title: format!("{a} Song {i}"), album: String::new() });
            }
        }
        ctx.push(Seed { artist: "Popstar".into(), title: "Popstar Song 0".into(), album: String::new() });
        let seeds = [Seed { artist: "Popstar".into(), title: "Popstar Song 0".into(), album: String::new() }];
        let ex: HashSet<String> = ctx.iter().map(|s| song_key(&s.artist, &s.title)).collect();
        let out = radio(&Fake, &t, &seeds, &ctx, &ex, 12, NOW, 5);
        let rock = out.iter().filter(|v| corner(v["artist"].as_str().unwrap()) == corner("rocker")).count();
        assert!(rock * 3 >= out.len() * 2, "mostly rock: {out:?}");
        // without the playlist only the last song counts (old behaviour)
        let out = radio(&Fake, &t, &seeds, &[], &HashSet::new(), 12, NOW, 5);
        assert!(out.iter().all(|v| corner(v["artist"].as_str().unwrap()) == corner("popstar")));
    }

    #[test]
    fn imported_playlists_count_by_listening() {
        let d = db();
        d.execute_batch(
            "INSERT INTO imports (id, user_id, source, name, created, updated) VALUES (1,1,'spotify','a',0,0),(2,1,'spotify','b',0,0);",
        )
        .unwrap();
        for i in 0..10 {
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist) VALUES (1, ?, 'spotify', ?, 'Jazzman')", params![i, format!("Jazzman Song {i}")]).unwrap();
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist) VALUES (2, ?, 'spotify', ?, 'Sax')", params![i, format!("Sax Song {i}")]).unwrap();
        }
        // playlist 2 is played a lot
        for i in 0..10 {
            play(&d, "Sax", &format!("Sax Song {i}"), "complete", 200.0, NOW - DAY);
        }
        let t = taste(&d, None, 1, NOW);
        let jazz = t.artists.get("jazzman").copied().unwrap_or(0.0);
        assert!(jazz > 0.4, "imported but unplayed still counts a little: {jazz}");
        // Sax: 10 plays + a big push from the played playlist
        assert!(t.artists["sax"] > 10.0 + 3.0, "{:?}", t.artists);
        assert!(t.top_artists(2).contains(&"Jazzman".to_string()));
        // a song left out of the taste profile does not count through the import either
        assert!(names_close("Apache207", "Apache 207") && names_close("The Weeknd", "Weeknd") && !names_close("Mia Julia", "Mia"));
    }

    #[test]
    fn excluded_playlists_leave_the_taste() {
        let d = db();
        d.execute_batch(
            "INSERT INTO users (id, name, pass_hash, admin, created) VALUES (2,'b','x',0,0);
             INSERT INTO imports (id, user_id, source, name, created, updated) VALUES (1,1,'spotify','favs',0,0),(2,1,'spotify','rock',0,0),(3,2,'spotify','other',0,0);",
        )
        .unwrap();
        for i in 0..5 {
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist) VALUES (1, ?, 'spotify', ?, 'Partyband')", params![i, format!("Party {i}")]).unwrap();
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist) VALUES (2, ?, 'spotify', ?, 'Rocker')", params![i, format!("Rock {i}")]).unwrap();
            d.execute("INSERT INTO import_items (import_id, pos, source, title, artist) VALUES (3, ?, 'spotify', ?, 'Rocker')", params![i, format!("Rock {i}")]).unwrap();
            play(&d, "Partyband", &format!("Party {i}"), "complete", 200.0, NOW - DAY);
            play(&d, "Rocker", &format!("Rock {i}"), "complete", 200.0, NOW - DAY);
        }
        let before = taste(&d, None, 1, NOW);
        assert!(before.artists.get("partyband").copied().unwrap_or(0.0) > 5.0);
        // the party playlist is left out: neither its plays nor the import count any more;
        // someone else's import (3) can't be used to hide songs
        d.execute("INSERT INTO user_settings (user_id, data) VALUES (1, ?)", [r#"{"tastePlaylists":[{"ref":"import:1","name":"party"},"import:3","bogus","playlist:x"]}"#]).unwrap();
        let t = taste(&d, None, 1, NOW);
        assert_eq!(t.artists.get("partyband").copied().unwrap_or(0.0), 0.0, "{:?}", t.artists);
        assert!(t.artists["rocker"] > 5.0);
        assert!(!excluded_keys(&d, 1).contains(&song_key("Rocker", "Rock 1")));
    }

    #[test]
    fn left_out_songs_do_not_steer_autoplay() {
        let sd = |a: &str, t: &str| Seed { artist: a.into(), title: t.into(), album: String::new() };
        let out: HashSet<String> = [song_key("Kids", "Song 1"), song_key("Kids", "Song 2")].into_iter().collect();
        // mixed: the left-out songs drop out of seeds and list
        let (s, c) = steer_without(vec![sd("Kids", "Song 1"), sd("Rocker", "Rock")], vec![sd("Kids", "Song 2"), sd("Rocker", "Rock")], &out);
        assert_eq!(s.iter().map(|x| x.artist.as_str()).collect::<Vec<_>>(), ["Rocker"]);
        assert_eq!(c.len(), 1);
        // only left-out songs played lately: the rest of the list leads
        let (s, _) = steer_without(vec![sd("Kids", "Song 1")], vec![sd("Kids", "Song 2"), sd("Jazzer", "Blue")], &out);
        assert_eq!(s[0].artist, "Jazzer");
        // nothing else at all: autoplay still goes on with what was played
        let (s, c) = steer_without(vec![sd("Kids", "Song 1")], vec![sd("Kids", "Song 2")], &out);
        assert_eq!((s.len(), c.len()), (1, 1));
    }
}
