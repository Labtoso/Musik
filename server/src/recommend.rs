//! Recommendation engine.
//!
//! Signals per user (half life 30 days): complete plays (+1), partial plays (+share played),
//! early skips (-1), late skips (-0.3), likes (+3, no decay). From those it builds affinities for
//! tracks, artists, albums and genres. Across all users it learns which songs are heard after each
//! other (co-listening = collaborative filtering). Content similarity (artist, album, genre, year)
//! covers songs nobody has played yet. Results are diversified: no artist twice in a row, similar
//! songs spread out.

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

const DAY: i64 = 86_400_000;
const HALF_LIFE: f64 = 30.0 * DAY as f64;
const SESSION_GAP: i64 = 45 * 60_000;

#[derive(Debug, Clone)]
pub struct Track {
    pub id: i64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub genre: String,
    pub year: Option<i64>,
    pub added: i64,
}

#[derive(Debug, Clone)]
pub struct Event {
    pub track_id: i64,
    pub ts: i64,
    pub played: f64,
    pub duration: f64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Pick {
    pub id: i64,
    pub reason: &'static str,
}

pub fn split_genres(g: &str) -> Vec<String> {
    g.to_lowercase()
        .split(|c| c == ',' || c == ';' || c == '/' || c == '|')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn artist_key(t: &Track) -> String {
    if !t.artist.is_empty() { t.artist.to_lowercase() } else { t.album_artist.to_lowercase() }
}

pub fn event_weight(e: &Event) -> f64 {
    match e.kind.as_str() {
        "complete" => 1.0,
        "skip" => {
            let early = e.played < 30.0 || (e.duration > 0.0 && e.played / e.duration < 0.25);
            if early { -1.0 } else { -0.3 }
        }
        _ => {
            if e.duration > 0.0 { (e.played / e.duration).clamp(0.0, 1.0) } else { 0.3 }
        }
    }
}

/// Reference form of `similarity_k`, kept for the test that both agree.
#[cfg(test)]
pub fn similarity(a: &Track, b: &Track) -> f64 {
    let mut s = 0.0;
    let aa = artist_key(a);
    let same_artist = !aa.is_empty() && aa == artist_key(b);
    if same_artist {
        s += 0.5;
    }
    if !a.album.is_empty() && a.album.to_lowercase() == b.album.to_lowercase() && aa == artist_key(b) {
        s += 0.2;
    }
    let ga: HashSet<_> = split_genres(&a.genre).into_iter().collect();
    let gb: HashSet<_> = split_genres(&b.genre).into_iter().collect();
    if !ga.is_empty() && !gb.is_empty() {
        let inter = ga.intersection(&gb).count() as f64;
        let uni = ga.union(&gb).count() as f64;
        s += 0.25 * inter / uni;
    }
    if let (Some(ya), Some(yb)) = (a.year, b.year) {
        s += 0.05 * (1.0 - (ya - yb).abs() as f64 / 10.0).max(0.0);
    }
    s
}

/// Lowercased keys of a track, worked out once per library snapshot instead of on every comparison.
struct Keys {
    artist: String,
    album: String,
    /// artist and album, as the album affinities are keyed
    album_key: String,
    /// as split_genres gives them (duplicates kept, they count twice in the profile)
    genres: Vec<String>,
    /// the same genres once each, for the overlap in `similarity`
    genre_set: Vec<String>,
    song: String,
}

impl Keys {
    fn of(t: &Track) -> Keys {
        let artist = artist_key(t);
        let album = t.album.to_lowercase();
        let genres = split_genres(&t.genre);
        let mut genre_set: Vec<String> = Vec::with_capacity(genres.len());
        for g in &genres {
            if !genre_set.contains(g) {
                genre_set.push(g.clone());
            }
        }
        Keys {
            album_key: format!("{artist}\u{0}{album}"),
            song: format!("{}|{}", artist, crate::ext::norm(&t.title)),
            artist,
            album,
            genres,
            genre_set,
        }
    }
}

/// `similarity` with precomputed keys (same result).
fn similarity_k(a: &Track, ka: &Keys, b: &Track, kb: &Keys) -> f64 {
    let mut s = 0.0;
    let same_artist = !ka.artist.is_empty() && ka.artist == kb.artist;
    if same_artist {
        s += 0.5;
    }
    if !a.album.is_empty() && ka.album == kb.album && ka.artist == kb.artist {
        s += 0.2;
    }
    if !ka.genre_set.is_empty() && !kb.genre_set.is_empty() {
        let inter = ka.genre_set.iter().filter(|g| kb.genre_set.contains(g)).count();
        let uni = ka.genre_set.len() + kb.genre_set.len() - inter;
        s += 0.25 * inter as f64 / uni as f64;
    }
    if let (Some(ya), Some(yb)) = (a.year, b.year) {
        s += 0.05 * (1.0 - (ya - yb).abs() as f64 / 10.0).max(0.0);
    }
    s
}

/// Genres picked in the setup assistant (user settings "genres": ["rock", "rap", …]).
fn wizard_genres(db: &Connection, user_id: i64) -> Vec<String> {
    let data: Option<String> = db.query_row("SELECT data FROM user_settings WHERE user_id = ?", [user_id], |r| r.get(0)).ok();
    data.and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok())
        .and_then(|v| v["genres"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|g| g.as_str().map(str::to_string))
        .collect()
}

/// Does a genre tag of a file ("hip-hop", "alternative rock") belong to an assistant genre ("rap", "rock")?
fn genre_matches(picked: &str, tag: &str) -> bool {
    let words: &[&str] = match picked {
        "rap" => &["rap", "hip hop", "hip-hop", "hiphop", "trap"],
        "alt" => &["alternative", "indie", "alt"],
        "dance" => &["dance", "house", "edm"],
        "electro" => &["electro", "techno", "electronic", "trance"],
        "rnb" => &["r&b", "rnb", "r'n'b"],
        "classic" => &["classic", "klassik", "orchestra"],
        "film" => &["soundtrack", "film", "score"],
        "asia" => &["k-pop", "j-pop", "kpop", "jpop", "asia"],
        "africa" => &["afro", "africa"],
        "kids" => &["kids", "kinder", "children"],
        p => return tag.contains(p),
    };
    words.iter().any(|w| tag.contains(w))
}

/// Local songs a user took out of the taste profile, kept in the user's settings: by id, the songs
/// of whole playlists left out of it, and every own file that is the same song as one left out
/// (by artist and title: other copies, catalog songs), so it is gone everywhere. Kept per user until the song
/// index, a setting, a like or a playlist changes.
pub fn excluded(db: &Connection, user_id: i64) -> HashSet<i64> {
    type Kept = HashMap<i64, ((i64, i64, i64), std::sync::Arc<HashSet<i64>>)>;
    static KEPT: std::sync::Mutex<Option<Kept>> = std::sync::Mutex::new(None);
    // tests run side by side on their own databases with the same counters: nothing kept there
    let gen = if cfg!(test) { None } else { crate::db::excl_key(db) };
    if let Some(g) = gen {
        if let Some((_, v)) = KEPT.lock().unwrap().as_ref().and_then(|m| m.get(&user_id)).filter(|(at, _)| *at == g) {
            return (**v).clone();
        }
    }
    let (mut ids, keys) = crate::taste::excluded_all(db, user_id);
    if !keys.is_empty() {
        for (id, a, t) in rows_or_log(db, "SELECT id, artist, title FROM tracks WHERE title <> '' AND artist <> ''", [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))) {
            if !ids.contains(&id) && keys.contains(&crate::taste::song_key(&a, &t)) {
                ids.insert(id);
            }
        }
    }
    if let Some(g) = gen {
        let mut k = KEPT.lock().unwrap();
        let m = k.get_or_insert_with(HashMap::new);
        m.retain(|_, (at, _)| *at == g);
        m.insert(user_id, (g, std::sync::Arc::new(ids.clone())));
    }
    ids
}

/// `*m.entry(k).or_insert(0.0) += v` without copying the key when it is already there.
fn add_to(m: &mut HashMap<String, f64>, k: &str, v: f64) {
    match m.get_mut(k) {
        Some(x) => *x += v,
        None => {
            m.insert(k.to_string(), v);
        }
    }
}

fn norm<K: std::hash::Hash + Eq + Clone>(m: &HashMap<K, f64>) -> HashMap<K, f64> {
    let max = m.values().fold(0.0f64, |a, v| a.max(v.abs()));
    if max == 0.0 {
        return m.clone();
    }
    m.iter().map(|(k, v)| (k.clone(), v / max)).collect()
}

pub struct Profile {
    pub track_aff: HashMap<i64, f64>,
    pub track_aff_n: HashMap<i64, f64>,
    pub artist_aff: HashMap<String, f64>,
    pub artist_aff_n: HashMap<String, f64>,
    pub album_aff_n: HashMap<String, f64>,
    pub genre_aff_n: HashMap<String, f64>,
    pub last_played: HashMap<i64, i64>,
    pub cold: bool,
    /// own songs left out of the taste profile: never suggested, not on the start page
    pub left_out: HashSet<i64>,
}

struct Ctx {
    at: i64,
    /// (song index, plays/likes/settings/playlists) counters when this was built: no change to what
    /// it reads means nothing to rebuild (None: counters unreadable, rebuilt after the minute)
    changes: Option<(i64, i64)>,
    rows: Vec<Track>,
    keys: Vec<Keys>,
    by_id: HashMap<i64, usize>,
    /// co-listening by row index: (other row, weight)
    co: Vec<Vec<(usize, f64)>>,
    popularity: HashMap<i64, f64>,
}

struct Cand {
    idx: usize,
    score: f64,
    reason: &'static str,
}

pub struct Recommender {
    cache: Mutex<Option<std::sync::Arc<Ctx>>>,
    rng: Mutex<StdRng>,
    now: Box<dyn Fn() -> i64 + Send + Sync>,
}

impl Recommender {
    pub fn new(seed: Option<u64>, now: Option<Box<dyn Fn() -> i64 + Send + Sync>>) -> Self {
        Recommender {
            cache: Mutex::new(None),
            rng: Mutex::new(match seed {
                Some(s) => StdRng::seed_from_u64(s),
                None => StdRng::from_entropy(),
            }),
            now: now.unwrap_or_else(|| Box::new(crate::db::now_ms)),
        }
    }

