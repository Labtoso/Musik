//! Streyn Wrapped: the yearly look back at what someone played, told as a story in the app.
//! Counted from the same history as "Your Top Songs": own files and catalog songs together, the
//! same song from both sides once, songs taken out of the taste profile left out.
//!
//! `GET /api/wrapped?year=<y>&tz=<minutes east of UTC>` → minutes, top songs / artists / genres,
//! busiest day, months, hours of the day, listening age and the listening club.
//! `GET /api/wrapped/years?tz=` → the years that have enough plays for a Wrapped.

use crate::api::{Auth, St, R, TRACK_COLS};
use crate::taste::{excluded_keys, genre_of_tag, genre_name_key, song_key};
use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// A year needs this many counted plays before it gets a Wrapped.
pub const MIN_PLAYS: u32 = 5;
const TOP: usize = 5;
const DAY: i64 = 86_400_000;

/// (year, month 1-12, day) of a day number since 1970 (Howard Hinnant's civil_from_days).
pub fn civil(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    ((yoe + era * 400 + i64::from(m <= 2)) as i32, m, d)
}

/// Day number since 1970 of the 1st of January of a year.
pub fn days_of_year_start(y: i32) -> i64 {
    let y = i64::from(y) - 1; // March-based year of 1 Jan
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = 306; // 1 Jan is day 306 of the March-based year
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// One play, from either table, already shifted to local time.
pub struct Play {
    pub local_ms: i64,
    pub ts: i64,
    pub secs: f64,
    pub counts: bool,
    pub key: String,
    pub artist: String,
    pub genre: Option<u32>,
    pub release: Option<i64>,
    pub album: String,
    pub skip: bool,
    pub item: Item,
}
#[derive(Clone)]
pub enum Item {
    Track(i64),
    Ext(Value),
}

#[derive(Default)]
struct Tally {
    plays: u32,
    secs: f64,
    first: i64,
    last: i64,
}
impl Tally {
    fn add(&mut self, p: &Play) {
        if p.counts {
            self.plays += 1;
        }
        self.secs += p.secs;
        self.first = if self.first == 0 { p.ts } else { self.first.min(p.ts) };
        self.last = self.last.max(p.ts);
    }
}

/// Every play of a user between two moments (ms, UTC), both tables.
fn load_plays(db: &Connection, user_id: i64, tz: i64, from: i64, to: i64) -> rusqlite::Result<Vec<Play>> {
    let shift = tz * 60_000;
    let left_out = excluded_keys(db, user_id);
    let mut out = Vec::new();
    // which genre the own files of an artist have: catalog songs by that artist get it too
    let mut artist_genre: HashMap<String, HashMap<u32, u32>> = HashMap::new();
    {
        let mut s = db.prepare("SELECT lower(artist), genre FROM tracks WHERE genre != ''")?;
        let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for (a, g) in rows.filter_map(Result::ok) {
            if let Some(id) = genre_of_tag(&g) {
                *artist_genre.entry(a).or_default().entry(id).or_insert(0) += 1;
            }
        }
    }
    let genre_of_artist = |a: &str| -> Option<u32> {
        artist_genre.get(&a.to_lowercase()).and_then(|m| m.iter().max_by_key(|(id, n)| (**n, std::cmp::Reverse(**id))).map(|(id, _)| *id))
    };
    {
        let mut s = db.prepare(
            "SELECT p.ts, p.played, p.duration, p.kind, t.id, t.title, t.artist, t.genre, t.year, t.album FROM all_plays p JOIN tracks t ON t.id = p.track_id WHERE p.user_id = ? AND p.ts >= ? AND p.ts < ?",
        )?;
        let rows = s.query_map(params![user_id, from, to], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<i64>>(8)?,
                r.get::<_, String>(9)?,
            ))
        })?;
        for (ts, played, dur, kind, id, title, artist, genre, year, album) in rows.filter_map(Result::ok) {
            let key = song_key(&artist, &title);
            if left_out.contains(&key) {
                continue;
            }
            let secs = if dur > 0.0 { played.min(dur) } else { played }.max(0.0);
            let genre = genre_of_tag(&genre).or_else(|| genre_of_artist(&artist));
            out.push(Play {
                local_ms: ts + shift,
                ts,
                secs,
                counts: kind == "complete" || played >= 30.0,
                key,
                artist,
                genre,
                release: year.filter(|y| (1900..=2100).contains(y)),
                album,
                skip: kind == "skip",
                item: Item::Track(id),
            });
        }
    }
    {
        let mut s = db.prepare(
            "SELECT key, artist, ts, played, duration, kind, data FROM all_ext_plays WHERE user_id = ? AND ts >= ? AND ts < ?",
        )?;
        let rows = s.query_map(params![user_id, from, to], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, f64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
            ))
        })?;
        for (key, artist, ts, played, dur, kind, data) in rows.filter_map(Result::ok) {
            if left_out.contains(&key) {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&data) else { continue };
            let secs = if dur > 0.0 { played.min(dur) } else { played }.max(0.0);
            out.push(Play {
                local_ms: ts + shift,
                ts,
                secs,
                counts: kind == "complete" || played >= 30.0,
                key,
                genre: genre_of_artist(&artist),
                artist,
                release: None,
                album: v["album"].as_str().unwrap_or("").to_string(),
                skip: kind == "skip",
                item: Item::Ext(crate::taste::as_catalog(&v)),
            });
        }
    }
    Ok(out)
}

