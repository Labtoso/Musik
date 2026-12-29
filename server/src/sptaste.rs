//! Spotify's own picture of a listener, brought over into the taste profile.
//!
//! Spotify does not hand out its recommendation model, but it does hand out what that model
//! learned: the top artists and songs of the last four weeks, six months and all time, the listener
//! segment per artist ("Super Listeners", "Light listeners" …) in the data download, and saved
//! albums. The app collects that (Web API or data download) and sends it as the `spotify` part of an
//! algorithm file; it is kept here per account and weighs into the taste next to the own plays.
//!
//! The play history, liked songs, followed artists and playlists go through the normal parts of the
//! file, so they behave exactly like plays and likes made in Streyn.

use crate::taste::{genre_of_tag, main_artist, song_key, Taste};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sp_taste (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated INTEGER NOT NULL
);";

const DAY: f64 = 86_400_000.0;
/// The picture fades slowly: after this long without a new import it counts half.
const HALF_LIFE: f64 = 120.0 * DAY;
const MAX_ARTISTS: usize = 3000;
const MAX_TRACKS: usize = 1500;
/// The ranges Spotify ranks in, with how much the first place of each weighs.
const RANGES: [(&str, f64, f64); 3] = [("short", 5.0, 3.0), ("medium", 4.0, 2.5), ("long", 3.0, 2.0)];

fn s(v: &Value, k: &str, max: usize) -> String {
    v[k].as_str().unwrap_or("").trim().chars().take(max).collect()
}

/// Ranks in the three ranges, 0 = first place; anything else is dropped.
fn clean_top(v: &Value) -> Option<Value> {
    let mut m = Map::new();
    for (r, _, _) in RANGES {
        if let Some(n) = v[r].as_u64().filter(|n| *n < 1000) {
            m.insert(r.into(), json!(n));
        }
    }
    (!m.is_empty()).then_some(Value::Object(m))
}

fn clean_artist(a: &Value) -> Option<(String, Value)> {
    let name = s(a, "name", 300);
    if name.is_empty() {
        return None;
    }
    let id = s(a, "id", 64);
    let id = if id.chars().all(|c| c.is_ascii_alphanumeric()) { id } else { String::new() };
    let mut out = Map::new();
    out.insert("name".into(), json!(name));
    if !id.is_empty() {
        out.insert("id".into(), json!(id));
    }
    let cover = s(a, "cover", 1000);
    if cover.starts_with("https://") {
        out.insert("cover".into(), json!(cover));
    }
    let genres: Vec<String> = a["genres"].as_array().map(|g| g.iter().filter_map(|x| x.as_str()).map(|x| x.chars().take(60).collect()).take(10).collect()).unwrap_or_default();
    if !genres.is_empty() {
        out.insert("genres".into(), json!(genres));
    }
    if let Some(t) = clean_top(&a["top"]) {
        out.insert("top".into(), t);
    }
    let seg = s(a, "segment", 60);
    if !seg.is_empty() {
        out.insert("segment".into(), json!(seg));
    }
    if let Some(n) = a["albums"].as_u64().filter(|n| *n > 0) {
        out.insert("albums".into(), json!(n.min(500)));
    }
    Some((main_artist(&name), Value::Object(out)))
}

/// Only the fields a catalog song has, capped, with web addresses that are really https.
fn clean_song(v: &Value) -> Option<Value> {
    let (artist, title) = (s(v, "artist", 300), s(v, "title", 300));
    if artist.is_empty() || title.is_empty() {
        return None;
    }
    let web = |x: String| if x.starts_with("https://") { x } else { String::new() };
    let id = s(&v["ext"], "id", 64);
    let id = if !id.is_empty() { id } else { s(v, "ext_id", 64) };
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    let url = web(s(v, "url", 300));
    let source = s(v, "source", 20);
    let source = if source.is_empty() { "spotify".to_string() } else { source };
    if !source.chars().all(|c| c.is_ascii_lowercase()) {
        return None;
    }
    let player = match source.as_str() {
        "spotify" | "deezer" => "ytfind",
        "ytmusic" | "youtube" => "youtube",
        "soundcloud" => "soundcloud",
        _ => return None,
    };
    Some(json!({
        "id": format!("{source}:{id}"), "title": title, "artist": artist, "album": s(v, "album", 300),
        "duration": v["duration"].as_f64().filter(|d| d.is_finite()).unwrap_or(0.0).clamp(0.0, 86_400.0).round(),
        "cover": web(s(v, "cover", 1000)), "source": source, "ext_id": id, "url": url,
        "ext": { "source": source, "player": player, "id": id, "url": url },
    }))
}

