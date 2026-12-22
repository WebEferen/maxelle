//! Opens a web address in the person's own browser. The window of the app never leaves its page.
use std::process::{Command, Stdio};

pub fn web_address(url: &str) -> bool {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"));
    rest.is_some_and(|rest| rest.starts_with(|first: char| first.is_ascii_alphanumeric()))
        && url.len() <= 2048
        && url
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !b"\"<>\\^`{|}".contains(&byte))
}

#[tauri::command]
pub async fn open_link(url: String) -> Result<(), String> {
    if !web_address(&url) {
        return Err("This is not a web address.".into());
    }
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut command = Command::new("xdg-open");
    command
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|_| "Could not open the browser.".into())
}

#[cfg(test)]
mod tests {
    use super::web_address;

    #[test]
    fn only_plain_web_addresses_open() {
        assert!(web_address("https://example.com/a?b=c&d=e#f"));
        assert!(web_address("http://example.com"));
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://",
            "https://-x",
            "https://example.com/a b",
            "https://example.com/\"&calc",
            "--args",
        ] {
            assert!(!web_address(bad), "{bad}");
        }
    }
}
