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
