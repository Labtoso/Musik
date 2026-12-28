// Devices of the same account, like Spotify Connect: each open app reports what it plays, the others see it,
// control it (play, pause, skip, seek, volume, queue) and move the music over. Kept in memory only; a device that
// stops reporting disappears after a short while. Commands and changes reach the other apps at once through a
// long poll (/presence/wait), so a tap on the computer acts on the phone without waiting for the next heartbeat.
use crate::api::{body_json, ApiError, Auth, St, R};
use crate::db::now_ms;
use axum::extract::{Path, Request};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;

const STALE_MS: i64 = 45_000;
/// How long a wait call stays open without news (below the usual proxy timeouts of 60 s).
const WAIT_MS: u64 = 25_000;
/// Songs a "load" or "queue" command may carry.
const MAX_ITEMS: usize = 100;
/// Serialised size of one command.
const MAX_CMD_BYTES: usize = 96 * 1024;
/// Serialised size of the song (with its next songs) in one heartbeat.
const MAX_TRACK_BYTES: usize = 48 * 1024;
const MAX_DEVICES: usize = 20;
const MAX_CMDS: usize = 10;
/// Open long polls per account (a few per device, for reconnects that overlap).
const MAX_WAITS: usize = 2 * MAX_DEVICES;

#[derive(Default)]
struct Dev {
    info: Value,
    seen: i64,
    /// counter value of this device's last change, so a wait call only wakes for the changes of the others
    ver: u64,
    cmds: Vec<Value>,
}

#[derive(Default)]
struct Acc {
    devs: HashMap<String, Dev>,
    notify: Arc<Notify>,
}

fn map() -> &'static Mutex<HashMap<i64, Acc>> {
    static M: OnceLock<Mutex<HashMap<i64, Acc>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn next_ver() -> u64 {
    static V: AtomicU64 = AtomicU64::new(1);
    V.fetch_add(1, Ordering::Relaxed) + 1
}

pub fn routes() -> Router<St> {
    Router::new()
        .route("/presence", post(report))
        .route("/presence/wait", post(wait))
        .route("/presence/{dev}/cmd", post(command))
}

fn clean(s: &str, n: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(n).collect()
}

/// At most once a minute: drop stale devices and empty entries of every account,
/// also of accounts whose devices stopped reporting.
fn sweep(all: &mut HashMap<i64, Acc>, now: i64) {
    static SWEPT: AtomicI64 = AtomicI64::new(0);
    if now - SWEPT.load(Ordering::Relaxed) <= 60_000 {
        return;
    }
    SWEPT.store(now, Ordering::Relaxed);
    for acc in all.values_mut() {
        acc.devs.retain(|_, d| now - d.seen < STALE_MS);
    }
    // an account with someone still waiting keeps its entry, so the waiter's Notify stays the one in the map
    all.retain(|_, acc| !acc.devs.is_empty() || Arc::strong_count(&acc.notify) > 1);
}

/// The other devices of the account as the apps see them, the newest change of those and the commands for `dev`.
fn answer(acc: &mut Acc, dev: &str, now: i64) -> Value {
    acc.devs.retain(|_, d| now - d.seen < STALE_MS);
    let cmds = acc.devs.get_mut(dev).map(|d| std::mem::take(&mut d.cmds)).unwrap_or_default();
    let mut ver = 0;
    let others: Vec<Value> = acc
        .devs
        .iter()
        .filter(|(k, d)| k.as_str() != dev && d.info.is_object())
        .map(|(k, d)| {
            ver = ver.max(d.ver);
            let mut v = d.info.clone();
            v["device"] = json!(k);
            v
        })
        .collect();
    // rises with every answer and is handed out under the map lock, so an app can drop answers that overtook each other;
    // it starts from the clock, so after a server restart the numbers keep rising for apps that are still open
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let floor = u64::try_from(now).unwrap_or(0).saturating_mul(1000);
    let prev = SEQ
        .fetch_update(std::sync::atomic::Ordering::Relaxed, std::sync::atomic::Ordering::Relaxed, |p| Some((p + 1).max(floor)))
        .unwrap_or(0);
    let seq = (prev + 1).max(floor);
    json!({ "devices": others, "commands": cmds, "v": ver, "now": now, "seq": seq })
}