fn clock(local_ms: i64) -> String {
    let m = local_ms.rem_euclid(DAY) / 60_000;
    format!("{:02}:{:02}", m / 60, m % 60)
}

fn main_artist(a: &str) -> String {
    a.split([',', '&', ';']).next().unwrap_or("").trim().to_lowercase()
}

/// Listening age of a set of plays: the music someone plays most was new when they were about 18.
/// Needs a release year for at least 30 % of the listening time (only own files have one).
fn listening_age(plays: &[Play], year: i32) -> Option<f64> {
    let secs: f64 = plays.iter().map(|p| p.secs).sum();
    let (mut sum, mut n) = (0.0, 0.0);
    for p in plays {
        if let Some(r) = p.release {
            sum += r as f64 * p.secs;
            n += p.secs;
        }
    }
    (n > 0.0 && n > secs * 0.3).then(|| ((f64::from(year) - sum / n) + 18.0).round().clamp(10.0, 99.0))
}

/// Last year's listening age with two sums in SQL instead of loading every play again.
fn prev_age(db: &Connection, user_id: i64, from: i64, to: i64, year: i32) -> Option<f64> {
    let secs = "CASE WHEN p.duration > 0 AND p.played > p.duration THEN p.duration ELSE MAX(p.played, 0) END";
    let (rel_sum, rel_n, own): (f64, f64, f64) = db
        .query_row(
            &format!(
                "SELECT COALESCE(SUM(CASE WHEN t.year BETWEEN 1900 AND 2100 THEN t.year * ({secs}) END), 0), COALESCE(SUM(CASE WHEN t.year BETWEEN 1900 AND 2100 THEN {secs} END), 0), COALESCE(SUM({secs}), 0) FROM all_plays p JOIN tracks t ON t.id = p.track_id WHERE p.user_id = ?1 AND p.ts >= ?2 AND p.ts < ?3"
            ),
            params![user_id, from, to],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()?;
    let ext: f64 = db
        .query_row(
            "SELECT COALESCE(SUM(CASE WHEN duration > 0 AND played > duration THEN duration ELSE MAX(played, 0) END), 0) FROM all_ext_plays WHERE user_id = ?1 AND ts >= ?2 AND ts < ?3",
            params![user_id, from, to],
            |r| r.get(0),
        )
        .unwrap_or(0.0);
    let total = own + ext;
    (rel_n > 0.0 && rel_n > total * 0.3).then(|| ((f64::from(year) - rel_sum / rel_n) + 18.0).round().clamp(10.0, 99.0))
}

/// How someone relates to their music, one of six statuses.
/// top1/top2 = share of the listening time of the two top artists, new_share = new artists / all,
/// skip_share = skipped plays / all plays.
pub fn sound_status(top1: f64, top2: f64, new_share: f64, skip_share: f64, genres: usize) -> &'static str {
    if top1 >= 0.12 && top2 >= 0.12 && top2 / top1 >= 0.7 {
        "triangle"
    } else if top1 >= 0.2 {
        "married"
    } else if skip_share >= 0.35 {
        "situationship"
    } else if new_share >= 0.5 {
        "single"
    } else if genres >= 6 {
        "longDistance"
    } else {
        "open"
    }
}

