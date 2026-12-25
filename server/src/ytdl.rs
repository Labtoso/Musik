//! Plays YouTube songs the way the Msik bot does: yt-dlp finds the audio stream of the video and
//! the server passes it on to the app (with seeking). Songs fetched ahead (the next one, the
//! "preload" button) are kept whole in a size-limited cache on disk and play from there.
//!
//! yt-dlp is looked for in YTDLP_PATH, <data>/bin and the PATH, and downloaded from its GitHub
//! releases when missing. YouTube needs a JavaScript runtime for its player code: deno, node or bun
//! from the PATH, otherwise deno is downloaded next to yt-dlp. Both are kept up to date.
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

struct Bins {
    ytdlp: Option<PathBuf>,
    js: Option<String>,
}
static BINS: OnceLock<Mutex<Bins>> = OnceLock::new();
static READY: OnceLock<()> = OnceLock::new();
static TMP: OnceLock<PathBuf> = OnceLock::new();
/// Whole songs fetched ahead (the "preload" button, the next song in the queue): they play from disk.
static CACHE: OnceLock<PathBuf> = OnceLock::new();
/// How much the song cache may use on disk; the oldest songs go first.
const CACHE_MAX: u64 = 3 * 1024 * 1024 * 1024;
/// On a phone or laptop (server on the device) the cache stays smaller.
const CACHE_MAX_LOCAL: u64 = 1024 * 1024 * 1024;
fn cache_max() -> u64 {
    if crate::local::enabled() {
        CACHE_MAX_LOCAL
    } else {
        CACHE_MAX
    }
}

#[derive(Clone)]
pub struct Stream {
    pub url: String,
    pub headers: Vec<(String, String)>,
    until: Instant,
    /// every audio format of the video: (bitrate, link), for the quality setting
    pub alts: Vec<(i64, String)>,
}

/// Default quality: the m4a every player can play. "low" saves data, "high" / "veryhigh" take the best there is.
pub fn is_default_q(q: &str) -> bool {
    !matches!(q, "low" | "high" | "veryhigh")
}
impl Stream {
    pub fn url_for(&self, q: &str) -> &str {
        let pick = match q {
            "low" => self.alts.iter().min_by_key(|a| a.0),
            "high" | "veryhigh" => self.alts.iter().max_by_key(|a| a.0),
            _ => None,
        };
        pick.map(|a| a.1.as_str()).unwrap_or(&self.url)
    }
}
static STREAMS: OnceLock<Mutex<HashMap<String, Stream>>> = OnceLock::new();

fn bins() -> &'static Mutex<Bins> {
    BINS.get_or_init(|| Mutex::new(Bins { ytdlp: None, js: None }))
}

fn on_path(cmd: &str) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ""] } else { &[""] };
    std::env::var_os("PATH").and_then(|p| {
        std::env::split_paths(&p).find_map(|d| exts.iter().map(|e| d.join(format!("{cmd}{e}"))).find(|f| f.is_file()))
    })
}

fn download(url: &str, to: &Path) -> Result<(), String> {
    let res = ureq::get(url).timeout(Duration::from_secs(300)).call().map_err(|e| e.to_string())?;
    if let Some(d) = to.parent() {
        std::fs::create_dir_all(d).ok();
    }
    // straight to disk, the server may have little memory
    let tmp = to.with_extension("part");
    let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    std::io::copy(&mut res.into_reader().take(400 << 20), &mut f).map_err(|e| e.to_string())?;
    drop(f);
    std::fs::rename(&tmp, to).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(to, std::fs::Permissions::from_mode(0o755)).ok();
    }
    Ok(())
}

#[cfg(not(windows))]
fn ytdlp_asset() -> &'static str {
    if cfg!(target_os = "macos") {
        "yt-dlp_macos"
    } else if cfg!(target_arch = "aarch64") {
        "yt-dlp_linux_aarch64"
    } else {
        "yt-dlp_linux"
    }
}

fn deno_asset() -> Option<&'static str> {
    if cfg!(windows) {
        Some("deno-x86_64-pc-windows-msvc.zip")
    } else if cfg!(target_os = "macos") {
        Some(if cfg!(target_arch = "aarch64") { "deno-aarch64-apple-darwin.zip" } else { "deno-x86_64-apple-darwin.zip" })
    } else if cfg!(target_arch = "aarch64") {
        Some("deno-aarch64-unknown-linux-gnu.zip")
    } else if cfg!(target_arch = "x86_64") {
        Some("deno-x86_64-unknown-linux-gnu.zip")
    } else {
        None
    }
}

