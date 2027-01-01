//! Controls other apps for the bundled runtime. The app starts itself again with one argument and
//! answers JSON lines, so system permissions given to Maxelle apply here too.
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "macos")]
mod no_wait;
#[cfg(target_os = "macos")]
mod video;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as system;

/// How long after its own input the helper takes nothing for the hand of the person.
#[cfg(any(target_os = "macos", windows))]
const OWN_INPUT: Duration = Duration::from_millis(200);
/// A mouse on a desk trembles. This many points are a person moving it.
#[cfg(any(target_os = "macos", windows))]
const MOVED: f64 = 24.0;
/// The keys a phone may press. Shortcuts would lead around the closed apps.
#[cfg(any(target_os = "macos", windows))]
const PHONE_KEYS: &[(&str, &str)] = &[
    ("Enter", "enter"),
    ("Backspace", "backspace"),
    ("Tab", "tab"),
    ("Escape", "escape"),
];
#[cfg(any(target_os = "macos", windows))]
fn is_maxelle(app: &str) -> bool {
    ["ai.maxelle.maxelle", "maxelle-desktop.exe", "maxelle.exe"]
        .iter()
        .any(|own| app.eq_ignore_ascii_case(own))
}
#[cfg(any(target_os = "macos", windows))]
fn at_computer(app: &str) -> String {
    format!("{app} can be used only at the computer.")
}

pub const ARGUMENT: &str = "--maxelle-control";
const MAX_LINE: usize = 64 * 1024;

/// Apps that guard secrets, change the system or run commands. Agents never act in them.
const CLOSED: &[&str] = &[
    "ai.maxelle.maxelle",
    "com.apple.keychainaccess",
    "com.apple.passwords",
    "com.apple.systempreferences",
    "com.apple.securityagent",
    "com.apple.terminal",
    "com.googlecode.iterm2",
    "com.mitchellh.ghostty",
    "dev.warp",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "com.github.wez.wezterm",
    "com.1password",
    "com.agilebits",
    "com.bitwarden",
    "com.lastpass",
    "com.dashlane",
    "org.keepassxc",
    "maxelle-desktop.exe",
    "maxelle.exe",
    "windowsterminal.exe",
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "conhost.exe",
    "regedit.exe",
    "taskmgr.exe",
    "systemsettings.exe",
    "consent.exe",
    "credentialuibroker.exe",
    "1password.exe",
    "bitwarden.exe",
    "keepassxc.exe",
];
/// A sum such as 347*28+15=, which a calculator takes without a field to type into.
#[cfg(any(target_os = "macos", windows, test))]
fn is_sum(text: &str) -> bool {
    text.chars().any(|c| c.is_ascii_digit())
        && text.contains(['+', '-', '*', '/', '='])
        && text
            .chars()
            .all(|c| c.is_ascii_digit() || " .,+-*/=()%".contains(c))
}
/// A new window takes a moment before a field in it can be typed into.
#[cfg(any(target_os = "macos", windows))]
const FIELD_WAIT: Duration = Duration::from_millis(2500);
#[cfg(any(target_os = "macos", windows))]
const SUM_WAIT: Duration = Duration::from_millis(300);

pub fn is_closed(app: &str) -> bool {
    let app = app.to_lowercase();
    CLOSED.iter().any(|closed| {
        app.strip_prefix(closed)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['.', '-']))
    })
}

/// One line for the runtime. Pictures come from other threads, so each line is written whole.
#[cfg(any(target_os = "macos", windows))]
fn say(value: Value) {
    let line = format!("{value}\n");
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(line.as_bytes());
    let _ = out.flush();
}

#[cfg(target_os = "macos")]
fn base64(bytes: &[u8]) -> String {
    const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().fold(0u32, |n, b| n << 8 | u32::from(*b)) << (8 * (3 - chunk.len()));
        for index in 0..4 {
            out.push(if index <= chunk.len() {
                SET[(n >> (18 - 6 * index) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}

pub fn is_helper() -> bool {
    std::env::args().nth(1).as_deref() == Some(ARGUMENT)
}

#[cfg(any(target_os = "macos", windows))]
pub fn serve() {
    let (sender, requests) = mpsc::channel::<Option<Value>>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if line.len() > MAX_LINE {
                break;
            }
            if let Ok(value) = serde_json::from_str(&line) {
                if sender.send(Some(value)).is_err() {
                    return;
                }
            }
        }
        let _ = sender.send(None);
    });
    let mut host = system::Host::new();
    loop {
        match requests.recv_timeout(Duration::from_millis(40)) {
            Ok(Some(request)) => {
                host.tick();
                let id = request["id"].clone();
                say(match host.handle(&request) {
                    Ok(value) => json!({ "id": id, "ok": value }),
                    Err(error) => json!({ "id": id, "error": error }),
                });
            }
            Err(RecvTimeoutError::Timeout) => host.tick(),
            _ => return,
        }
        if host.escaped() {
            say(json!({ "event": "escape" }));
        }
        if let Some(why) = host.film_ended() {
            say(json!({ "event": "video-end", "error": why }));
        }
        if host.touched() {
            say(json!({ "event": "touched" }));
        }
    }
}
#[cfg(not(any(target_os = "macos", windows)))]
pub fn serve() {
    let _ = (
        RecvTimeoutError::Timeout,
        mpsc::channel::<()>,
        Duration::ZERO,
        MAX_LINE,
    );
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let id = serde_json::from_str::<Value>(&line).unwrap_or_default()["id"].clone();
        let mut out = std::io::stdout().lock();
        let _ = writeln!(
            out,
            "{}",
            json!({ "id": id, "error": "Controlling other apps is not available on this system yet." })
        );
        let _ = out.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::{is_closed, is_sum};

    #[test]
    fn only_a_sum_is_typed_without_a_field() {
        assert!(is_sum("347 * 28 + 15="));
        for other in ["1234", "+", "", "1+1 apples", "2027-01-01\n"] {
            assert!(!is_sum(other), "{other}");
        }
    }

    #[test]
    fn agents_stay_out_of_terminals_and_secret_stores() {
        for app in [
            "ai.maxelle.maxelle",
            "com.apple.Terminal",
            "com.1password.1password",
            "dev.warp.Warp-Stable",
            "PowerShell.exe",
        ] {
            assert!(is_closed(app), "{app}");
        }
        for app in [
            "com.apple.TextEdit",
            "com.apple.passwordsanything",
            "notepad.exe",
            "",
        ] {
            assert!(!is_closed(app), "{app}");
        }
    }
}