fn date(local_ms: i64) -> String {
    let (y, m, d) = civil(local_ms.div_euclid(DAY));
    format!("{y:04}-{m:02}-{d:02}")
}

/// The listening club: when in the day someone listens most, with what they listen to.
fn club(hours: &[f64; 24], variety: f64) -> &'static str {
    let part = |a: usize, b: usize| (a..b).map(|h| hours[h]).sum::<f64>();
    let parts = [("night", part(0, 5) + hours[23]), ("morning", part(5, 11)), ("day", part(11, 17)), ("evening", part(17, 23))];
    let (when, _) = parts.iter().fold(("day", -1.0), |b, p| if p.1 > b.1 { (p.0, p.1) } else { b });
    match (when, variety >= 0.35) {
        ("night", true) => "nightExplorer",
        ("night", false) => "nightLoyal",
        ("morning", true) => "morningExplorer",
        ("morning", false) => "morningLoyal",
        ("evening", true) => "eveningExplorer",
        ("evening", false) => "eveningLoyal",
        (_, true) => "dayExplorer",
        _ => "dayLoyal",
    }
}

/// Everything the Wrapped story shows, for one year. None when the year has too few plays.
pub fn wrapped(db: &Connection, user_id: i64, tz: i64, year: i32) -> rusqlite::Result<Option<Value>> {
    wrapped_min(db, user_id, tz, year, MIN_PLAYS)
}

