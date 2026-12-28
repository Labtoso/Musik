//! Discord Rich Presence over Discord's local IPC (named pipe on Windows, unix socket on Linux).
//! Shows the song that plays ("Listening to Streyn") with a button to the download page.
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

/// How long Discord may take to answer before the connection counts as broken.
const ANSWER: Duration = Duration::from_secs(3);

#[cfg(windows)]
type Pipe = std::fs::File;
#[cfg(unix)]
type Pipe = std::os::unix::net::UnixStream;

struct Conn {
    pipe: Pipe,
    client: String,
}

/// Set once a Discord refused the link fields on the status pictures (older clients).
static NO_ASSET_LINKS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static CONN: Mutex<Option<Conn>> = Mutex::new(None);

#[cfg(windows)]
fn open_pipe() -> Option<Pipe> {
    (0..10).find_map(|i| std::fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{i}")).ok())
}
#[cfg(unix)]
fn open_pipe() -> Option<Pipe> {
    let mut bases = vec![];
    for k in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
        if let Ok(v) = std::env::var(k) {
            bases.push(v);
        }
    }
    bases.push("/tmp".into());
    for b in bases {
        for sub in ["", "app/com.discordapp.Discord/", "snap.discord/", ".flatpak/dev.vencord.Vesktop/xdg-run/"] {
            for i in 0..10 {
                if let Ok(s) = std::os::unix::net::UnixStream::connect(format!("{b}/{sub}discord-ipc-{i}")) {
                    let _ = s.set_read_timeout(Some(ANSWER));
                    let _ = s.set_write_timeout(Some(ANSWER));
                    return Some(s);
                }
            }
        }
    }
    None
}

/// Waits until `n` bytes can be read from the pipe, at most [`ANSWER`], so a Discord that does not
/// answer never blocks the worker. Only Streyn's own pipe handle is looked at.
#[cfg(windows)]
fn wait_readable(p: &Pipe, n: usize) -> std::io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Pipes::PeekNamedPipe;
    let end = std::time::Instant::now() + ANSWER;
    loop {
        let mut avail = 0u32;
        // SAFETY: the handle belongs to the open pipe `p`, borrowed for the call; no buffer is passed
        // (null, size 0) and `avail` is a valid out pointer; the other out pointers may be null.
        let ok = unsafe { PeekNamedPipe(p.as_raw_handle() as _, std::ptr::null_mut(), 0, std::ptr::null_mut(), &mut avail, std::ptr::null_mut()) };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        if avail as usize >= n {
            return Ok(());
        }
        if std::time::Instant::now() >= end {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
#[cfg(unix)]
fn wait_readable(_: &Pipe, _: usize) -> std::io::Result<()> {
    // the socket has its own read timeout
    Ok(())
}

fn send(p: &mut Pipe, op: u32, body: &Value) -> std::io::Result<Value> {
    let data = body.to_string().into_bytes();
    let mut frame = Vec::with_capacity(8 + data.len());
    frame.extend_from_slice(&op.to_le_bytes());
    frame.extend_from_slice(&(data.len() as u32).to_le_bytes());
    frame.extend_from_slice(&data);
    p.write_all(&frame)?;
    p.flush()?;
    let mut head = [0u8; 8];
    wait_readable(p, head.len())?;
    p.read_exact(&mut head)?;
    let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
    if len > 1 << 20 {
        // not a Discord answer; reading only a part of it would leave the rest for the next one
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut buf = vec![0u8; len];
    wait_readable(p, len)?;
    p.read_exact(&mut buf)?;
    Ok(serde_json::from_slice(&buf).unwrap_or(Value::Null))
}

fn connect(client: &str) -> Option<Conn> {
    let mut pipe = open_pipe()?;
    let r = send(&mut pipe, 0, &json!({ "v": 1, "client_id": client })).ok()?;
    if r["evt"] != "READY" {
        return None;
    }
    Some(Conn { pipe, client: client.to_string() })
}

/// `msg`: { client, clear } or { client, title, artist, album, cover, start, end, url, label }.
/// Returns at once: one worker thread talks to Discord, and of the messages waiting only the newest is sent.
pub fn update(msg: &str) {
    static TX: OnceLock<Mutex<mpsc::Sender<String>>> = OnceLock::new();
    let tx = TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            while let Ok(mut m) = rx.recv() {
                while let Ok(newer) = rx.try_recv() {
                    m = newer;
                }
                apply(&m);
            }
        });
        Mutex::new(tx)
    });
    let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(msg.to_string());
}