fn clean_track(t: &Value) -> Option<(String, Value)> {
    let song = clean_song(&t["song"])?;
    let top = clean_top(&t["top"])?;
    Some((song_key(song["artist"].as_str().unwrap_or(""), song["title"].as_str().unwrap_or("")), json!({ "song": song, "top": top })))
}

/// The stored picture: (artists by main artist, tracks by song key).
fn load(db: &Connection, uid: i64) -> rusqlite::Result<(Value, i64)> {
    let row: Option<(String, i64)> = db.query_row("SELECT data, updated FROM sp_taste WHERE user_id = ?", [uid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    Ok(match row {
        Some((d, u)) => (serde_json::from_str(&d).unwrap_or(json!({})), u),
        None => (json!({}), 0),
    })
}

/// The part as it goes into an algorithm file.
pub fn export(db: &Connection, uid: i64) -> rusqlite::Result<Option<Value>> {
    let (v, updated) = load(db, uid)?;
    if updated == 0 {
        return Ok(None);
    }
    Ok(Some(json!({
        "about": "What Spotify learned about this listener: top artists and songs per range (0 = first place), listener segment per artist, saved albums.",
        "updated": updated,
        "artists": v["artists"].as_array().cloned().unwrap_or_default(),
        "tracks": v["tracks"].as_array().cloned().unwrap_or_default(),
    })))
}

/// Lays an incoming picture over the stored one. A field the file brings for any artist (top ranks,
/// segments, saved albums) replaces that field everywhere, so an artist who dropped out of the top
/// lists does not keep an old rank; fields the file does not bring stay as they were.
/// Answers how many artists and songs are new or changed.
pub fn import(db: &Connection, uid: i64, part: &Value, now: i64) -> rusqlite::Result<usize> {
    let inc_a: Vec<(String, Value)> = part["artists"].as_array().map(|l| l.iter().take(MAX_ARTISTS * 2).filter_map(clean_artist).collect()).unwrap_or_default();
    let inc_t: Vec<(String, Value)> = part["tracks"].as_array().map(|l| l.iter().take(MAX_TRACKS * 2).filter_map(clean_track).collect()).unwrap_or_default();
    let (old, old_updated) = load(db, uid)?;
    // what was there, to count what is new or changed
    let before: std::collections::HashSet<String> = old["artists"].as_array().into_iter().flatten().chain(old["tracks"].as_array().into_iter().flatten()).map(|v| v.to_string()).collect();
    let brings = |f: &str| inc_a.iter().any(|(_, a)| a.get(f).is_some());
    let (top, seg, alb) = (brings("top"), brings("segment"), brings("albums"));

    let mut order: Vec<String> = Vec::new();
    let mut artists: HashMap<String, Value> = HashMap::new();
    for a in old["artists"].as_array().into_iter().flatten() {
        let Some((k, mut a)) = clean_artist(a) else { continue };
        let o = a.as_object_mut().unwrap();
        for (f, on) in [("top", top), ("segment", seg), ("albums", alb)] {
            if on {
                o.remove(f);
            }
        }
        if !artists.contains_key(&k) {
            order.push(k.clone());
        }
        artists.insert(k, a);
    }
    for (k, a) in inc_a {
        match artists.get_mut(&k) {
            Some(Value::Object(have)) => {
                for (f, v) in a.as_object().cloned().unwrap_or_default() {
                    have.insert(f, v);
                }
            }
            _ => {
                order.push(k.clone());
                artists.insert(k, a);
            }
        }
    }
    // artists that carry nothing any more fall out
    let list: Vec<Value> = order
        .into_iter()
        .filter_map(|k| artists.remove(&k))
        .filter(|a| a.get("top").is_some() || a.get("segment").is_some() || a.get("albums").is_some())
        .take(MAX_ARTISTS)
        .collect();

    // songs only come with top ranks: new ranks replace the old list
    let tracks: Vec<Value> = if inc_t.is_empty() {
        old["tracks"].as_array().cloned().unwrap_or_default()
    } else {
        let mut seen = std::collections::HashSet::new();
        inc_t.into_iter().filter(|(k, _)| seen.insert(k.clone())).map(|(_, v)| v).take(MAX_TRACKS).collect()
    };
    let after: std::collections::HashSet<String> = list.iter().chain(tracks.iter()).map(|v| v.to_string()).collect();
    // new or changed entries, and the ones that dropped out
    let keys = |a: &[Value], t: &[Value]| -> std::collections::HashSet<String> {
        a.iter().map(|v| format!("a:{}", main_artist(v["name"].as_str().unwrap_or("")))).chain(t.iter().map(|v| format!("t:{}", song_key(v["song"]["artist"].as_str().unwrap_or(""), v["song"]["title"].as_str().unwrap_or(""))))).collect()
    };
    let old_keys = keys(old["artists"].as_array().map(Vec::as_slice).unwrap_or(&[]), old["tracks"].as_array().map(Vec::as_slice).unwrap_or(&[]));
    let new_keys = keys(&list, &tracks);
    let changed = after.difference(&before).count() + old_keys.difference(&new_keys).count();
    // straight from Spotify: confirmed now, changed or not. From an exported file: never older than
    // what was here, never in the future
    let updated = match part["updated"].as_i64().filter(|u| *u > 0) {
        None => now,
        Some(u) => u.min(now).max(old_updated),
    };
    let data = json!({ "artists": list, "tracks": tracks }).to_string();
    db.execute(
        "INSERT INTO sp_taste (user_id, data, updated) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated = excluded.updated",
        params![uid, data, updated],
    )?;
    Ok(changed)
}

/// How much a set of ranks weighs: the first place full, the 100th place still 40 %.
fn rank_weight(top: &Value, idx: usize) -> f64 {
    RANGES
        .iter()
        .filter_map(|r| {
            let base = if idx == 0 { r.1 } else { r.2 };
            top[r.0].as_u64().map(|n| base * (1.0 - (n.min(100) as f64) / 100.0 * 0.6))
        })
        .sum()
}

fn segment_weight(seg: &str) -> f64 {
    let s = seg.to_lowercase();
    if s.contains("super") {
        5.0
    } else if s.contains("moderate") {
        3.0
    } else if s.contains("discover") {
        2.0
    } else if s.contains("light") {
        1.2
    } else if s.contains("previous") || s.contains("lapsed") {
        // once heard a lot, not any more: no pull either way
        0.0
    } else {
        1.0
    }
}

/// Adds the stored picture to a taste being built. Songs and artists left out of the taste profile
/// stay out.
pub fn apply(db: &Connection, uid: i64, now: i64, left_out: &std::collections::HashSet<String>, t: &mut Taste) {
    let Ok((v, updated)) = load(db, uid) else { return };
    if updated == 0 {
        return;
    }
    let fade = 0.5f64.powf((now - updated).max(0) as f64 / HALF_LIFE);
    let mut genres: HashMap<u32, f64> = HashMap::new();
    for a in v["artists"].as_array().into_iter().flatten() {
        let name = a["name"].as_str().unwrap_or("");
        let mut w = rank_weight(&a["top"], 0);
        if let Some(seg) = a["segment"].as_str() {
            w += segment_weight(seg);
        }
        w += (a["albums"].as_u64().unwrap_or(0).min(5) as f64) * 0.8;
        let w = w.min(12.0) * fade;
        if w <= 0.0 {
            continue;
        }
        if a.get("top").is_some() || a.get("albums").is_some() {
            t.add_artist(name, w);
        } else {
            // a listener level alone does not make the artist "heard" here: discovery may still offer it
            t.add_liking(name, w);
        }
        for g in a["genres"].as_array().into_iter().flatten().filter_map(|g| g.as_str()) {
            if let Some(id) = genre_of_tag(g) {
                *genres.entry(id).or_insert(0.0) += w;
            }
        }
    }
    // the genres weigh as much as the own files' genre tags at most (and some when there are none)
    let have: f64 = t.lib_genres.values().sum();
    let total: f64 = genres.values().sum();
    if total > 0.0 {
        // fade is already inside the weights: scaled against the unfaded sum it still fades
        let scale = have.max(20.0).min(total / fade.max(1e-9)) / (total / fade.max(1e-9));
        for (id, w) in genres {
            *t.lib_genres.entry(id).or_insert(0.0) += w * scale;
        }
    }
    for tr in v["tracks"].as_array().into_iter().flatten() {
        let song = &tr["song"];
        let (artist, title) = (song["artist"].as_str().unwrap_or(""), song["title"].as_str().unwrap_or(""));
        if artist.is_empty() || title.is_empty() {
            continue;
        }
        let key = song_key(artist, title);
        if left_out.contains(&key) {
            continue;
        }
        let w = rank_weight(&tr["top"], 1) * fade;
        *t.songs.entry(key.clone()).or_insert(0.0) += w;
        t.add_artist(artist, w * 0.3);
        t.known.entry(key).or_insert_with(|| song.clone());
    }
}

/// Forgets the picture (algorithm reset, history deleted).
pub fn forget(db: &Connection, uid: i64) -> rusqlite::Result<usize> {
    db.execute("DELETE FROM sp_taste WHERE user_id = ?", [uid])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let db = crate::db::open(None).unwrap();
        db.execute("INSERT INTO users (id, name, pass_hash, created) VALUES (1,'a','x',0)", []).unwrap();
        db
    }

    #[test]
    fn merges_and_replaces_fields() {
        let db = db();
        let first = json!({ "artists": [
            { "name": "Band", "id": "abc123", "top": { "short": 0, "long": 4 }, "genres": ["indie rock"] },
            { "name": "Old Top", "top": { "medium": 9 } },
            { "name": "", "top": { "short": 1 } },
        ], "tracks": [{ "song": { "title": "Song", "artist": "Band", "ext_id": "abc123", "source": "spotify" }, "top": { "short": 0 } }] });
        assert_eq!(import(&db, 1, &first, 1000).unwrap(), 3);
        // the data download brings segments only: the top ranks stay
        let second = json!({ "artists": [{ "name": "Band", "segment": "Super Listeners" }, { "name": "Quiet", "segment": "Light listeners" }] });
        assert_eq!(import(&db, 1, &second, 2000).unwrap(), 2);
        assert_eq!(import(&db, 1, &second, 2500).unwrap(), 0, "the same again changes nothing");
        // a new top list: "Old Top" loses its rank and, carrying nothing else, falls out
        let third = json!({ "artists": [{ "name": "Band", "top": { "short": 2 } }] });
        assert_eq!(import(&db, 1, &third, 3000).unwrap(), 2, "Band changed, Old Top dropped out");
        let out = export(&db, 1).unwrap().unwrap();
        let band = &out["artists"][0];
        assert_eq!(band["top"], json!({ "short": 2 }));
        assert_eq!(band["segment"], "Super Listeners");
        assert_eq!(band["genres"][0], "indie rock");
        assert_eq!(out["artists"][1]["name"], "Quiet");

        let mut t = Taste::default();
        apply(&db, 1, 3000, &Default::default(), &mut t);
        assert!(t.artist_score("band") > t.artist_score("quiet"));
        assert!(t.known.contains_key(&song_key("Band", "Song")));
        assert!(!t.lib_genres.is_empty());
        forget(&db, 1).unwrap();
        assert!(export(&db, 1).unwrap().is_none());
    }

    #[test]
    fn left_out_songs_stay_out() {
        let db = db();
        import(&db, 1, &json!({ "tracks": [{ "song": { "title": "Song", "artist": "Band", "ext_id": "abc123", "source": "spotify" }, "top": { "short": 0 } }] }), 1000).unwrap();
        let mut t = Taste::default();
        let out: std::collections::HashSet<String> = [song_key("Band", "Song")].into_iter().collect();
        apply(&db, 1, 1000, &out, &mut t);
        assert!(t.songs.is_empty());
    }
}
