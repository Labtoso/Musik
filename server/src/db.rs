use rusqlite::Connection;
use std::path::Path;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  admin INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  last_used INTEGER NOT NULL,
  client TEXT
);
CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  album_artist TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '',
  year INTEGER,
  track_no INTEGER,
  disc_no INTEGER,
  duration REAL NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  has_cover INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tracks_artist ON tracks(artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS tracks_album ON tracks(album COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS likes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, track_id)
);
CREATE TABLE IF NOT EXISTS plays (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  played REAL NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  kind TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plays_user_ts ON plays(user_id, ts);
CREATE INDEX IF NOT EXISTS plays_track ON plays(track_id);
-- plays from before an algorithm reset: the suggestions forget them, the yearly look backs keep them
CREATE TABLE IF NOT EXISTS plays_archive (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  played REAL NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  kind TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plays_archive_user_ts ON plays_archive(user_id, ts);
CREATE INDEX IF NOT EXISTS plays_archive_track ON plays_archive(track_id);
DROP VIEW IF EXISTS all_plays;
CREATE VIEW all_plays AS
  SELECT user_id, track_id, ts, played, duration, kind FROM plays
  UNION ALL SELECT user_id, track_id, ts, played, duration, kind FROM plays_archive;
CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  PRIMARY KEY (playlist_id, pos)
);
"#;

pub fn open(data_dir: Option<&Path>) -> rusqlite::Result<Connection> {
    let conn = match data_dir {
        Some(d) => {
            std::fs::create_dir_all(d).ok();
            // the file was called musik.db before the app was renamed
            let mut db = d.join("streyn.db");
            if !db.exists() && d.join("musik.db").exists() && d.join("streyn.db-wal").exists() {
                // a WAL left over from a move that could not be undone: musik.db must not be
                // opened without it, so stop until the files are put back by hand
                let wal = d.join("streyn.db-wal");
                eprintln!("{} exists without streyn.db; move it back to musik.db-wal before starting", wal.display());
                return Err(rusqlite::Error::InvalidPath(wal));
            }
            if !db.exists() && d.join("musik.db").exists() {
                // side files first, the main file last; on any failure undo and keep using musik.db,
                // so a half-moved database (main file without its WAL) is never opened
                let mut moved: Vec<&str> = Vec::new();
                let mut ok = true;
                for ext in ["-wal", "-shm", ""] {
                    let (from, to) = (d.join(format!("musik.db{ext}")), d.join(format!("streyn.db{ext}")));
                    if !from.exists() {
                        continue;
                    }
                    match std::fs::rename(&from, &to) {
                        Ok(()) => moved.push(ext),
                        Err(e) => {
                            eprintln!("could not rename {} to {}: {e}", from.display(), to.display());
                            ok = false;
                            break;
                        }
                    }
                }
                if !ok {
                    for ext in moved {
                        let (from, to) = (d.join(format!("streyn.db{ext}")), d.join(format!("musik.db{ext}")));
                        if let Err(e) = std::fs::rename(&from, &to) {
                            // musik.db without its WAL must not be opened: stop instead.
                            eprintln!("could not move {} back to {}: {e}", from.display(), to.display());
                            return Err(rusqlite::Error::InvalidPath(to));
                        }
                    }
                    db = d.join("musik.db");
                }
            }
            Connection::open(db)?
        }
        None => Connection::open_in_memory()?,
    };
    // NORMAL is crash safe in WAL mode (a power cut can only lose the last commits, never corrupt);
    // a 16 MB page cache and temp tables in memory keep the one shared connection fast. No mmap:
    // a database on a network share would crash the process on a read error instead of failing a query.
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;",
    )?;
    // hot queries are prepared once and kept (prepare_cached)
    conn.set_prepared_statement_cache_capacity(128);
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(crate::ext::SCHEMA)?;
    conn.execute_batch(crate::offline::SCHEMA)?;
    // copies that were running when the process ended will not finish any more
    conn.execute("UPDATE offline_sets SET state = 'error' WHERE state = 'loading'", [])?;
    conn.execute_batch(crate::taste::SCHEMA)?;
    conn.execute_batch(crate::sptaste::SCHEMA)?;
    conn.execute_batch(crate::invite::SCHEMA)?;
    conn.execute_batch(crate::podcast::SCHEMA)?;
    // columns added later: only added when missing, and a failing ALTER stops the start
    add_column(&conn, "imports", "meta", "ALTER TABLE imports ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'")?;
    add_column(&conn, "imports", "kept", "ALTER TABLE imports ADD COLUMN kept INTEGER NOT NULL DEFAULT 0")?;
    add_column(&conn, "playlists", "description", "ALTER TABLE playlists ADD COLUMN description TEXT NOT NULL DEFAULT ''")?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS playlist_members (
           playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
           user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           added INTEGER NOT NULL,
           PRIMARY KEY (playlist_id, user_id));",
    )?;
    // 'edit' = contributor (adds and removes songs), 'listen' = listener (only listens)
    add_column(&conn, "playlist_members", "role", "ALTER TABLE playlist_members ADD COLUMN role TEXT NOT NULL DEFAULT 'edit'")?;
    // the remembered YouTube matches are looked up again only when the matching rules change, not on
    // every update: a fresh lookup of every song made each first play after an update slow
    conn.execute_batch("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);")?;
    let rules = crate::yt::match_version();
    let seen: Option<String> = conn.query_row("SELECT v FROM kv WHERE k = 'match'", [], |r| r.get(0)).ok();
    // no key yet: matches from 1.40 on were made by the same rules and stay, older ones are looked up again
    let recent = || {
        let v: Option<String> = conn.query_row("SELECT v FROM kv WHERE k = 'version'", [], |r| r.get(0)).ok();
        let mut p = v.as_deref().unwrap_or("").split('.').map(|n| n.parse::<u32>().unwrap_or(0));
        (p.next().unwrap_or(0), p.next().unwrap_or(0)) >= (1, 40)
    };
    if seen.as_deref() != Some(rules) && (seen.is_some() || !recent()) {
        conn.execute("DELETE FROM yt_find", [])?;
    }
    // lookups that had no index: deleting a song (scan, delete) cascades into likes, playlists and
    // imports, the artist page asks by album artist, shared playlists by member
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS likes_track ON likes(track_id);
         CREATE INDEX IF NOT EXISTS playlist_tracks_track ON playlist_tracks(track_id);
         CREATE INDEX IF NOT EXISTS import_items_track ON import_items(track_id) WHERE track_id IS NOT NULL;
         CREATE INDEX IF NOT EXISTS playlist_members_user ON playlist_members(user_id);
         CREATE INDEX IF NOT EXISTS playlists_user ON playlists(user_id);
         CREATE INDEX IF NOT EXISTS tokens_user ON tokens(user_id);
         CREATE INDEX IF NOT EXISTS tracks_album_artist ON tracks(album_artist COLLATE NOCASE);",
    )?;
    // counters that move with every change of the song index (lib_gen) and of what the taste
    // snapshot reads (taste_gen): lists built from them are kept until they move
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS lib_gen (id INTEGER PRIMARY KEY, n INTEGER NOT NULL);
         INSERT OR IGNORE INTO lib_gen (id, n) VALUES (1, 0);
         CREATE TABLE IF NOT EXISTS taste_gen (id INTEGER PRIMARY KEY, n INTEGER NOT NULL);
         INSERT OR IGNORE INTO taste_gen (id, n) VALUES (1, 0);
         CREATE TABLE IF NOT EXISTS excl_gen (id INTEGER PRIMARY KEY, n INTEGER NOT NULL);
         INSERT OR IGNORE INTO excl_gen (id, n) VALUES (1, 0);",
    )?;
    install_triggers(&conn)?;
    // which open database this is, for caches kept for the whole process (never stored in the file)
    static NEXT_ID: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1);
    conn.execute_batch("CREATE TEMP TABLE IF NOT EXISTS conn_id (v INTEGER NOT NULL); DELETE FROM temp.conn_id;")?;
    conn.execute("INSERT INTO temp.conn_id (v) VALUES (?)", [NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)])?;
    conn.execute("INSERT INTO kv (k, v) VALUES ('match', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [rules])?;
    conn.execute("INSERT INTO kv (k, v) VALUES ('version', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [crate::api::VERSION])?;
    // query planner statistics, refreshed only for tables that changed a lot (cheap when nothing did)
    conn.execute_batch("PRAGMA analysis_limit = 400; PRAGMA optimize = 0x10002;")?;
    Ok(conn)
}

/// Bump this whenever a trigger below changes: the triggers are then dropped and made again.
/// (Older versions only ever add missing ones with IF NOT EXISTS, so going back is harmless.)
const TRIGGERS_VERSION: &str = "3";
/// Tables the taste snapshot (recommend::ctx) reads besides `tracks`.
const TASTE_TABLES: [&str; 9] = ["plays", "likes", "ext_likes", "user_settings", "playlists", "playlist_tracks", "playlist_members", "imports", "import_items"];

fn triggers() -> Vec<(String, String)> {
    let mut t = vec![
        // SQLite can give a deleted row's id to the next new row: links and offline copies that
        // point at a deleted song or playlist go with it, so they never show the new one.
        (
            "track_gone".to_string(),
            "AFTER DELETE ON tracks BEGIN
               DELETE FROM shares WHERE kind = 'track' AND CAST(ref AS INTEGER) = OLD.id;
             END"
            .to_string(),
        ),
        (
            "playlist_gone".to_string(),
            "AFTER DELETE ON playlists BEGIN
               DELETE FROM shares WHERE kind IN ('playlist','collab','listener') AND CAST(ref AS INTEGER) = OLD.id;
               UPDATE offline_sets SET local_id = NULL WHERE local_id = OLD.id;
             END"
            .to_string(),
        ),
    ];
    for (op, name) in [("INSERT", "ins"), ("UPDATE", "upd"), ("DELETE", "del")] {
        t.push((format!("lib_gen_{name}"), format!("AFTER {op} ON tracks BEGIN UPDATE lib_gen SET n = n + 1 WHERE id = 1; END")));
        for table in TASTE_TABLES {
            // everything but plays can change what a user left out of the taste profile (excl_gen)
            let excl = if table == "plays" { "" } else { " UPDATE excl_gen SET n = n + 1 WHERE id = 1;" };
            t.push((format!("taste_gen_{table}_{name}"), format!("AFTER {op} ON {table} BEGIN UPDATE taste_gen SET n = n + 1 WHERE id = 1;{excl} END")));
        }
    }
    t
}

/// Makes the triggers; when they were made by another version of the list, drops and makes them again.
fn install_triggers(conn: &Connection) -> rusqlite::Result<()> {
    let seen: Option<String> = conn.query_row("SELECT v FROM kv WHERE k = 'triggers'", [], |r| r.get(0)).ok();
    let tx = conn.unchecked_transaction()?;
    let list = triggers();
    if seen.as_deref() != Some(TRIGGERS_VERSION) {
        for (name, _) in &list {
            tx.execute_batch(&format!("DROP TRIGGER IF EXISTS {name};"))?;
        }
    }
    for (name, body) in &list {
        tx.execute_batch(&format!("CREATE TRIGGER IF NOT EXISTS {name} {body};"))?;
    }
    tx.execute("INSERT INTO kv (k, v) VALUES ('triggers', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [TRIGGERS_VERSION])?;
    tx.commit()
}

/// (which open database, song index counter): moves whenever a song is added, changed or removed.
/// Caches kept for the whole process key on it, so two databases never share an entry.
pub fn lib_key(conn: &Connection) -> Option<(i64, i64)> {
    conn.prepare_cached("SELECT (SELECT v FROM temp.conn_id), n FROM lib_gen WHERE id = 1")
        .and_then(|mut s| s.query_row([], |r| Ok((r.get(0)?, r.get(1)?))))
        .ok()
}

/// (which open database, song index counter, counter of settings/likes/playlists/imports, not plays):
/// what a user left out of the taste profile can only change when it moves.
pub fn excl_key(conn: &Connection) -> Option<(i64, i64, i64)> {
    conn.prepare_cached("SELECT (SELECT v FROM temp.conn_id), (SELECT n FROM lib_gen WHERE id = 1), n FROM excl_gen WHERE id = 1")
        .and_then(|mut s| s.query_row([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))))
        .ok()
}

/// (song index counter, counter of the other tables the taste snapshot reads).
pub fn taste_key(conn: &Connection) -> Option<(i64, i64)> {
    conn.prepare_cached("SELECT (SELECT n FROM lib_gen WHERE id = 1), n FROM taste_gen WHERE id = 1")
        .and_then(|mut s| s.query_row([], |r| Ok((r.get(0)?, r.get(1)?))))
        .ok()
}

/// Runs the fixed `alter` statement once, when `table` has no column `col` yet.
fn add_column(conn: &Connection, table: &str, col: &str, alter: &str) -> rusqlite::Result<()> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?",
        [table, col],
        |r| r.get(0),
    )?;
    if n == 0 {
        conn.execute(alter, [])?;
    }
    Ok(())
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    /// Changed triggers replace the old ones once; caches see which database they came from;
    /// the taste counter moves with plays but not with sign-in bookkeeping.
    #[test]
    fn triggers_follow_their_version() {
        let dir = std::env::temp_dir().join(format!("streyn-db-trig-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        let c = super::open(Some(&dir)).unwrap();
        // a trigger made by an older list (as an older binary would have left it)
        c.execute_batch("DROP TRIGGER lib_gen_ins; CREATE TRIGGER lib_gen_ins AFTER INSERT ON tracks BEGIN SELECT 1; END; UPDATE kv SET v = '1' WHERE k = 'triggers';").unwrap();
        drop(c);
        let c = super::open(Some(&dir)).unwrap();
        let sql: String = c.query_row("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'lib_gen_ins'", [], |r| r.get(0)).unwrap();
        assert!(sql.contains("lib_gen"), "{sql}");
        let before = super::lib_key(&c).unwrap();
        c.execute("INSERT INTO tracks (path, title, added) VALUES ('/x', 'x', 0)", []).unwrap();
        assert_eq!(super::lib_key(&c).unwrap().1, before.1 + 1);
        // opening again with the same version keeps them (and works as often as it likes)
        drop(c);
        let c = super::open(Some(&dir)).unwrap();
        let other = super::open(None).unwrap();
        assert_ne!(super::lib_key(&c).unwrap().0, super::lib_key(&other).unwrap().0);
        let t0 = super::taste_key(&c).unwrap();
        c.execute("INSERT INTO users (name, pass_hash, created) VALUES ('a', 'x', 0)", []).unwrap();
        c.execute("INSERT INTO tokens (token, user_id, created, last_used) VALUES ('t', 1, 0, 0)", []).unwrap();
        c.execute("UPDATE tokens SET last_used = 5", []).unwrap();
        assert_eq!(super::taste_key(&c).unwrap(), t0);
        c.execute("INSERT INTO plays (user_id, track_id, ts, kind) VALUES (1, 1, 0, 'complete')", []).unwrap();
        assert_ne!(super::taste_key(&c).unwrap(), t0);
        drop(c);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Songs found on YouTube stay found over an update; only new matching rules look them up again.
    #[test]
    fn matches_survive_updates() {
        let dir = std::env::temp_dir().join(format!("streyn-db-test-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        let c = super::open(Some(&dir)).unwrap();
        c.execute("INSERT INTO yt_find (q, vid, found) VALUES ('s:a|b', 'abcdefghijk', 1)", []).unwrap();
        // the server starts again after an update (new VERSION, same rules)
        c.execute("UPDATE kv SET v = '0.0.1' WHERE k = 'version'", []).unwrap();
        drop(c);
        let c = super::open(Some(&dir)).unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM yt_find", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        // new matching rules: looked up again
        c.execute("UPDATE kv SET v = 'old' WHERE k = 'match'", []).unwrap();
        drop(c);
        let c = super::open(Some(&dir)).unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM yt_find", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        drop(c);
        std::fs::remove_dir_all(&dir).ok();
    }
}
