//! On-device mode: the apps start this server on the device itself (STREYN_LOCAL=1), as the whole
//! server for one person, without a home server. It only listens on 127.0.0.1, never downloads or
//! runs other programs (yt-dlp, deno), is updated together with the app and ends with the app:
//! the app holds the other end of standard input, so when the app is gone (closed or killed),
//! reading it ends and the server stops.

pub fn enabled() -> bool {
    crate::brand_env("LOCAL").map(|v| v == "1").unwrap_or(false)
}

/// Ends the process once standard input closes (the app that started it is gone).
pub fn exit_with_app() {
    std::thread::spawn(|| {
        use std::io::Read;
        let mut buf = [0u8; 64];
        let mut stdin = std::io::stdin();
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
        }
        println!("App closed, local server stops");
        std::process::exit(0);
    });
}

/// The key the app made for this run (STREYN_KEY). Only the app and its own page know it: the first account
/// can only be created with it, so no other program or web page on the device can claim a new local server.
fn key() -> String {
    crate::brand_env("KEY").unwrap_or_default()
}

pub fn key_ok(given: &str) -> bool {
    let want = key();
    // the same time for every wrong key
    !want.is_empty() && want.len() == given.len() && want.bytes().zip(given.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0
}

/// Proof for the app that this server is the one it started: a hash of the key, which tells nothing about the key.
pub fn proof() -> Option<String> {
    use sha2::Digest;
    let k = key();
    if !enabled() || k.is_empty() {
        return None;
    }
    Some(hex::encode(sha2::Sha256::digest(format!("streyn-local:{k}").as_bytes())))
}

/// Only addresses of this device: no page on another name (DNS rebinding) reaches the local server.
pub fn host_ok(host: Option<&str>) -> bool {
    let Some(h) = host else { return false };
    let name = h.rsplit_once(':').map(|(n, _)| n).unwrap_or(h);
    matches!(name, "127.0.0.1" | "localhost" | "[::1]")
}

#[cfg(test)]
mod tests {
    #[test]
    fn hosts() {
        assert!(super::host_ok(Some("127.0.0.1:8486")));
        assert!(super::host_ok(Some("localhost:8486")));
        assert!(!super::host_ok(Some("evil.example:8486")));
        assert!(!super::host_ok(Some("127.0.0.1.evil.example")));
        assert!(!super::host_ok(None));
    }
}