fn apply(msg: &str) {
    let m: Value = serde_json::from_str(msg).unwrap_or(Value::Null);
    let client = m["client"].as_str().unwrap_or("").trim().to_string();
    let mut g = CONN.lock().unwrap_or_else(|e| e.into_inner());
    if client.is_empty() || !client.chars().all(|c| c.is_ascii_digit()) {
        *g = None;
        return;
    }
    if g.as_ref().map(|c| c.client != client).unwrap_or(true) {
        *g = connect(&client);
    }
    let activity = if m["clear"].as_bool().unwrap_or(false) {
        Value::Null
    } else {
        let cut = |s: &str, n: usize| -> String {
            let t: String = s.chars().take(n).collect();
            if t.chars().count() < 2 { format!("{t}  ") } else { t }
        };
        let mut a = json!({
            "type": 2,
            "details": cut(m["title"].as_str().unwrap_or("Streyn"), 128),
            "assets": { "large_image": m["cover"].as_str().filter(|u| u.starts_with("https://")).unwrap_or("streyn"), "large_text": cut(m["album"].as_str().unwrap_or("Streyn"), 128) },
        });
        // Streyn's logo small on the cover, like other music apps show theirs
        if a["assets"]["large_image"].as_str().map(|u| !u.ends_with("/icon-512.png")).unwrap_or(false) {
            a["assets"]["small_image"] = json!("https://musik.labtoso.de/icon-512.png");
            a["assets"]["small_text"] = json!("Streyn");
        }
        // the button is optional (settings): only an https link gets one
        if let Some(url) = m["url"].as_str().filter(|u| u.starts_with("https://")) {
            a["buttons"] = json!([{ "label": cut(m["label"].as_str().unwrap_or("Download Streyn"), 32), "url": url }]);
            // Discord never shows a user their own buttons, so the logo (or the cover when there is
            // no logo) links to the page as well: that link is visible and clickable for the user too
            if NO_ASSET_LINKS.load(std::sync::atomic::Ordering::Relaxed) {
                // this Discord refused the links on the pictures once: the button alone then
            } else if a["assets"]["small_image"].is_string() {
                a["assets"]["small_url"] = json!(url);
                a["assets"]["small_text"] = json!(cut(&format!("Streyn · {}", url.trim_start_matches("https://").trim_end_matches('/')), 128));
            } else {
                a["assets"]["large_url"] = json!(url);
            }
        }
        // an empty or one-letter text makes Discord refuse the whole status
        let artist = m["artist"].as_str().unwrap_or("").trim();
        if artist.chars().count() >= 2 {
            a["state"] = json!(cut(artist, 128));
        }
        // with an unknown length only the time since the start is shown
        match (m["start"].as_i64(), m["end"].as_i64()) {
            (Some(s), Some(e)) if e > s => a["timestamps"] = json!({ "start": s, "end": e }),
            (Some(s), _) => a["timestamps"] = json!({ "start": s }),
            _ => {}
        }
        a
    };
    let body = json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": activity }, "nonce": format!("{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)) });
    // Discord not running: nothing to show it, and no second round of connection attempts
    let Some(c) = g.as_mut() else { return };
    let r = match send(&mut c.pipe, 1, &body) {
        Ok(r) => Some(r),
        Err(_) => {
            // Discord was restarted: connect again once
            *g = connect(&client);
            match g.as_mut().map(|c| send(&mut c.pipe, 1, &body)) {
                Some(Ok(r)) => Some(r),
                _ => {
                    *g = None;
                    None
                }
            }
        }
    };
    // a refused status (picture, button) would otherwise fail without a trace
    if let Some(r) = r.filter(|r| r["evt"] == "ERROR") {
        eprintln!("discord: status refused: {}", r["data"]["message"].as_str().unwrap_or("unknown"));
        // an older Discord that does not know the link fields on the pictures: once more without them
        let mut body = body;
        let assets = &mut body["args"]["activity"]["assets"];
        if let Some(o) = assets.as_object_mut() {
            let had_small = o.remove("small_url").is_some();
            let had_large = o.remove("large_url").is_some();
            if had_small || had_large {
                if let Some(c) = g.as_mut() {
                    if let Ok(r) = send(&mut c.pipe, 1, &body) {
                        if r["evt"] == "ERROR" {
                            eprintln!("discord: status refused again: {}", r["data"]["message"].as_str().unwrap_or("unknown"));
                        } else {
                            // the links were the reason: leave them out from now on instead of a refused try each time
                            NO_ASSET_LINKS.store(true, std::sync::atomic::Ordering::Relaxed);
                        }
                    }
                }
            }
        }
    }
}