    pub fn invalidate(&self) {
        *self.cache.lock().unwrap() = None;
    }

    fn rand(&self) -> f64 {
        self.rng.lock().unwrap().gen::<f64>()
    }

    fn ctx(&self, db: &Connection) -> std::sync::Arc<Ctx> {
        let now = (self.now)();
        let changes = crate::db::taste_key(db);
        if let Some(c) = self.cache.lock().unwrap().as_ref() {
            if now - c.at < 60_000 || (changes.is_some() && changes == c.changes) {
                return c.clone();
            }
        }
        let rows: Vec<Track> = rows_or_log(db, "SELECT id, artist, album, album_artist, genre, year, added, title FROM tracks", [], |r| {
                Ok(Track {
                    id: r.get(0)?,
                    artist: r.get(1)?,
                    album: r.get(2)?,
                    album_artist: r.get(3)?,
                    genre: r.get(4)?,
                    year: r.get(5)?,
                    added: r.get(6)?,
                    title: r.get(7)?,
                })
            });
        let by_id: HashMap<i64, usize> = rows.iter().enumerate().map(|(i, t)| (t.id, i)).collect();

        // Co-listening across all users.
        let mut events: Vec<(i64, Event)> =
            rows_or_log(db, "SELECT user_id, track_id, ts, played, duration, kind FROM plays ORDER BY id DESC LIMIT 40000", [], |r| {
                Ok((r.get(0)?, Event { track_id: r.get(1)?, ts: r.get(2)?, played: r.get(3)?, duration: r.get(4)?, kind: r.get(5)? }))
            });
        events.reverse();
        // each person's songs left out of the taste profile do not link songs for anyone
        let mut left_out: HashMap<i64, HashSet<i64>> = HashMap::new();
        let mut per_user: HashMap<i64, Vec<Event>> = HashMap::new();
        for (u, e) in events {
            if event_weight(&e) < 0.5 || left_out.entry(u).or_insert_with(|| excluded(db, u)).contains(&e.track_id) {
                continue;
            }
            per_user.entry(u).or_default().push(e);
        }
        let mut co: HashMap<i64, HashMap<i64, f64>> = HashMap::new();
        let mut add = |a: i64, b: i64, w: f64| {
            if a == b || !by_id.contains_key(&a) || !by_id.contains_key(&b) {
                return;
            }
            *co.entry(a).or_default().entry(b).or_insert(0.0) += w;
        };
        for list in per_user.values_mut() {
            // neighbours by play time (events sent later from offline devices arrive out of order)
            list.sort_by_key(|e| e.ts);
            for i in 0..list.len() {
                for d in 1..=3usize {
                    if i + d >= list.len() {
                        break;
                    }
                    let (a, b) = (&list[i], &list[i + d]);
                    if b.ts - a.ts > SESSION_GAP * d as i64 {
                        break;
                    }
                    let w = 1.0 / d as f64;
                    add(a.track_id, b.track_id, w);
                    add(b.track_id, a.track_id, w);
                }
            }
        }
        let mut pop = HashMap::new();
        for r in rows_or_log(
            db,
            "SELECT track_id, COUNT(*) FROM plays WHERE kind = 'complete' OR (duration > 0 AND played / duration > 0.5) GROUP BY track_id",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        ) {
            pop.insert(r.0, r.1 as f64);
        }
        let keys = rows.iter().map(Keys::of).collect();
        let mut co_rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); rows.len()];
        for (a, m) in co {
            co_rows[by_id[&a]] = m.into_iter().map(|(b, w)| (by_id[&b], w)).collect();
        }
        let ctx = std::sync::Arc::new(Ctx { at: now, changes, rows, keys, by_id, co: co_rows, popularity: norm(&pop) });
        *self.cache.lock().unwrap() = Some(ctx.clone());
        ctx
    }

    /// The taste profile right now (also used for catalog suggestions).
    pub fn profile_now(&self, db: &Connection, user_id: i64) -> Profile {
        let ctx = self.ctx(db);
        self.profile_with(db, user_id, &ctx)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn profile(&self, db: &Connection, user_id: i64) -> Profile {
        let ctx = self.ctx(db);
        self.profile_with(db, user_id, &ctx)
    }

    fn profile_with(&self, db: &Connection, user_id: i64, ctx: &Ctx) -> Profile {
        let now = (self.now)();
        let events: Vec<Event> =
            rows_or_log(db, "SELECT track_id, ts, played, duration, kind FROM plays WHERE user_id = ? ORDER BY ts DESC LIMIT 5000", [user_id], |r| {
                Ok(Event { track_id: r.get(0)?, ts: r.get(1)?, played: r.get(2)?, duration: r.get(3)?, kind: r.get(4)? })
            });
        let likes: Vec<i64> = rows_or_log(db, "SELECT track_id FROM likes WHERE user_id = ?", [user_id], |r| r.get(0));
        // songs the user left out of the taste profile (settings: tasteExclude) count for nothing
        let left_out = excluded(db, user_id);
        let events: Vec<Event> = events.into_iter().filter(|e| !left_out.contains(&e.track_id)).collect();
        let likes: Vec<i64> = likes.into_iter().filter(|id| !left_out.contains(id)).collect();

        let mut track_aff: HashMap<i64, f64> = HashMap::new();
        let mut last_played = HashMap::new();
        for e in &events {
            if !ctx.by_id.contains_key(&e.track_id) {
                continue;
            }
            let decay = 0.5f64.powf(((now - e.ts).max(0)) as f64 / HALF_LIFE);
            *track_aff.entry(e.track_id).or_insert(0.0) += event_weight(e) * decay;
            last_played.entry(e.track_id).or_insert(e.ts);
        }
        let liked: Vec<i64> = likes.into_iter().filter(|id| ctx.by_id.contains_key(id)).collect();
        for id in &liked {
            *track_aff.entry(*id).or_insert(0.0) += 3.0;
        }
        let mut artist_aff = HashMap::new();
        let mut album_aff = HashMap::new();
        let mut genre_aff: HashMap<String, f64> = HashMap::new();
        // followed artists and the genres picked in the setup assistant count from the first day on
        let follows: Vec<String> = db
            .prepare("SELECT name FROM follows WHERE user_id = ?")
            .and_then(|mut s| s.query_map([user_id], |r| r.get::<_, String>(0)).map(|r| r.flatten().collect()))
            .unwrap_or_default();
        for f in &follows {
            *artist_aff.entry(f.to_lowercase()).or_insert(0.0) += 3.0;
        }
        let picked = wizard_genres(db, user_id);
        if !picked.is_empty() {
            for k in &ctx.keys {
                for g in &k.genres {
                    if !genre_aff.contains_key(g) && picked.iter().any(|p| genre_matches(p, g)) {
                        genre_aff.insert(g.clone(), 1.0);
                    }
                }
            }
        }
        for (id, a) in &track_aff {
            let i = ctx.by_id[id];
            let (t, k) = (&ctx.rows[i], &ctx.keys[i]);
            if !k.artist.is_empty() {
                add_to(&mut artist_aff, &k.artist, *a);
            }
            if !t.album.is_empty() {
                add_to(&mut album_aff, &k.album_key, *a);
            }
            for g in &k.genres {
                add_to(&mut genre_aff, g, *a);
            }
        }
        Profile {
            track_aff_n: norm(&track_aff),
            artist_aff_n: norm(&artist_aff),
            album_aff_n: norm(&album_aff),
            genre_aff_n: norm(&genre_aff),
            cold: events.is_empty() && liked.is_empty() && follows.is_empty() && picked.is_empty(),
            track_aff,
            artist_aff,
            last_played,
            left_out,
        }
    }

    /// Co-listening score of every library row (by row index), scaled to at most 1.
    fn collab(ctx: &Ctx, seeds: &HashMap<i64, f64>) -> Vec<f64> {
        let mut out = vec![0.0f64; ctx.rows.len()];
        for (id, w) in seeds {
            if *w <= 0.0 {
                continue;
            }
            if let Some(&si) = ctx.by_id.get(id) {
                for &(o, c) in &ctx.co[si] {
                    out[o] += c * w;
                }
            }
        }
        let max = out.iter().fold(0.0f64, |a, v| a.max(v.abs()));
        if max > 0.0 {
            out.iter_mut().for_each(|v| *v /= max);
        }
        out
    }

    /// How often each row was heard next to row `si`, scaled to at most 1 (dense, by row index).
    fn co_seed(ctx: &Ctx, si: usize) -> Vec<f64> {
        let mut out = vec![0.0f64; ctx.rows.len()];
        let max = ctx.co[si].iter().fold(0.0f64, |a, (_, v)| a.max(v.abs()));
        for &(o, c) in &ctx.co[si] {
            out[o] = if max == 0.0 { c } else { c / max };
        }
        out
    }

    fn score(&self, now: i64, i: usize, p: &Profile, ctx: &Ctx, collab: &[f64]) -> (f64, &'static str) {
        let (t, k) = (&ctx.rows[i], &ctx.keys[i]);
        // max over the genres the profile knows, so a disliked genre keeps its negative weight
        let genre = k.genres.iter().filter_map(|g| p.genre_aff_n.get(g).copied()).fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v)))).unwrap_or(0.0);
        let parts: [(&'static str, f64); 5] = [
            ("artist", 1.0 * p.artist_aff_n.get(&k.artist).copied().unwrap_or(0.0)),
            ("genre", 0.6 * genre),
            ("album", 0.3 * p.album_aff_n.get(&k.album_key).copied().unwrap_or(0.0)),
            ("collab", 0.9 * collab[i]),
            ("favorite", 0.8 * p.track_aff_n.get(&t.id).copied().unwrap_or(0.0)),
        ];
        let mut s = 0.0;
        let mut reason = "new";
        let mut best = 0.0;
        for (k, v) in parts {
            s += v;
            if v > best {
                best = v;
                reason = k;
            }
        }
        if p.cold {
            s += 0.6 * ctx.popularity.get(&t.id).copied().unwrap_or(0.0);
        }
        if !p.last_played.contains_key(&t.id) {
            s += 0.15;
        }
        if now - t.added < 14 * DAY {
            s += 0.1;
        }
        if let Some(last) = p.last_played.get(&t.id) {
            let age = now - last;
            if age < 2 * 3_600_000 {
                s -= 1.0;
            } else if age < DAY {
                s -= 0.5;
            } else if age < 3 * DAY {
                s -= 0.2;
            }
        }
        (s, reason)
    }

    /// Greedy re-ranking: keeps the score order but spreads artists and similar songs.
    fn diversify(ctx: &Ctx, mut pool: Vec<Cand>, limit: usize) -> Vec<Pick> {
        let mut out: Vec<Cand> = Vec::new();
        let mut artist_count: HashMap<&str, f64> = HashMap::new();
        // the same song can be in the library more than once (album + best-of): only once in a list
        let mut songs: HashSet<&str> = HashSet::new();
        while out.len() < limit && !pool.is_empty() {
            let recent = &out[out.len().saturating_sub(5)..];
            let last_artist = out.last().map(|c| ctx.keys[c.idx].artist.as_str());
            let mut best_i = 0;
            let mut best_v = f64::NEG_INFINITY;
            for (i, c) in pool.iter().enumerate().take(400) {
                let (t, k) = (&ctx.rows[c.idx], &ctx.keys[c.idx]);
                let ak = k.artist.as_str();
                let max_sim = recent.iter().map(|r| similarity_k(t, k, &ctx.rows[r.idx], &ctx.keys[r.idx])).fold(0.0f64, f64::max);
                let mut v = c.score - 0.35 * max_sim - 0.25 * artist_count.get(ak).copied().unwrap_or(0.0);
                if !ak.is_empty() && Some(ak) == last_artist {
                    v -= 10.0;
                }
                if v > best_v {
                    best_v = v;
                    best_i = i;
                }
            }
            let pick = pool.remove(best_i);
            let t = &ctx.rows[pick.idx];
            if !t.title.is_empty() && !songs.insert(ctx.keys[pick.idx].song.as_str()) {
                continue;
            }
            *artist_count.entry(ctx.keys[pick.idx].artist.as_str()).or_insert(0.0) += 1.0;
            out.push(pick);
        }
        out.into_iter().map(|c| Pick { id: ctx.rows[c.idx].id, reason: c.reason }).collect()
    }

    fn top(mut cands: Vec<Cand>, limit: usize) -> Vec<Cand> {
        cands.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        cands.truncate((limit * 4).max(100));
        cands
    }

    /// "Mix für dich": personal mix from the whole library.
    /// `skip`: songs left out unless this person plays them (party songs for someone who doesn't listen to them).
    pub fn mix(&self, db: &Connection, user_id: i64, limit: usize, skip: &HashSet<i64>) -> Vec<Pick> {
        let ctx = self.ctx(db);
        let p = self.profile_with(db, user_id, &ctx);
        self.mix_with(&ctx, &p, limit, skip)
    }

    fn mix_with(&self, ctx: &Ctx, p: &Profile, limit: usize, skip: &HashSet<i64>) -> Vec<Pick> {
        let collab = Self::collab(ctx, &p.track_aff);
        let now = (self.now)();
        let mut cands = Vec::with_capacity(ctx.rows.len());
        let mut rng = self.rng.lock().unwrap();
        for (i, t) in ctx.rows.iter().enumerate() {
            let aff = p.track_aff.get(&t.id).copied().unwrap_or(0.0);
            if aff <= -1.5 || (aff <= 0.5 && skip.contains(&t.id)) || p.left_out.contains(&t.id) {
                continue;
            }
            let (s, reason) = self.score(now, i, p, ctx, &collab);
            cands.push(Cand { idx: i, score: s + rng.gen::<f64>() * 0.15, reason });
        }
        drop(rng);
        Self::diversify(ctx, Self::top(cands, limit), limit)
    }

    /// Radio: songs that fit a seed song.
    pub fn radio(&self, db: &Connection, user_id: i64, seed_id: i64, limit: usize, exclude: &HashSet<i64>) -> Vec<Pick> {
        let ctx = self.ctx(db);
        let Some(&si) = ctx.by_id.get(&seed_id) else { return vec![] };
        let (seed, sk) = (&ctx.rows[si], &ctx.keys[si]);
        let p = self.profile_with(db, user_id, &ctx);
        let co_seed = Self::co_seed(&ctx, si);
        let collab = Self::collab(&ctx, &p.track_aff);
        let now = (self.now)();
        let mut cands = Vec::with_capacity(ctx.rows.len());
        let mut rng = self.rng.lock().unwrap();
        for (i, t) in ctx.rows.iter().enumerate() {
            if t.id == seed_id || exclude.contains(&t.id) || p.left_out.contains(&t.id) || p.track_aff.get(&t.id).copied().unwrap_or(0.0) <= -1.5 {
                continue;
            }
            let sim = similarity_k(seed, sk, t, &ctx.keys[i]);
            let co = co_seed[i];
            let base = self.score(now, i, &p, &ctx, &collab).0;
            let score = 1.2 * sim + 1.0 * co + 0.4 * base + rng.gen::<f64>() * 0.1;
            cands.push(Cand { idx: i, score, reason: if co > sim { "collab" } else { "similar" } });
        }
        drop(rng);
        Self::diversify(&ctx, Self::top(cands, limit), limit)
    }

    /// Most similar songs (no randomness).
    pub fn similar(&self, db: &Connection, seed_id: i64, limit: usize) -> Vec<i64> {
        let ctx = self.ctx(db);
        let Some(&si) = ctx.by_id.get(&seed_id) else { return vec![] };
        let (seed, sk) = (&ctx.rows[si], &ctx.keys[si]);
        let co_seed = Self::co_seed(&ctx, si);
        let mut v: Vec<(i64, f64)> = ctx
            .rows
            .iter()
            .zip(&ctx.keys)
            .zip(&co_seed)
            .filter(|((t, _), _)| t.id != seed_id)
            .map(|((t, k), co)| (t.id, similarity_k(seed, sk, t, k) + co))
            .filter(|(_, s)| *s > 0.0)
            .collect();
        v.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        v.into_iter().take(limit).map(|(id, _)| id).collect()
    }

    /// Smart shuffle: weighted random order, no artist twice in a row when avoidable.
    pub fn shuffle(&self, db: &Connection, user_id: i64, ids: &[i64]) -> Vec<i64> {
        let ctx = self.ctx(db);
        let p = self.profile_with(db, user_id, &ctx);
        let mut keyed: Vec<(i64, f64)> = ids
            .iter()
            .filter(|id| ctx.by_id.contains_key(id))
            .map(|id| {
                let a = p.track_aff_n.get(id).copied().unwrap_or(0.0).clamp(-1.0, 1.0);
                let art = p.artist_aff_n.get(&ctx.keys[ctx.by_id[id]].artist).copied().unwrap_or(0.0);
                let w = (0.8 * a + 0.4 * art).exp();
                let u = self.rand().max(1e-9);
                (*id, u.powf(1.0 / w))
            })
            .collect();
        keyed.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let mut out: Vec<i64> = keyed.into_iter().map(|(id, _)| id).collect();
        let art = |id: i64| ctx.keys[ctx.by_id[&id]].artist.as_str();
        for i in 1..out.len() {
            let prev = art(out[i - 1]);
            if prev.is_empty() || art(out[i]) != prev {
                continue;
            }
            if let Some(j) = (i + 1..out.len()).find(|&j| art(out[j]) != prev) {
                out.swap(i, j);
            }
        }
        out
    }

    /// Data for the start page.
    pub fn home(&self, db: &Connection, user_id: i64, skip: &HashSet<i64>) -> (bool, Vec<i64>, Vec<Pick>, Vec<String>, Vec<i64>) {
        let ctx = self.ctx(db);
        let p = self.profile_with(db, user_id, &ctx);
        let now = (self.now)();
        let mut recent = Vec::new();
        let mut seen = HashSet::new();
        // the start page shows what to go on with: songs left out of the taste profile stay off it
        // (the full history at #/recent still has them)
        let left_out = &p.left_out;
        for id in rows_or_log(db, "SELECT track_id FROM plays WHERE user_id = ? ORDER BY ts DESC LIMIT 200", [user_id], |r| r.get::<_, i64>(0)) {
            if !ctx.by_id.contains_key(&id) || left_out.contains(&id) || !seen.insert(id) {
                continue;
            }
            recent.push(id);
            if recent.len() >= 12 {
                break;
            }
        }
        let mut names: HashMap<String, String> = HashMap::new();
        for (t, k) in ctx.rows.iter().zip(&ctx.keys) {
            if !k.artist.is_empty() && !names.contains_key(&k.artist) {
                names.insert(k.artist.clone(), if t.artist.is_empty() { t.album_artist.clone() } else { t.artist.clone() });
            }
        }
        let mut arts: Vec<(&String, &f64)> = p.artist_aff.iter().filter(|(_, v)| **v > 0.0).collect();
        arts.sort_by(|a, b| b.1.partial_cmp(a.1).unwrap_or(std::cmp::Ordering::Equal));
        let top_artists = arts.into_iter().filter_map(|(k, _)| names.get(k).cloned()).take(10).collect();
        let mut red: Vec<(i64, f64)> = p
            .track_aff
            .iter()
            .filter(|(id, v)| **v > 1.0 && now - p.last_played.get(id).copied().unwrap_or(0) > 30 * DAY)
            .map(|(a, b)| (*a, *b))
            .collect();
        red.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let rediscover = red.into_iter().take(12).map(|(id, _)| id).collect();
        // like Spotify: a real list on the start page, the first ten shown, the rest behind "See more"
        // (from the same profile, it does not have to be read twice)
        let mix = self.mix_with(&ctx, &p, 30, skip);
        (p.cold, recent, mix, top_artists, rediscover)
    }
}