/// Heartbeat: { device, name, kind, playing, position, duration, volume, shuffle, repeat, display, viz, track: {..., next: [...]} }.
/// Answers with the other devices of this account and the commands waiting for this one.
async fn report(Auth(u, _): Auth, req: Request) -> R {
    let b: Value = body_json(req).await?;
    let dev = clean(b["device"].as_str().unwrap_or(""), 64);
    let now = now_ms();
    let mut all = map().lock().unwrap_or_else(|e| e.into_inner());
    sweep(&mut all, now);
    let acc = all.entry(u.id).or_default();
    acc.devs.retain(|_, d| now - d.seen < STALE_MS);
    if !dev.is_empty() && (acc.devs.len() < MAX_DEVICES || acc.devs.contains_key(&dev)) {
        let repeat = repeat_mode(&b["repeat"]);
        let info = json!({
            "name": clean(b["name"].as_str().unwrap_or("?"), 60),
            "kind": clean(b["kind"].as_str().unwrap_or("web"), 16),
            "playing": b["playing"].as_bool().unwrap_or(false),
            "position": b["position"].as_f64().unwrap_or(0.0).max(0.0),
            "duration": b["duration"].as_f64().unwrap_or(0.0).max(0.0),
            "volume": b["volume"].as_f64().unwrap_or(1.0).clamp(0.0, 1.0),
            "shuffle": b["shuffle"].as_bool().unwrap_or(false),
            "repeat": repeat,
            "track": track_of(&b["track"]),
            // a big screen used as a speaker (Echo Show, TV): the others may pick what it shows
            "display": b["display"].as_bool().unwrap_or(false),
            "viz": viz_mode(&b["viz"]),
            "at": now,
        });
        let d = acc.devs.entry(dev.clone()).or_default();
        d.info = info;
        d.seen = now;
        d.ver = next_ver();
        acc.notify.notify_waiters();
    }
    Ok(Json(answer(acc, &dev, now)))
}

/// Long poll: { device, v } returns at once when another device changed after `v` or a command waits for this
/// one, else as soon as that happens (at most after WAIT_MS). Keeps the device alive while it waits.
async fn wait(Auth(u, _): Auth, req: Request) -> R {
    let b: Value = body_json(req).await?;
    let dev = clean(b["device"].as_str().unwrap_or(""), 64);
    let since = b["v"].as_u64().unwrap_or(0);
    let known = b["n"].as_u64();
    // the body is not needed while waiting: free it now
    drop(b);
    if dev.is_empty() {
        return Err(ApiError::new(400, "device"));
    }
    let notify = {
        let now = now_ms();
        let mut all = map().lock().unwrap_or_else(|e| e.into_inner());
        sweep(&mut all, now);
        let acc = all.entry(u.id).or_default();
        // expired devices go first, so a late wait does not bring one back with its old commands
        acc.devs.retain(|_, d| now - d.seen < STALE_MS);
        // a device that never reported yet (or was dropped) is not created here: it reports first
        if let Some(d) = acc.devs.get_mut(&dev) {
            d.seen = now;
        }
        // every open wait holds a clone: an account gets a bounded number of them at a time
        if Arc::strong_count(&acc.notify) > MAX_WAITS {
            return Err(ApiError::new(429, "busy"));
        }
        acc.notify.clone()
    };
    let ready = |acc: &Acc| {
        acc.devs.get(&dev).is_some_and(|d| !d.cmds.is_empty())
            || acc.devs.iter().any(|(k, d)| *k != dev && d.ver > since)
            || known.is_some_and(|n| n != acc.devs.keys().filter(|k| **k != dev).count() as u64)
    };
    let deadline = tokio::time::Instant::now() + Duration::from_millis(WAIT_MS);
    loop {
        // armed before looking, so a change between the look and the wait is not missed
        let note = notify.notified();
        tokio::pin!(note);
        note.as_mut().enable();
        {
            let now = now_ms();
            let mut all = map().lock().unwrap_or_else(|e| e.into_inner());
            let acc = all.entry(u.id).or_default();
            acc.devs.retain(|_, d| now - d.seen < STALE_MS);
            if ready(acc) || tokio::time::Instant::now() >= deadline {
                if let Some(d) = acc.devs.get_mut(&dev) {
                    d.seen = now;
                }
                return Ok(Json(answer(acc, &dev, now)));
            }
        }
        if tokio::time::timeout_at(deadline, note).await.is_err() {
            continue; // deadline: the next turn answers with what there is
        }
    }
}