/// Windows: yt-dlp's "onedir" build (yt-dlp_win.zip), unpacked once into <data>/bin/yt-dlp.
/// The single-file yt-dlp.exe is a PyInstaller bundle that unpacks a Python runtime (DLLs) into
/// %TEMP%\_MEI* and loads it from there on every run; the folder build loads its files from
/// where they were installed and writes nothing to %TEMP%. It cannot update itself (-U), so the
/// server compares the release tag at start and replaces the folder when a new release is out.
/// "https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26" -> "2026.10.26"
#[cfg_attr(not(windows), allow(dead_code))]
fn tag_from_location(loc: &str) -> Option<String> {
    let t = loc.split_once("/tag/")?.1.trim().trim_end_matches('/');
    (!t.is_empty() && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')).then(|| t.to_string())
}

#[cfg(windows)]
mod win_ytdlp {
    use super::*;

    const ZIP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_win.zip";
    const LATEST: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest";

    pub fn exe(bin: &Path) -> PathBuf {
        bin.join("yt-dlp").join("yt-dlp.exe")
    }

    /// Tag of the newest release, read from the redirect of the "latest" page (no API key needed).
    fn latest_tag() -> Option<String> {
        let agent = ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(20)).build();
        let r = agent.get(LATEST).call().ok()?;
        tag_from_location(r.header("location")?)
    }


    /// Installs or updates the folder. Returns the exe when one is there afterwards.
    pub fn ensure(bin: &Path) -> Option<PathBuf> {
        // the single-file build of earlier versions is no longer used
        std::fs::remove_file(bin.join("yt-dlp.exe")).ok();
        let dir = bin.join("yt-dlp");
        let have = std::fs::read_to_string(dir.join(".tag")).ok().map(|s| s.trim().to_string());
        let latest = latest_tag();
        let present = exe(bin).is_file();
        if present && (latest.is_none() || latest == have) {
            return Some(exe(bin));
        }
        println!("{} yt-dlp {} ...", if present { "Updating" } else { "Downloading" }, latest.as_deref().unwrap_or("latest"));
        let zip = bin.join("yt-dlp_win.zip");
        let fresh = bin.join("yt-dlp.new");
        std::fs::remove_dir_all(&fresh).ok();
        let ok = download(ZIP_URL, &zip).and_then(|_| unzip_all(&zip, &fresh));
        std::fs::remove_file(&zip).ok();
        match ok {
            Ok(()) if fresh.join("yt-dlp.exe").is_file() => {
                if let Some(t) = &latest {
                    std::fs::write(fresh.join(".tag"), t).ok();
                }
                // keep the installed copy until the new one is in place
                let backup = bin.join("yt-dlp.old");
                std::fs::remove_dir_all(&backup).ok();
                let had = dir.exists() && std::fs::rename(&dir, &backup).is_ok();
                if std::fs::rename(&fresh, &dir).is_err() {
                    std::fs::remove_dir_all(&fresh).ok();
                    if had {
                        std::fs::rename(&backup, &dir).ok();
                    }
                } else {
                    std::fs::remove_dir_all(&backup).ok();
                }
            }
            Ok(()) => {
                eprintln!("yt-dlp download: yt-dlp.exe missing in the archive");
                std::fs::remove_dir_all(&fresh).ok();
            }
            Err(e) => {
                eprintln!("yt-dlp download failed: {e}");
                std::fs::remove_dir_all(&fresh).ok();
            }
        }
        exe(bin).is_file().then(|| exe(bin))
    }

    /// Unpacks every file of the archive below `to`; entries that would leave `to` are refused.
    fn unzip_all(zip: &Path, to: &Path) -> Result<(), String> {
        let f = std::fs::File::open(zip).map_err(|e| e.to_string())?;
        let mut a = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
        for i in 0..a.len() {
            let mut e = a.by_index(i).map_err(|e| e.to_string())?;
            let Some(rel) = e.enclosed_name() else { return Err(format!("unsafe path in archive: {}", e.name())) };
            let out = to.join(rel);
            if e.is_dir() {
                std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
                continue;
            }
            if let Some(d) = out.parent() {
                std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
            }
            let mut f = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut e, &mut f).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// Unpacks one file; it only appears under `to` once it is complete and executable.
fn unzip_one(zip: &Path, name: &str, to: &Path) -> Result<(), String> {
    let tmp = to.with_extension("part");
    let res = (|| -> Result<(), String> {
        let f = std::fs::File::open(zip).map_err(|e| e.to_string())?;
        let mut a = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
        let mut e = a.by_name(name).map_err(|e| e.to_string())?;
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        std::io::copy(&mut e, &mut f).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, to).map_err(|e| e.to_string())
    })();
    if res.is_err() {
        std::fs::remove_file(&tmp).ok();
    }
    res
}

/// Finds or fetches yt-dlp and a JavaScript runtime in the background; playback waits for it.
pub fn init(data_dir: &Path) {
    let bin = data_dir.join("bin");
    let tmp = bin.join("tmp");
    std::fs::create_dir_all(&tmp).ok();
    TMP.set(tmp).ok();
    // the apps may keep the song cache where the system can free it (Android: the app's cache folder)
    let cache = std::env::var_os("AUDIO_CACHE_DIR").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| data_dir.join("audio-cache"));
    std::fs::create_dir_all(&cache).ok();
    CACHE.set(cache).ok();
    std::thread::spawn(move || {
        #[cfg(windows)]
        let local = win_ytdlp::exe(&bin);
        #[cfg(not(windows))]
        let local = bin.join("yt-dlp");
        // the server on the device (inside the apps) never downloads or starts other programs: the light way alone
        let fetch = !crate::local::enabled();
        let user_set = std::env::var_os("YTDLP_PATH").map(PathBuf::from).filter(|p| fetch && p.is_file());
        #[cfg(windows)]
        let ytdlp = user_set
            .or_else(|| (fetch && (local.is_file() || on_path("yt-dlp").is_none())).then(|| win_ytdlp::ensure(&bin)).flatten())
            .or_else(|| on_path("yt-dlp").filter(|_| fetch));
        #[cfg(not(windows))]
        let ytdlp = user_set
            .or_else(|| (fetch && local.is_file()).then(|| local.clone()))
            .or_else(|| on_path("yt-dlp").filter(|_| fetch))
            .or_else(|| {
                if !fetch {
                    return None;
                }
                println!("Downloading yt-dlp ...");
                let url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{}", ytdlp_asset());
                match download(&url, &local) {
                    Ok(()) => Some(local.clone()),
                    Err(e) => {
                        eprintln!("yt-dlp download failed: {e}");
                        None
                    }
                }
            });
        // keep it current, YouTube changes often (only our own copy, a system one is the system's)
        if let Some(y) = &ytdlp {
            if *y == local && !cfg!(windows) {
                Command::new(y).arg("-U").env("TMPDIR", bin.join("tmp")).stdout(Stdio::null()).stderr(Stdio::null()).status().ok();
            }
        }
        let deno_local = bin.join(if cfg!(windows) { "deno.exe" } else { "deno" });
        let js = if !fetch {
            None
        } else if deno_local.is_file() {
            Some(format!("deno:{}", deno_local.display()))
        } else if let Some(p) = on_path("deno") {
            Some(format!("deno:{}", p.display()))
        } else if let Some(p) = on_path("node") {
            Some(format!("node:{}", p.display()))
        } else if let Some(p) = on_path("bun") {
            Some(format!("bun:{}", p.display()))
        } else if let Some(asset) = deno_asset() {
            println!("Downloading deno for yt-dlp ...");
            let zip = bin.join("deno.zip");
            let ok = download(&format!("https://github.com/denoland/deno/releases/latest/download/{asset}"), &zip)
                .and_then(|_| unzip_one(&zip, if cfg!(windows) { "deno.exe" } else { "deno" }, &deno_local));
            std::fs::remove_file(&zip).ok();
            match ok {
                Ok(()) => Some(format!("deno:{}", deno_local.display())),
                Err(e) => {
                    eprintln!("deno download failed: {e}");
                    None
                }
            }
        } else {
            None
        };
        if let Some(y) = &ytdlp {
            println!("yt-dlp: {}{}", y.display(), js.as_ref().map(|j| format!(" (with {j})")).unwrap_or_default());
        }
        let mut b = bins().lock().unwrap();
        b.ytdlp = ytdlp;
        b.js = js;
        drop(b);
        READY.set(()).ok();
    });
}