/// Like [`wrapped`], with its own lowest number of plays (the test in Settings → Experimental takes one).
pub fn wrapped_min(db: &Connection, user_id: i64, tz: i64, year: i32, min: u32) -> rusqlite::Result<Option<Value>> {
    let start = days_of_year_start(year) * DAY - tz * 60_000;
    let end = days_of_year_start(year + 1) * DAY - tz * 60_000;
    let plays = load_plays(db, user_id, tz, start, end)?;
    let counted = plays.iter().filter(|p| p.counts).count() as u32;
    if counted < min.max(1) {
        return Ok(None);
    }
    let mut songs: HashMap<String, (Tally, Item)> = HashMap::new();
    let mut artists: HashMap<String, (Tally, String, String)> = HashMap::new(); // lower name → (tally, shown name, best song key)
    let mut genres: HashMap<u32, f64> = HashMap::new();
    let mut genre_songs: HashMap<u32, HashMap<String, f64>> = HashMap::new();
    let mut albums: HashMap<String, (Tally, String, String, String)> = HashMap::new(); // key → (tally, album, artist, best song key)
    let mut skips = 0u32;
    let mut song_artist: HashMap<String, String> = HashMap::new();
    let mut days: HashMap<i64, f64> = HashMap::new();
    let mut months = [0.0f64; 12];
    let mut hours = [0.0f64; 24];
    let mut secs = 0.0f64;
    let mut first: Option<&Play> = None;
    for p in &plays {
        secs += p.secs;
        let day = p.local_ms.div_euclid(DAY);
        *days.entry(day).or_default() += p.secs;
        months[(civil(day).1 - 1) as usize] += p.secs;
        hours[(p.local_ms.rem_euclid(DAY) / 3_600_000) as usize] += p.secs;
        songs.entry(p.key.clone()).or_insert_with(|| (Tally::default(), p.item.clone())).0.add(p);
        song_artist.entry(p.key.clone()).or_insert_with(|| main_artist(&p.artist));
        let main = p.artist.split([',', '&', ';']).next().unwrap_or("").trim();
        if !main.is_empty() {
            artists.entry(main.to_lowercase()).or_insert_with(|| (Tally::default(), main.to_string(), String::new())).0.add(p);
        }
        if let Some(g) = p.genre {
            *genres.entry(g).or_default() += p.secs;
            *genre_songs.entry(g).or_default().entry(p.key.clone()).or_default() += p.secs;
        }
        if p.skip {
            skips += 1;
        }
        if !p.album.trim().is_empty() {
            let k = format!("{}|{}", p.album.trim().to_lowercase(), main_artist(&p.artist));
            let e = albums.entry(k).or_insert_with(|| (Tally::default(), p.album.trim().to_string(), p.artist.split([',', '&', ';']).next().unwrap_or("").trim().to_string(), p.key.clone()));
            e.0.add(p);
        }
        if p.counts && first.is_none_or(|f| p.ts < f.ts) {
            first = Some(p);
        }
    }

    // songs: most counted plays, then most time, then latest
    let mut song_list: Vec<(&String, &(Tally, Item))> = songs.iter().filter(|(_, (t, _))| t.plays > 0).collect();
    song_list.sort_by(|a, b| b.1 .0.plays.cmp(&a.1 .0.plays).then(b.1 .0.secs.total_cmp(&a.1 .0.secs)).then(b.1 .0.last.cmp(&a.1 .0.last)));
    // the artist's picture = cover of their most played song
    for (key, (t, _)) in &song_list {
        if let Some(e) = song_artist.get(*key).and_then(|a| artists.get_mut(a)) {
            if e.2.is_empty() && t.plays > 0 {
                e.2 = (*key).clone();
            }
        }
    }
    let mut album_list: Vec<&(Tally, String, String, String)> = albums.values().filter(|a| a.0.plays > 0).collect();
    album_list.sort_by(|a, b| b.0.secs.total_cmp(&a.0.secs).then(b.0.plays.cmp(&a.0.plays)));
    // the album's picture = cover of its most played song
    let best_of = |m: &HashMap<String, f64>| m.iter().max_by(|a, b| a.1.total_cmp(b.1)).map(|(k, _)| k.clone());
    let mut album_best: HashMap<String, String> = HashMap::new();
    for a in album_list.iter().take(TOP) {
        let mut m: HashMap<String, f64> = HashMap::new();
        let k = format!("{}|{}", a.1.to_lowercase(), a.2.to_lowercase());
        for p in plays.iter().filter(|p| format!("{}|{}", p.album.trim().to_lowercase(), main_artist(&p.artist)) == k) {
            *m.entry(p.key.clone()).or_default() += p.secs;
        }
        if let Some(b) = best_of(&m) {
            album_best.insert(k, b);
        }
    }
    let genre_best: HashMap<u32, String> = genre_songs.iter().filter_map(|(g, m)| best_of(m).map(|b| (*g, b))).collect();
    let ids: HashSet<i64> = song_list
        .iter()
        .take(TOP)
        .map(|(_, (_, i))| i)
        .chain(artists.values().filter_map(|a| songs.get(&a.2).map(|s| &s.1)))
        .chain(first.map(|f| &f.item))
        .chain(album_best.values().chain(genre_best.values()).filter_map(|k| songs.get(k).map(|s| &s.1)))
        .filter_map(|i| if let Item::Track(id) = i { Some(*id) } else { None })
        .collect();
    let mut tracks: HashMap<i64, Value> = HashMap::new();
    {
        let mut s = db.prepare(&format!("SELECT {TRACK_COLS} FROM tracks WHERE id = ?"))?;
        for id in ids {
            if let Ok(v) = s.query_row([id], crate::api::track_json) {
                tracks.insert(id, v);
            }
        }
    }
    let item_json = |i: &Item| -> Value {
        match i {
            Item::Track(id) => tracks.get(id).map(|t| json!({ "track": t })).unwrap_or(Value::Null),
            Item::Ext(v) => json!({ "ext": v }),
        }
    };
    let top_songs: Vec<Value> = song_list
        .iter()
        .take(TOP)
        .map(|(_, (t, i))| {
            let mut v = item_json(i);
            v["plays"] = json!(t.plays);
            v["minutes"] = json!((t.secs / 60.0).round());
            v["first"] = json!(date(t.first + tz * 60_000));
            v
        })
        .filter(|v| v.get("track").or(v.get("ext")).is_some())
        .collect();

    let mut artist_list: Vec<&(Tally, String, String)> = artists.values().filter(|a| a.0.plays > 0).collect();
    artist_list.sort_by(|a, b| b.0.secs.total_cmp(&a.0.secs).then(b.0.plays.cmp(&a.0.plays)));
    let top_artists: Vec<Value> = artist_list
        .iter()
        .take(TOP)
        .map(|(t, name, best)| {
            json!({
                "name": name, "plays": t.plays, "minutes": (t.secs / 60.0).round(),
                "first": date(t.first + tz * 60_000),
                "song": songs.get(best).map(|s| item_json(&s.1)).unwrap_or(Value::Null),
            })
        })
        .collect();

    // artists heard this year for the first time ever
    let known_before: HashSet<String> = {
        let mut set = HashSet::new();
        let mut s = db.prepare("SELECT DISTINCT lower(t.artist) FROM all_plays p JOIN tracks t ON t.id = p.track_id WHERE p.user_id = ? AND p.ts < ?")?;
        set.extend(s.query_map(params![user_id, start], |r| r.get::<_, String>(0))?.filter_map(Result::ok));
        let mut s = db.prepare("SELECT DISTINCT lower(artist) FROM all_ext_plays WHERE user_id = ? AND ts < ?")?;
        set.extend(s.query_map(params![user_id, start], |r| r.get::<_, String>(0))?.filter_map(Result::ok));
        set.into_iter().map(|a| a.split([',', '&', ';']).next().unwrap_or("").trim().to_string()).collect()
    };
    let new_artists = artists.iter().filter(|(a, v)| v.0.plays > 0 && !known_before.contains(*a)).count();

    let total_g: f64 = genres.values().sum();
    let mut genre_list: Vec<(u32, f64)> = genres.into_iter().collect();
    genre_list.sort_by(|a, b| b.1.total_cmp(&a.1));
    let genre_count = genre_list.len();
    let top_genres: Vec<Value> = genre_list
        .iter()
        .take(TOP)
        .map(|(g, s)| {
            json!({
                "key": genre_name_key(*g),
                "share": if total_g > 0.0 { (s / total_g * 100.0).round() } else { 0.0 },
                "song": genre_best.get(g).and_then(|k| songs.get(k)).map(|s| item_json(&s.1)).unwrap_or(Value::Null),
            })
        })
        .collect();

    let (top_day, top_day_secs) = days.iter().fold((0i64, -1.0f64), |b, (d, s)| if *s > b.1 { (*d, *s) } else { b });
    let variety = artist_list.len() as f64 / f64::from(counted.max(1));
    let age_now = listening_age(&plays, year);
    // last year's age, for the "older, younger or the same?" question
    let prev_start = days_of_year_start(year - 1) * DAY - tz * 60_000;
    let age_prev = prev_age(db, user_id, prev_start, start, year - 1);
    let share = |i: usize| artist_list.get(i).map(|a| a.0.secs / secs.max(1.0)).unwrap_or(0.0);
    let status = sound_status(
        share(0),
        share(1),
        new_artists as f64 / artist_list.len().max(1) as f64,
        f64::from(skips) / plays.len().max(1) as f64,
        genre_count,
    );
    let top_albums: Vec<Value> = album_list
        .iter()
        .take(TOP)
        .map(|a| {
            let k = format!("{}|{}", a.1.to_lowercase(), a.2.to_lowercase());
            json!({
                "name": a.1, "artist": a.2, "plays": a.0.plays, "minutes": (a.0.secs / 60.0).round(),
                "song": album_best.get(&k).and_then(|b| songs.get(b)).map(|s| item_json(&s.1)).unwrap_or(Value::Null),
            })
        })
        .collect();
    let top_share = (share(0) * 100.0).round();
    Ok(Some(json!({
        "year": year,
        "minutes": (secs / 60.0).round(),
        "plays": counted,
        "songs": songs.values().filter(|s| s.0.plays > 0).count(),
        "artists": artist_list.len(),
        "newArtists": new_artists,
        "days": days.len(),
        "topSongs": top_songs,
        "topArtists": top_artists,
        "genres": top_genres,
        "genreCount": genre_count,
        "topDay": { "date": date(top_day * DAY), "minutes": (top_day_secs.max(0.0) / 60.0).round() },
        "months": months.iter().map(|s| (s / 60.0).round()).collect::<Vec<_>>(),
        "hours": hours.iter().map(|s| (s / 60.0).round()).collect::<Vec<_>>(),
        "listeningAge": age_now,
        "listeningAgePrev": age_prev,
        "status": status,
        "topShare": top_share,
        "albums": album_list.len(),
        "topAlbums": top_albums,
        "club": club(&hours, variety),
        "firstSong": first.map(|f| {
            let mut v = item_json(&f.item);
            v["date"] = json!(date(f.local_ms));
            v["time"] = json!(clock(f.local_ms));
            v
        }),
    })))
}