/// The song a heartbeat reports, at most MAX_TRACK_BYTES: a list of next songs that is too long is dropped first,
/// then the song itself.
fn track_of(v: &Value) -> Value {
    if !v.is_object() {
        return Value::Null;
    }
    let mut t = v.clone();
    if t.to_string().len() > MAX_TRACK_BYTES {
        if let Some(o) = t.as_object_mut() {
            o.remove("next");
        }
    }
    if t.to_string().len() > MAX_TRACK_BYTES {
        return Value::Null;
    }
    t
}

/// "all" or "one", anything else counts as off.
fn repeat_mode(v: &Value) -> &'static str {
    match v.as_str() {
        Some("all") => "all",
        Some("one") => "one",
        _ => "off",
    }
}

/// What a display device shows while it plays: one of the app's visualizers or the room, anything else counts as off.
/// Older apps still send "bars" and "wave": they map to the styles that replaced them.
fn viz_mode(v: &Value) -> &'static str {
    match v.as_str() {
        Some("ring") => "ring",
        Some("aura" | "wave") => "aura",
        Some("horizon" | "bars") => "horizon",
        Some("room") => "room",
        _ => "off",
    }
}

/// Checks a list of songs sent along with a command: objects only, at most MAX_ITEMS.
fn items(v: &Value) -> Option<Vec<Value>> {
    let list = v.as_array()?;
    let out: Vec<Value> = list.iter().filter(|x| x.is_object()).take(MAX_ITEMS).cloned().collect();
    (!out.is_empty()).then_some(out)
}

/// One command in the form the target app runs it, or None when it is not one the apps know.
fn parse_cmd(b: &Value, now: i64) -> Option<Value> {
    let cmd = b["cmd"].as_str()?;
    let num = |k: &str| b[k].as_f64().filter(|x| x.is_finite());
    let c = match cmd {
        "pause" | "play" | "next" | "prev" | "clearq" => json!({ "cmd": cmd }),
        "seek" => json!({ "cmd": cmd, "pos": num("pos")?.max(0.0) }),
        "volume" => json!({ "cmd": cmd, "vol": num("vol")?.clamp(0.0, 1.0) }),
        "shuffle" => json!({ "cmd": cmd, "on": b["on"].as_bool()? }),
        "viz" => json!({ "cmd": cmd, "mode": match viz_mode(&b["mode"]) { "off" if b["mode"] != "off" => return None, m => m } }),
        "repeat" => json!({ "cmd": cmd, "mode": match b["mode"].as_str()? { m @ ("off" | "all" | "one") => m, _ => return None } }),
        // a song further down the queue of the target: 1 = the next one
        "jump" | "qremove" => json!({ "cmd": cmd, "ahead": b["ahead"].as_u64().filter(|n| (1..=1000).contains(n))? }),
        "queue" => json!({ "cmd": cmd, "items": items(&b["items"])?, "next": b["next"].as_bool().unwrap_or(false) }),
        // move the music to the target: songs, where to start, the spot in the song, play or stay paused
        "load" => {
            let list = items(&b["items"])?;
            let index = b["index"].as_u64().unwrap_or(0).min(list.len() as u64 - 1);
            json!({
                "cmd": cmd,
                "items": list,
                "index": index,
                "pos": num("pos").unwrap_or(0.0).max(0.0),
                "playing": b["playing"].as_bool().unwrap_or(true),
                "shuffle": b["shuffle"].as_bool().unwrap_or(false),
                "repeat": repeat_mode(&b["repeat"]),
                "volume": num("volume").map(|v| v.clamp(0.0, 1.0)),
            })
        }
        _ => return None,
    };
    let mut c = c;
    c["at"] = json!(now);
    (c.to_string().len() <= MAX_CMD_BYTES).then_some(c)
}