/// The server can stream on its own (the light way needs nothing installed)
pub fn available() -> bool {
    true
}

/// What works right now, for the check in the settings
pub fn diagnose(vid: &str) -> serde_json::Value {
    let t = Instant::now();
    let d = direct(vid);
    let direct_ms = t.elapsed().as_millis() as u64;
    let opens = d.as_ref().ok().map(|s| {
        let mut req = crate::yt::http().get(&s.url).set("range", "bytes=0-1023").timeout(Duration::from_secs(10));
        for (k, v) in &s.headers {
            req = req.set(k, v);
        }
        req.call().map(|r| r.status() < 300).unwrap_or(false)
    });
    let b = bins().lock().unwrap();
    serde_json::json!({
        "direct": d.is_ok(), "direct_error": d.err(), "direct_ms": direct_ms, "opens": opens,
        "ytdlp": b.ytdlp.as_ref().map(|p| p.display().to_string()), "js": b.js, "ytdlp_ready": READY.get().is_some(),
    })
}

fn wait_ready() {
    let t = Instant::now();
    while READY.get().is_none() && t.elapsed() < Duration::from_secs(240) {
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn run(args: &[&str], js: Option<&str>, timeout: Duration) -> Result<String, String> {
    let ytdlp = bins().lock().unwrap().ytdlp.clone().ok_or("no_ytdlp")?;
    let mut c = Command::new(ytdlp);
    c.args(["--no-warnings", "--ignore-config"]);
    if let Some(j) = js {
        c.args(["--js-runtimes", j]);
    }
    if let Some(t) = TMP.get() {
        c.env("TMPDIR", t).env("TEMP", t).env("TMP", t);
    }
    c.args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let ro = std::thread::spawn(move || {
        let mut s = String::new();
        out.read_to_string(&mut s).ok();
        s
    });
    let re = std::thread::spawn(move || {
        let mut s = String::new();
        err.read_to_string(&mut s).ok();
        s
    });
    let start = Instant::now();
    loop {
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            let o = ro.join().unwrap_or_default();
            let e = re.join().unwrap_or_default();
            return if st.success() { Ok(o) } else { Err(e.lines().find(|l| l.contains("ERROR")).unwrap_or("yt-dlp failed").to_string()) };
        }
        if start.elapsed() > timeout {
            child.kill().ok();
            // reap it, so no zombie process is left behind
            child.wait().ok();
            return Err("yt-dlp timeout".into());
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// When a googlevideo link stops working (from its "expire" value, at most 5 hours)
fn expires(url: &str) -> Instant {
    let hard = url
        .split(['?', '&', '/'])
        .find_map(|p| p.strip_prefix("expire=").or_else(|| p.strip_prefix("expire/")))
        .and_then(|v| v.parse::<u64>().ok())
        .and_then(|e| {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
            Some(Duration::from_secs(e.saturating_sub(now).saturating_sub(300)))
        })
        .unwrap_or(Duration::from_secs(3600));
    Instant::now() + hard.min(Duration::from_secs(5 * 3600))
}

/// Apps of YouTube whose answers carry ready stream links (no player code to solve, so no yt-dlp,
/// no extra processes and almost no memory). Tried in this order.
const CLIENTS: &[(&str, &str, &str, &str, &str)] = &[
    // name, version, id header, user agent, extra context (JSON object body)
    (
        "ANDROID_VR",
        "1.60.19",
        "28",
        "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
        r#"{"deviceMake":"Oculus","deviceModel":"Quest 3","androidSdkVersion":32,"osName":"Android","osVersion":"12L"}"#,
    ),
    (
        "IOS",
        "20.10.4",
        "5",
        "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        r#"{"deviceMake":"Apple","deviceModel":"iPhone16,2","osName":"iPhone","osVersion":"18.3.2.22D82"}"#,
    ),
];

/// Picks the audio format every player can play: m4a (itag 140) first, then the best other audio.
pub fn pick_audio(player: &serde_json::Value) -> Option<String> {
    let fmts = player["streamingData"]["adaptiveFormats"].as_array()?;
    let audio: Vec<&serde_json::Value> = fmts
        .iter()
        .filter(|f| f["mimeType"].as_str().map(|m| m.starts_with("audio/")).unwrap_or(false) && f["url"].is_string())
        // dubbed tracks are marked, the original has no track or is the default one
        .filter(|f| f["audioTrack"].is_null() || f["audioTrack"]["audioIsDefault"].as_bool().unwrap_or(true))
        .collect();
    audio
        .iter()
        .filter(|f| f["mimeType"].as_str().unwrap_or("").starts_with("audio/mp4"))
        .max_by_key(|f| f["bitrate"].as_i64().unwrap_or(0))
        .or_else(|| audio.iter().max_by_key(|f| f["bitrate"].as_i64().unwrap_or(0)))
        .and_then(|f| f["url"].as_str().map(String::from))
}

/// Asks one of YouTube's apps (CLIENTS[i]) for the stream links of a video.
fn ask_client(i: usize, vid: &str) -> Result<Stream, String> {
    let (name, version, id, ua, extra) = CLIENTS[i];
    let mut client: serde_json::Value = serde_json::from_str(extra).unwrap_or_else(|_| serde_json::json!({}));
    client["clientName"] = name.into();
    client["clientVersion"] = version.into();
    client["hl"] = "en".into();
    client["gl"] = "DE".into();
    let body = serde_json::json!({ "context": { "client": client }, "videoId": vid, "contentCheckOk": true, "racyCheckOk": true });
    let res = crate::yt::post_json(
        || {
            crate::yt::http()
                .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
                .set("content-type", "application/json")
                .set("user-agent", ua)
                .set("x-youtube-client-name", id)
                .set("x-youtube-client-version", version)
                .set("origin", "https://www.youtube.com")
                .timeout(Duration::from_secs(8))
        },
        body,
    );
    let json: serde_json::Value = res.map_err(|e| e.to_string()).and_then(|r| r.into_json().map_err(|e| e.to_string())).map_err(|e| format!("{name}: {e}"))?;
    let Some(url) = pick_audio(&json) else {
        return Err(format!("{name}: {}", json["playabilityStatus"]["reason"].as_str().or(json["playabilityStatus"]["status"].as_str()).unwrap_or("no audio")));
    };
    let alts = json["streamingData"]["adaptiveFormats"]
        .as_array()
        .map(|f| {
            f.iter()
                .filter(|f| f["mimeType"].as_str().map(|m| m.starts_with("audio/")).unwrap_or(false))
                .filter(|f| f["audioTrack"].is_null() || f["audioTrack"]["audioIsDefault"].as_bool().unwrap_or(true))
                .filter_map(|f| Some((f["bitrate"].as_i64().unwrap_or(0), f["url"].as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default();
    Ok(Stream { until: expires(&url), url, headers: vec![("User-Agent".into(), ua.to_string())], alts })
}

/// When the first app has not answered after this long, the next one is asked at the same time
/// (whichever answers first wins), so one slow answer from YouTube does not hold up the song.
const HEDGE: Duration = Duration::from_millis(1200);
/// How long a faster answer from a later app waits for the first one
const PREFER: Duration = Duration::from_millis(300);

fn direct(vid: &str) -> Result<Stream, String> {
    let (tx, rx) = std::sync::mpsc::channel::<(usize, Result<Stream, String>)>();
    let start = |i: usize| {
        let (tx, vid) = (tx.clone(), vid.to_string());
        std::thread::spawn(move || {
            tx.send((i, ask_client(i, &vid))).ok();
        });
    };
    let mut errs = vec![String::new(); CLIENTS.len()];
    let (mut started, mut done) = (1, 0);
    start(0);
    while done < started {
        // the next app is asked when the last one failed or takes too long
        let wait = if started < CLIENTS.len() { HEDGE } else { Duration::from_secs(30) };
        match rx.recv_timeout(wait) {
            // the first app is the one asked for: a later one that answers first waits a moment for it
            Ok((i, Ok(s))) if i > 0 && done == 0 => {
                return match rx.recv_timeout(PREFER) {
                    Ok((0, Ok(first))) => Ok(first),
                    _ => Ok(s),
                };
            }
            Ok((_, Ok(s))) => return Ok(s),
            Ok((i, Err(e))) => {
                errs[i] = e;
                done += 1;
                if started < CLIENTS.len() {
                    start(started);
                    started += 1;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) if started < CLIENTS.len() => {
                start(started);
                started += 1;
            }
            Err(_) => {
                errs.push("timeout".into());
                break;
            }
        }
    }
    Err(errs.into_iter().filter(|e| !e.is_empty()).collect::<Vec<_>>().join("; "))
}

/// Only one yt-dlp at a time: each run needs a lot of memory on a small server.
static YTDLP_LOCK: Mutex<()> = Mutex::new(());

fn via_ytdlp(vid: &str) -> Result<Stream, String> {
    wait_ready();
    let _one = YTDLP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let url = format!("https://www.youtube.com/watch?v={vid}");
    // m4a first: every player (browser, WebView, Android, Safari) can play it
    let args = ["-j", "--no-playlist", "-f", "bestaudio[ext=m4a]/bestaudio/best", url.as_str()];
    let js = bins().lock().unwrap().js.clone();
    let out = match run(&args, js.as_deref(), Duration::from_secs(40)) {
        Ok(o) => o,
        Err(e) if js.is_some() => run(&args, None, Duration::from_secs(40)).map_err(|_| e)?,
        Err(e) => return Err(e),
    };
    let info: serde_json::Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
    let u = info["url"].as_str().ok_or("no stream url")?.to_string();
    let headers = info["http_headers"]
        .as_object()
        .map(|h| h.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect())
        .unwrap_or_default();
    Ok(Stream { until: expires(&u), url: u, headers, alts: vec![] })
}

/// Lookups of the same video wait for each other instead of running twice.
static BUSY: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();

/// The audio stream of a video (cached until the link expires). `deep`: skip the light way and
/// ask yt-dlp (after a link from the light way did not play).
pub fn stream_with(vid: &str, deep: bool) -> Result<Stream, String> {
    if !valid_vid(vid) {
        return Err("bad id".into());
    }
    let cache = STREAMS.get_or_init(|| Mutex::new(HashMap::new()));
    let busy = BUSY.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
    let t = Instant::now();
    loop {
        if !deep {
            if let Some(s) = cache.lock().unwrap().get(vid) {
                if s.until > Instant::now() {
                    return Ok(s.clone());
                }
            }
        }
        if busy.lock().unwrap().insert(vid.to_string()) || t.elapsed() > Duration::from_secs(60) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let r = if deep { via_ytdlp(vid) } else { direct(vid).or_else(|e| via_ytdlp(vid).map_err(|e2| format!("{e}; yt-dlp: {e2}"))) };
    busy.lock().unwrap().remove(vid);
    let s = r?;
    let mut c = cache.lock().unwrap();
    if c.len() > 300 {
        let now = Instant::now();
        c.retain(|_, v| v.until > now);
    }
    c.insert(vid.to_string(), s.clone());
    Ok(s)
}

pub fn forget(vid: &str) {
    if let Some(c) = STREAMS.get() {
        c.lock().unwrap().remove(vid);
    }
}

/// The first part of a song that comes next, already fetched: a skip starts playing at once.
pub struct Head {
    pub total: u64,
    pub ctype: String,
    pub bytes: Vec<u8>,
    at: Instant,
}
static HEADS: OnceLock<Mutex<HashMap<String, std::sync::Arc<Head>>>> = OnceLock::new();
const HEAD_LEN: u64 = 512 * 1024;
/// How many song beginnings are kept (the songs on screen and the next ones in the queue)
const HEADS_MAX: usize = 40;

pub fn head(vid: &str) -> Option<std::sync::Arc<Head>> {
    let h = HEADS.get()?.lock().unwrap().get(vid).cloned()?;
    (h.at.elapsed() < Duration::from_secs(20 * 60)).then_some(h)
}

fn warm_head(vid: &str, s: &Stream) {
    if head(vid).is_some() {
        return;
    }
    let mut req = crate::yt::http().get(&s.url).timeout(Duration::from_secs(15));
    for (k, v) in &s.headers {
        req = req.set(k, v);
    }
    let Ok(r) = req.set("range", &format!("bytes=0-{}", HEAD_LEN - 1)).call() else { return };
    // "bytes 0-524287/3401234": the size of the whole song
    let total = r
        .header("content-range")
        .and_then(|c| c.rsplit('/').next())
        .and_then(|n| n.trim().parse::<u64>().ok())
        .or_else(|| r.header("content-length").and_then(|n| n.parse().ok()));
    let ctype = r.header("content-type").unwrap_or("audio/webm").to_string();
    let Some(total) = total else { return };
    let mut bytes = Vec::with_capacity(HEAD_LEN as usize);
    let mut rd = r.into_reader();
    if (&mut rd).take(HEAD_LEN).read_to_end(&mut bytes).is_err() || bytes.is_empty() {
        return;
    }
    crate::yt::finish(&mut rd);
    let heads = HEADS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut m = heads.lock().unwrap();
    if m.len() >= HEADS_MAX {
        if let Some(old) = m.iter().min_by_key(|(_, h)| h.at).map(|(k, _)| k.clone()) {
            m.remove(&old);
        }
    }
    m.insert(vid.to_string(), std::sync::Arc::new(Head { total, ctype, bytes, at: Instant::now() }));
}

/// How much of a song is fetched ahead.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Warm {
    /// on screen or under the finger: stream link and beginning only (a few hundred kB)
    Head,
    /// next in the queue: beginning, then the whole song, ahead of songs that were only on screen
    Next,
}

/// Looks up the stream ahead of time and fetches its beginning (with Warm::Next the whole song
/// too, so it plays from disk without loading); errors are ignored.
/// Place in the line of whole-song fetches: the newest batch first, and within one batch the
/// order it was asked in (the song right after the current one before the one after that).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct Rank {
    batch: std::cmp::Reverse<u64>,
    pos: usize,
}
impl Rank {
    pub fn new(batch: u64, pos: usize) -> Self {
        Rank { batch: std::cmp::Reverse(batch), pos }
    }
}
/// A new batch number; later batches go ahead of earlier ones.
pub fn new_batch() -> u64 {
    static B: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    B.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
}

pub fn prefetch_with(vid: String, how: Warm, rank: Rank) {
    if !valid_vid(&vid) {
        return;
    }
    std::thread::spawn(move || {
        if cached(&vid).is_some() {
            return;
        }
        // a song that is starting right now gets the line first
        let_start_pass();
        // the light way first, yt-dlp when YouTube refuses it
        let Ok(s) = stream_with(&vid, false) else { return };
        warm_head(&vid, &s);
        if how == Warm::Next {
            queue_full(vid, rank);
        }
    });
}

/// Songs whose first bytes are on their way to a player right now.
static STARTING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// Held while a song starts (lookup until the first bytes); background fetches wait for it.
pub struct Starting(());
impl Drop for Starting {
    fn drop(&mut self) {
        STARTING.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
    }
}
pub fn starting() -> Starting {
    STARTING.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    Starting(())
}
/// Waits (at most 2 s) while a song is starting, so fetching ahead never slows its first bytes.
pub fn let_start_pass() {
    let t = Instant::now();
    while STARTING.load(std::sync::atomic::Ordering::Relaxed) > 0 && t.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// STREYN_DEBUG=1: one line per song start with where the sound came from and how long it took.
pub fn debug() -> bool {
    static D: OnceLock<bool> = OnceLock::new();
    *D.get_or_init(|| crate::brand_env("DEBUG").map(|v| !matches!(v.trim(), "" | "0" | "false")).unwrap_or(false))
}

/// A YouTube video id: exactly 11 of [A-Za-z0-9_-]. Checked before an id names a cache file
/// or goes to yt-dlp.
pub fn valid_vid(vid: &str) -> bool {
    vid.len() == 11 && vid.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

/// A song that is completely on disk: (file, content type, size).
pub fn cached(vid: &str) -> Option<(PathBuf, String, u64)> {
    if !valid_vid(vid) {
        return None;
    }
    let dir = CACHE.get()?;
    let f = dir.join(format!("{vid}.audio"));
    let size = std::fs::metadata(&f).ok()?.len();
    if size == 0 {
        return None;
    }
    let ctype = std::fs::read_to_string(dir.join(format!("{vid}.type"))).unwrap_or_else(|_| "audio/mp4".into());
    // touched on use, so the songs played most stay longest
    std::fs::File::options().append(true).open(&f).and_then(|h| h.set_modified(std::time::SystemTime::now())).ok();
    Some((f, ctype.trim().to_string(), size))
}

/// Whole songs are fetched one after the other in the background (two at a time).
/// The waiting songs and how many workers run; both change under one lock, so a song queued
/// while the last worker stops always gets a worker.
type FullQueue = (std::collections::VecDeque<(Rank, String)>, usize);
static FULL_Q: OnceLock<Mutex<FullQueue>> = OnceLock::new();
/// Puts a song in line by its rank: the newest batch goes first (it holds the songs that come next
/// in a queue), and a batch keeps its own order.
fn queue_insert(l: &mut std::collections::VecDeque<(Rank, String)>, vid: String, rank: Rank) {
    if let Some(i) = l.iter().position(|(_, v)| *v == vid) {
        l.remove(i);
    }
    let at = l.partition_point(|(r, _)| *r <= rank);
    l.insert(at, (rank, vid));
}
fn queue_full(vid: String, rank: Rank) {
    let q = FULL_Q.get_or_init(|| Mutex::new((std::collections::VecDeque::new(), 0)));
    {
        let mut l = q.lock().unwrap();
        queue_insert(&mut l.0, vid, rank);
        if l.0.len() > 400 {
            l.0.pop_back();
        }
        if l.1 >= 2 {
            return;
        }
        l.1 += 1;
    }
    std::thread::spawn(move || loop {
        let next = {
            let mut l = q.lock().unwrap();
            let n = l.0.pop_front().map(|(_, v)| v);
            if n.is_none() {
                l.1 -= 1;
            }
            n
        };
        let Some(v) = next else { break };
        if let Err(e) = fetch_full(&v, true) {
            eprintln!("song cache {v}: {e}");
        }
    });
}
/// When a song last started playing (ms): the preload button steps aside so playback never stutters.
pub static PLAY_AT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub fn mark_play() {
    PLAY_AT.store(crate::db::now_ms() as u64, std::sync::atomic::Ordering::Relaxed);
}
/// Waits while a song is just starting (up to 20 s), so its stream gets the line and the CPU first.
pub fn yield_to_play() {
    for _ in 0..40 {
        let at = PLAY_AT.load(std::sync::atomic::Ordering::Relaxed);
        if (crate::db::now_ms() as u64).saturating_sub(at) > 6000 {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

/// Wait until a song is completely on disk (the "preload" button counts along with it).
pub fn preload_full(vid: &str) -> bool {
    if cached(vid).is_some() {
        return true;
    }
    yield_to_play();
    match fetch_full(vid, false) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("preload {vid}: {e}");
            false
        }
    }
}
static FETCHING: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
/// `background`: a fetch ahead that nobody waits for; it steps aside for every 1 MB while a song starts.
fn fetch_full(vid: &str, background: bool) -> Result<(), String> {
    if !valid_vid(vid) {
        return Err("bad id".into());
    }
    let dir = CACHE.get().ok_or("no cache")?.clone();
    if cached(vid).is_some() {
        return Ok(());
    }
    let busy = FETCHING.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
    if !busy.lock().unwrap().insert(vid.to_string()) {
        return Ok(());
    }
    let part = dir.join(format!("{vid}.part"));
    let r = (|| {
        let mut s = stream_with(vid, false)?;
        for attempt in 0..2 {
            match download_ranges(&s, &part, vid, background) {
                Ok(ctype) => {
                    // the type file first: an .audio file is only published together with it
                    std::fs::write(dir.join(format!("{vid}.type")), &ctype).map_err(|e| e.to_string())?;
                    std::fs::rename(&part, dir.join(format!("{vid}.audio"))).map_err(|e| e.to_string())?;
                    trim_cache(&dir);
                    return Ok(());
                }
                Err(e) if attempt == 0 => {
                    forget(vid);
                    s = stream_with(vid, true).map_err(|e2| format!("{e}; {e2}"))?;
                }
                Err(e) => return Err(e),
            }
        }
        Err("failed".into())
    })();
    // no half written file stays behind, whatever went wrong
    if r.is_err() {
        std::fs::remove_file(&part).ok();
    }
    busy.lock().unwrap().remove(vid);
    if let Some(m) = DL_PROG.get() {
        m.lock().unwrap().remove(vid);
    }
    r
}
/// How far the song being fetched is (bytes so far, size), for progress bars.
static DL_PROG: OnceLock<Mutex<std::collections::HashMap<String, (u64, u64)>>> = OnceLock::new();
pub fn progress(vid: &str) -> Option<f64> {
    let (pos, total) = *DL_PROG.get()?.lock().unwrap().get(vid)?;
    (total > 0 && total != u64::MAX).then(|| (pos as f64 / total as f64).clamp(0.0, 1.0))
}
/// Fetches a whole song onto this server's disk and returns (file, content type).
/// Waits when the same song is already coming in (the play button or preload got there first).
pub fn whole_song(vid: &str) -> Result<(PathBuf, String), String> {
    if !valid_vid(vid) {
        return Err("bad id".into());
    }
    for _ in 0..240 {
        if let Some((f, ctype, _)) = cached(vid) {
            return Ok((f, ctype));
        }
        let busy = FETCHING.get().map(|b| b.lock().unwrap().contains(vid)).unwrap_or(false);
        if busy {
            std::thread::sleep(Duration::from_millis(500));
            continue;
        }
        fetch_full(vid, false)?;
        if let Some((f, ctype, _)) = cached(vid) {
            return Ok((f, ctype));
        }
    }
    Err("timeout".into())
}
/// The whole stream in 1 MB ranges (one long request gets slowed down by YouTube); returns its content type.
fn download_ranges(s: &Stream, to: &Path, vid: &str, background: bool) -> Result<String, String> {
    let prog = DL_PROG.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    use std::io::Write;
    let mut f = std::fs::File::create(to).map_err(|e| e.to_string())?;
    let (mut pos, mut total, mut ctype) = (0u64, u64::MAX, String::from("audio/mp4"));
    const STEP: u64 = 1024 * 1024;
    while pos < total {
        // a song that starts meanwhile gets the line first (only fetches nobody is waiting for)
        if background {
            let_start_pass();
        }
        let mut req = crate::yt::http().get(&s.url).timeout(Duration::from_secs(30));
        for (k, v) in &s.headers {
            req = req.set(k, v);
        }
        let r = req.set("range", &format!("bytes={}-{}", pos, pos + STEP - 1)).call().map_err(|e| e.to_string())?;
        // only bytes that are confirmed to start where the file stands are appended
        let mut range_end: Option<u64> = None;
        match r.status() {
            206 => {
                let cr = r.header("content-range").unwrap_or("");
                let span = cr.trim().strip_prefix("bytes ").and_then(|x| x.split('/').next()).and_then(|x| x.split_once('-'));
                let (a, b) = span
                    .and_then(|(a, b)| Some((a.trim().parse::<u64>().ok()?, b.trim().parse::<u64>().ok()?)))
                    .ok_or("bad content-range")?;
                if a != pos || b < a {
                    return Err("unexpected range".into());
                }
                if let Some(t) = cr.rsplit('/').next().and_then(|n| n.trim().parse::<u64>().ok()) {
                    if total != u64::MAX && t != total {
                        return Err("size changed".into());
                    }
                }
                range_end = Some(b);
            }
            200 if pos == 0 => {}
            _ => return Err("range not honoured".into()),
        }
        let whole = range_end.is_none();
        if total == u64::MAX {
            // a part names the whole size after the '/'; its Content-Length is only the part's.
            // Content-Length is the size only for a full (200) answer.
            total = if whole {
                r.header("content-length").and_then(|n| n.trim().parse::<u64>().ok())
            } else {
                r.header("content-range").and_then(|c| c.rsplit('/').next()).and_then(|n| n.trim().parse::<u64>().ok())
            }
            .ok_or("no size")?;
            if total > 80 * 1024 * 1024 {
                return Err("too big".into());
            }
            ctype = r.header("content-type").unwrap_or("audio/mp4").to_string();
        }
        let mut buf = Vec::new();
        // a source that ignores Range sends the whole file at once: read all of it
        let limit = if whole { total + 1 } else { STEP };
        let mut rd = r.into_reader();
        (&mut rd).take(limit).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        if whole && buf.len() as u64 != total {
            return Err("size mismatch".into());
        }
        // the range is in: its connection goes back for the next one
        crate::yt::finish(&mut rd);
        if buf.is_empty() {
            return Err("empty".into());
        }
        if range_end.is_some_and(|b| buf.len() as u64 != (b - pos + 1).min(STEP)) {
            return Err("short range".into());
        }
        f.write_all(&buf).map_err(|e| e.to_string())?;
        pos += buf.len() as u64;
        prog.lock().unwrap().insert(vid.to_string(), (pos, total));
    }
    Ok(ctype)
}
fn trim_cache(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = rd
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().map(|x| x == "audio").unwrap_or(false))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.modified().ok()?, m.len(), e.path()))
        })
        .collect();
    let mut sum: u64 = files.iter().map(|f| f.1).sum();
    files.sort_by_key(|f| f.0);
    for (_, len, p) in files {
        if sum <= cache_max() {
            break;
        }
        // only what was really deleted counts; the type file goes after its audio file
        if std::fs::remove_file(&p).is_ok() {
            sum = sum.saturating_sub(len);
            std::fs::remove_file(p.with_extension("type")).ok();
        }
    }
}

#[cfg(test)]
mod tests {
    /// Whole songs of one batch are fetched in the order asked; a newer batch goes ahead.
    #[test]
    fn full_queue_keeps_batch_order() {
        let mut q = std::collections::VecDeque::new();
        // the lookups of one batch finish in any order
        for (pos, v) in [(3, "d"), (0, "a"), (2, "c"), (1, "b")] {
            super::queue_insert(&mut q, v.to_string(), super::Rank::new(1, pos));
        }
        super::queue_insert(&mut q, "y".into(), super::Rank::new(2, 1));
        super::queue_insert(&mut q, "x".into(), super::Rank::new(2, 0));
        // asked again: moves to its new place, never twice in line
        super::queue_insert(&mut q, "c".into(), super::Rank::new(2, 2));
        let order: Vec<&str> = q.iter().map(|(_, v)| v.as_str()).collect();
        assert_eq!(order, vec!["x", "y", "c", "a", "b", "d"]);
    }
    #[test]
    fn release_tag_from_redirect() {
        assert_eq!(super::tag_from_location("https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26").as_deref(), Some("2026.10.26"));
        assert_eq!(super::tag_from_location("https://github.com/yt-dlp/yt-dlp/releases"), None);
        // nothing that could become a path or a command
        assert_eq!(super::tag_from_location("https://x/tag/../../evil"), None);
        assert_eq!(super::tag_from_location("https://x/tag/a b"), None);
    }

    #[test]
    fn reads_expiry() {
        let soon = super::expires("https://r1.googlevideo.com/videoplayback?expire=1&x=1");
        assert!(soon <= std::time::Instant::now() + std::time::Duration::from_secs(1));
        let later = super::expires("https://r1.googlevideo.com/videoplayback?x=1");
        assert!(later > std::time::Instant::now() + std::time::Duration::from_secs(3000));
    }

    /// Against the real YouTube (not in the normal test run): `cargo test live -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_songs_resolve_and_stream() {
        let songs = [
            ("Californication", "Red Hot Chili Peppers", 329.0),
            ("Scar Tissue", "Red Hot Chili Peppers", 215.0),
            ("When I Come Around", "Green Day", 178.0),
            ("Under the Bridge", "Red Hot Chili Peppers", 264.0),
            ("In the End", "Linkin Park", 216.0),
            ("Handwerker", "Mickie Krause, Julian Sommer", 0.0),
        ];
        let mut bad = 0;
        for (title, artist, dur) in songs {
            let first = artist.split(',').next().unwrap().trim();
            let found = crate::yt::music_search(&format!("{first} {title}"));
            let list = match found {
                Ok(l) => l,
                Err(e) => {
                    println!("SEARCH FAILED {title}: {e}");
                    bad += 1;
                    continue;
                }
            };
            println!("{title}: {} songs on YouTube Music", list.len());
            for s in list.iter().take(5) {
                println!("    {} | {} | {} | {}s | {}", s["id"], s["title"], s["artist"], s["duration"], s["album"]);
            }
            let pick = crate::yt::pick_song(&list, title, artist, dur);
            let Some(id) = pick.first() else {
                println!("  NO PICK");
                bad += 1;
                continue;
            };
            let chosen = list.iter().find(|s| s["id"] == id.as_str()).unwrap();
            println!("  PICK {id}: {} by {} ({}s, want {dur}s)", chosen["title"], chosen["artist"], chosen["duration"]);
            match super::direct(id) {
                Ok(s) => {
                    let mut req = crate::yt::http().get(&s.url).set("range", "bytes=0-65535");
                    for (k, v) in &s.headers {
                        req = req.set(k, v);
                    }
                    match req.call() {
                        Ok(r) => println!("  STREAM ok: {} {} {:?}", r.status(), r.header("content-type").unwrap_or(""), r.header("content-range")),
                        Err(e) => {
                            println!("  STREAM link refused: {e}");
                            bad += 1;
                        }
                    }
                }
                // data centre addresses (like the test machines) get the robot check: says nothing about a home server
                Err(e) if e.contains("not a bot") => println!("  DIRECT skipped here (robot check for this address): {e}"),
                Err(e) => {
                    println!("  DIRECT failed: {e}");
                    bad += 1;
                }
            }
        }
        assert_eq!(bad, 0, "{bad} problems, see output");
    }
}