/// The years with enough plays for a Wrapped, newest first.
pub fn years(db: &Connection, user_id: i64, tz: i64) -> rusqlite::Result<Vec<i32>> {
    let shift = tz * 60_000;
    let mut n: HashMap<i32, i64> = HashMap::new();
    for table in ["all_plays", "all_ext_plays"] {
        // counted per year in SQL: the history is never loaded into memory
        let mut s = db.prepare(&format!(
            "SELECT CAST(strftime('%Y', (ts + ?2) / 1000, 'unixepoch') AS INTEGER), COUNT(*) FROM {table} WHERE user_id = ?1 AND (kind = 'complete' OR played >= 30) GROUP BY 1"
        ))?;
        for (y, c) in s.query_map(params![user_id, shift], |r| Ok((r.get::<_, i32>(0)?, r.get::<_, i64>(1)?)))?.filter_map(Result::ok) {
            *n.entry(y).or_default() += c;
        }
    }
    let mut out: Vec<i32> = n.into_iter().filter(|(_, c)| *c >= i64::from(MIN_PLAYS)).map(|(y, _)| y).collect();
    out.sort_unstable_by(|a, b| b.cmp(a));
    Ok(out)
}

pub fn routes() -> Router<St> {
    Router::new().route("/wrapped", get(wrapped_route)).route("/wrapped/years", get(years_route))
}