/// Runs a read query; an error is logged and gives no rows instead of a panic
/// (a panic would poison the shared database mutex).
fn rows_or_log<T, P: rusqlite::Params>(db: &Connection, sql: &str, params: P, f: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>) -> Vec<T> {
    let res = db.prepare(sql).and_then(|mut st| Ok(st.query_map(params, f)?.filter_map(Result::ok).collect::<Vec<T>>()));
    match res {
        Ok(v) => v,
        Err(e) => {
            eprintln!("recommend: query failed: {e}");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    const NOW: i64 = 1_794_398_400_000; // 2026-11-11 12:00 UTC

    fn fixture() -> Connection {
        let db = crate::db::open(None).unwrap();
        db.execute_batch("INSERT INTO users (id, name, pass_hash, admin, created) VALUES (1,'a','x',1,0),(2,'b','x',0,0)").unwrap();
        let mut id = 1;
        for (artist, album, genre, year) in [
            ("Rocker", "Loud", "Rock", 1995),
            ("Stoner", "Heavy", "Rock; Metal", 1998),
            ("Popstar", "Shiny", "Pop", 2020),
            ("Jazzman", "Smooth", "Jazz", 1960),
            ("Indie", "Garage", "Rock", 2005),
        ] {
            for i in 0..6 {
                db.execute(
                    "INSERT INTO tracks (id, path, title, artist, album, genre, year, duration, added) VALUES (?,?,?,?,?,?,?,?,?)",
                    params![id, format!("/m/{id}.mp3"), format!("{artist} {i}"), artist, album, genre, year, 200.0, NOW - 100 * DAY],
                )
                .unwrap();
                id += 1;
            }
        }
        db
    }

    fn play(db: &Connection, user: i64, track: i64, ts: i64, kind: &str, played: f64) {
        db.execute(
            "INSERT INTO plays (user_id, track_id, ts, played, duration, kind) VALUES (?,?,?,?,?,?)",
            params![user, track, ts, played, 200.0, kind],
        )
        .unwrap();
    }

    fn rec(seed: u64) -> Recommender {
        Recommender::new(Some(seed), Some(Box::new(|| NOW)))
    }

    #[test]
    fn left_out_songs_are_gone_everywhere() {
        let db = fixture();
        // one song by id, the whole "Shiny" album (13..=18) by artist and title like a catalog song
        let shiny: Vec<serde_json::Value> = (0..6).map(|i| serde_json::json!({ "artist": "Popstar", "title": format!("Popstar {i}") })).collect();
        let mut list = vec![serde_json::json!({ "id": 1, "artist": "Rocker", "title": "Rocker 0" })];
        list.extend(shiny);
        db.execute("INSERT INTO user_settings (user_id, data) VALUES (1, ?)", [serde_json::json!({ "tasteExclude": list }).to_string()]).unwrap();
        for id in 1..=30 {
            play(&db, 1, id, NOW - DAY, "play", 200.0);
        }
        let out = excluded(&db, 1);
        assert!(out.contains(&1) && (13..=18).all(|id| out.contains(&id)) && out.len() == 7);
        let r = rec(3);
        assert!(r.mix(&db, 1, 30, &HashSet::new()).iter().all(|p| !out.contains(&p.id)));
        assert!(r.radio(&db, 1, 14, 30, &HashSet::new()).iter().all(|p| !out.contains(&p.id)));
        let (_, recent, mix, _, _) = r.home(&db, 1, &HashSet::new());
        assert!(recent.iter().chain(mix.iter().map(|p| &p.id)).all(|id| !out.contains(id)));
        // the other user keeps everything
        assert!(excluded(&db, 2).is_empty());
    }

    fn artist(db: &Connection, id: i64) -> String {
        db.query_row("SELECT artist FROM tracks WHERE id = ?", [id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn keyed_similarity_matches() {
        let t = |artist: &str, aa: &str, album: &str, genre: &str, year: Option<i64>| Track {
            id: 0, title: "x".into(), artist: artist.into(), album: album.into(), album_artist: aa.into(), genre: genre.into(), year, added: 0,
        };
        let all = [
            t("Rocker", "", "Loud", "Rock; Metal", Some(1995)),
            t("rocker", "", "LOUD", "metal, rock, Rock", Some(1999)),
            t("", "Rocker", "Loud", "Rock", None),
            t("", "", "", "", Some(2001)),
            t("Jazzman", "", "", "Jazz/Blues|jazz", Some(1960)),
        ];
        for a in &all {
            for b in &all {
                let (ka, kb) = (Keys::of(a), Keys::of(b));
                assert_eq!(similarity(a, b), similarity_k(a, &ka, b, &kb));
            }
        }
    }

    #[test]
    fn weights() {
        let e = |kind: &str, played: f64| Event { track_id: 1, ts: 0, played, duration: 200.0, kind: kind.into() };
        assert_eq!(event_weight(&e("complete", 200.0)), 1.0);
        assert_eq!(event_weight(&e("skip", 5.0)), -1.0);
        assert_eq!(event_weight(&e("skip", 150.0)), -0.3);
        assert_eq!(event_weight(&e("partial", 100.0)), 0.5);
    }

    #[test]
    fn mix_follows_taste() {
        let db = fixture();
        for i in 1..=4 {
            play(&db, 1, i, NOW - 5 * DAY + i * 60_000, "complete", 200.0);
        }
        db.execute("INSERT INTO likes (user_id, track_id, created) VALUES (1, 8, 0)", []).unwrap();
        for i in 19..=22 {
            play(&db, 1, i, NOW - 4 * DAY + i * 60_000, "skip", 5.0);
        }
        let mix = rec(7).mix(&db, 1, 12, &HashSet::new());
        assert_eq!(mix.len(), 12);
        let top8 = &mix[..8];
        let rock = top8.iter().filter(|m| m.id <= 12 || m.id >= 25).count();
        let jazz = top8.iter().filter(|m| (19..=24).contains(&m.id)).count();
        assert!(rock >= 5, "rock in top 8: {rock}");
        assert_eq!(jazz, 0);
        for w in mix.windows(2) {
            assert_ne!(artist(&db, w[0].id), artist(&db, w[1].id));
        }
    }

    #[test]
    fn collaborative_radio() {
        let db = fixture();
        for d in 0..5 {
            play(&db, 2, 1, NOW - (10 + d) * DAY, "complete", 200.0);
            play(&db, 2, 13, NOW - (10 + d) * DAY + 200_000, "complete", 200.0);
        }
        play(&db, 1, 1, NOW - 2 * DAY, "complete", 200.0);
        let radio = rec(3).radio(&db, 1, 1, 10, &HashSet::new());
        let pos = radio.iter().position(|r| r.id == 13).expect("popstar 13 in radio");
        assert!(pos < 4, "position {pos}");
        assert_eq!(radio[pos].reason, "collab");
    }

    #[test]
    fn recent_songs_move_down() {
        let db = fixture();
        for i in 1..=6 {
            play(&db, 1, i, NOW - 60 * DAY, "complete", 200.0);
        }
        play(&db, 1, 2, NOW - 10 * 60_000, "complete", 200.0);
        let mix = rec(5).mix(&db, 1, 30, &HashSet::new());
        let rocker: Vec<i64> = mix.iter().filter(|m| m.id <= 6).map(|m| m.id).collect();
        assert_eq!(*rocker.last().unwrap(), 2, "{rocker:?}");
    }

    #[test]
    fn cold_start_uses_popularity() {
        let db = fixture();
        for d in 0..6 {
            play(&db, 2, 20, NOW - d * DAY, "complete", 200.0);
        }
        let r = rec(9);
        assert!(r.profile(&db, 1).cold);
        let mix = r.mix(&db, 1, 30, &HashSet::new());
        assert_eq!(mix.len(), 30);
        assert!(mix.iter().position(|m| m.id == 20).unwrap() < 5);
    }

    #[test]
    fn same_song_only_once_and_assistant_counts() {
        let db = fixture();
        // the same song again on a best-of
        db.execute(
            "INSERT INTO tracks (id, path, title, artist, album, genre, year, duration, added) VALUES (99,'/m/99.mp3','Rocker 0 (Remastered)','Rocker','Best Of','Rock',2010,200.0,?)",
            [NOW - 100 * DAY],
        )
        .unwrap();
        db.execute("INSERT INTO user_settings (user_id, data) VALUES (1, '{\"genres\":[\"jazz\"]}')", []).unwrap();
        let r = rec(4);
        assert!(!r.profile(&db, 1).cold);
        let mix = r.mix(&db, 1, 31, &HashSet::new());
        assert!(!(mix.iter().any(|m| m.id == 1) && mix.iter().any(|m| m.id == 99)), "duplicate song");
        let jazz = mix[..6].iter().filter(|m| (19..=24).contains(&m.id)).count();
        assert!(jazz >= 2, "assistant genre jazz near the top: {jazz}");
    }

    #[test]
    fn shuffle_keeps_ids_and_spreads_artists() {
        let db = fixture();
        let ids = [1, 2, 3, 4, 13, 14, 19, 20];
        let out = rec(11).shuffle(&db, 1, &ids);
        let mut sorted = out.clone();
        sorted.sort();
        assert_eq!(sorted, ids.to_vec());
        let same = out.windows(2).filter(|w| artist(&db, w[0]) == artist(&db, w[1])).count();
        assert!(same <= 1, "same-artist neighbours: {same}");
    }
}