/// Sends a command to another device of the same account (see parse_cmd).
async fn command(Auth(u, _): Auth, Path(dev): Path<String>, req: Request) -> R {
    let b: Value = body_json(req).await?;
    let now = now_ms();
    let Some(c) = parse_cmd(&b, now) else {
        return Ok(Json(json!({ "ok": false })));
    };
    let mut all = map().lock().unwrap_or_else(|e| e.into_inner());
    let ok = match all.get_mut(&u.id) {
        Some(acc) => {
            // a device that stopped reporting would never pick the command up
            if acc.devs.get(&dev).is_some_and(|d| now - d.seen >= STALE_MS) {
                acc.devs.remove(&dev);
            }
            match acc.devs.get_mut(&dev) {
                Some(d) => {
                    // a new song list replaces the one that was still waiting: only the last tap counts
                    if c["cmd"] == "load" {
                        d.cmds.retain(|x| x["cmd"] != "load");
                    }
                    if d.cmds.len() >= MAX_CMDS {
                        return Ok(Json(json!({ "ok": false })));
                    }
                    d.cmds.push(c);
                    acc.notify.notify_waiters();
                    true
                }
                None => false,
            }
        }
        None => false,
    };
    Ok(Json(json!({ "ok": ok })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_are_checked() {
        assert!(parse_cmd(&json!({ "cmd": "pause" }), 1).is_some());
        assert!(parse_cmd(&json!({ "cmd": "rm -rf" }), 1).is_none());
        assert!(parse_cmd(&json!({ "cmd": "seek" }), 1).is_none());
        assert_eq!(parse_cmd(&json!({ "cmd": "volume", "vol": 4 }), 1).unwrap()["vol"], 1.0);
        assert!(parse_cmd(&json!({ "cmd": "jump", "ahead": 0 }), 1).is_none());
        assert!(parse_cmd(&json!({ "cmd": "load", "items": [] }), 1).is_none());
        let l = parse_cmd(&json!({ "cmd": "load", "items": [{ "id": 1 }, 3], "index": 9 }), 1).unwrap();
        assert_eq!(l["items"].as_array().unwrap().len(), 1);
        assert_eq!(l["index"], 0);
        let big: Vec<Value> = (0..500).map(|i| json!({ "id": i })).collect();
        assert_eq!(parse_cmd(&json!({ "cmd": "queue", "items": big }), 1).unwrap()["items"].as_array().unwrap().len(), MAX_ITEMS);
        let long = "x".repeat(MAX_TRACK_BYTES);
        assert!(track_of(&json!({ "id": 1, "next": [{ "title": long }] }))["next"].is_null());
        assert!(track_of(&json!({ "id": 1, "title": long })).is_null());
        assert_eq!(track_of(&json!({ "id": 1 }))["id"], 1);
        assert_eq!(parse_cmd(&json!({ "cmd": "viz", "mode": "room" }), 1).unwrap()["mode"], "room");
        assert!(parse_cmd(&json!({ "cmd": "viz", "mode": "<script>" }), 1).is_none());
        assert_eq!(viz_mode(&json!("ring")), "ring");
        assert_eq!(viz_mode(&json!(5)), "off");
        assert_eq!(viz_mode(&json!("bars")), "horizon");
        assert_eq!(parse_cmd(&json!({ "cmd": "viz", "mode": "wave" }), 1).unwrap()["mode"], "aura");
        assert_eq!(parse_cmd(&json!({ "cmd": "viz", "mode": "off" }), 1).unwrap()["mode"], "off");
    }
}