fn tz_of(q: &HashMap<String, String>) -> i64 {
    q.get("tz").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0).clamp(-14 * 60, 14 * 60)
}

async fn wrapped_route(State(st): State<St>, Auth(u, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let tz = tz_of(&q);
    let now_year = civil((crate::db::now_ms() + tz * 60_000).div_euclid(DAY)).0;
    let year = q.get("year").and_then(|s| s.parse::<i32>().ok()).unwrap_or(now_year).clamp(1970, now_year);
    // test=1 (Settings → Experimental): one play is enough, and a year without any falls back to the year before
    let test = q.get("test").is_some_and(|v| v == "1");
    let r = tokio::task::spawn_blocking(move || {
        let db = st.db.lock().unwrap();
        if !test {
            return wrapped(&db, u.id, tz, year);
        }
        match wrapped_min(&db, u.id, tz, year, 1)? {
            Some(v) => Ok(Some(v)),
            None => wrapped_min(&db, u.id, tz, year - 1, 1),
        }
    })
    .await
    .map_err(|_| crate::api::ApiError::new(500, "error"))?
    .map_err(crate::api::db_err)?;
    match r {
        Some(v) => Ok(Json(v)),
        None => Err(crate::api::ApiError::new(404, "not_enough_plays")),
    }
}

async fn years_route(State(st): State<St>, Auth(u, _): Auth, Query(q): Query<HashMap<String, String>>) -> R {
    let tz = tz_of(&q);
    let list = tokio::task::spawn_blocking(move || {
        let db = st.db.lock().unwrap();
        years(&db, u.id, tz)
    })
    .await
    .map_err(|_| crate::api::ApiError::new(500, "error"))?
    .map_err(crate::api::db_err)?;
    Ok(Json(json!(list)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(days_of_year_start(2026)), (2026, 1, 1));
        assert_eq!(civil(days_of_year_start(2024) + 59), (2024, 2, 29));
        assert_eq!(civil(days_of_year_start(2025) - 1), (2024, 12, 31));
        assert_eq!(days_of_year_start(1970), 0);
    }

    #[test]
    fn statuses() {
        assert_eq!(sound_status(0.3, 0.25, 0.1, 0.1, 3), "triangle");
        assert_eq!(sound_status(0.3, 0.05, 0.1, 0.1, 3), "married");
        assert_eq!(sound_status(0.05, 0.04, 0.6, 0.1, 3), "single");
        assert_eq!(sound_status(0.05, 0.04, 0.1, 0.1, 8), "longDistance");
        assert_eq!(sound_status(0.05, 0.04, 0.1, 0.5, 8), "situationship");
        assert_eq!(sound_status(0.05, 0.04, 0.1, 0.1, 2), "open");
    }

    #[test]
    fn clubs() {
        let mut h = [0.0; 24];
        h[2] = 100.0;
        assert_eq!(club(&h, 0.5), "nightExplorer");
        h[8] = 500.0;
        assert_eq!(club(&h, 0.1), "morningLoyal");
    }
}
