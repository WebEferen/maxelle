//! One desktop process owns a user's data folder. A second launch brings that window forward.
use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use tauri::{AppHandle, Manager};

const LOCK_NAME: &str = "instance.lock";
const ALREADY_OPEN: &str =
    "Maxelle is already open. Use the window that is already running, or close it and try again.";

/// Held for the life of the process so a second copy cannot open the same folder.
pub struct Guard(#[allow(dead_code)] File);

pub fn already_open() -> &'static str {
    ALREADY_OPEN
}

pub fn claim(directory: &Path) -> Result<Guard, String> {
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(directory.join(LOCK_NAME))
        .map_err(|_| "Cannot lock Maxelle's data folder.".to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(Guard(file)),
        Err(TryLockError::WouldBlock) => Err(already_open().into()),
        Err(_) => Err("Cannot lock Maxelle's data folder.".into()),
    }
}

/// The running copy: leave focus mode if it is on, then show the main window.
pub fn raise(app: &AppHandle) {
    if crate::focus::is_on(app) {
        crate::focus::set(app, false);
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// An older build never took the folder lock or the single-instance name.
pub fn other_gui_running() -> bool {
    let own = std::process::id();
    gui_pids().into_iter().any(|pid| pid != own)
}

/// Used when the data folder is taken and the single-instance channel did not run.
pub fn refuse() {
    eprintln!("{ALREADY_OPEN}");
    tell();
    focus_other();
}

fn helper_args(args: &[String]) -> bool {
    matches!(
        args.get(1).map(String::as_str),
        Some("--maxelle-control" | "--held")
    )
}

fn gui_pids() -> Vec<u32> {
    #[cfg(target_os = "linux")]
    {
        linux_gui_pids()
    }
    #[cfg(windows)]
    {
        windows_gui_pids()
    }
    #[cfg(target_os = "macos")]
    {
        macos_gui_pids()
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        Vec::new()
    }
}

#[cfg(target_os = "linux")]
fn linux_gui_pids() -> Vec<u32> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return found;
    };
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u32>().ok())
        else {
            continue;
        };
        let Ok(raw) = std::fs::read(format!("/proc/{pid}/cmdline")) else {
            continue;
        };
        let args: Vec<String> = raw
            .split(|byte| *byte == 0)
            .filter(|part| !part.is_empty())
            .map(|part| String::from_utf8_lossy(part).into_owned())
            .collect();
        if args.is_empty() || helper_args(&args) {
            continue;
        }
        let name = std::path::Path::new(&args[0])
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if name == "maxelle-desktop" {
            found.push(pid);
        }
    }
    found
}

#[cfg(windows)]
fn windows_gui_pids() -> Vec<u32> {
    use windows::Win32::Foundation::{CloseHandle, MAX_PATH};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let mut found = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return found;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let pid = entry.th32ProcessID;
                if pid != 0 {
                    if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                        let mut buf = [0u16; MAX_PATH as usize];
                        let mut len = buf.len() as u32;
                        let named = QueryFullProcessImageNameW(
                            handle,
                            PROCESS_NAME_WIN32,
                            windows::core::PWSTR(buf.as_mut_ptr()),
                            &mut len,
                        )
                        .is_ok();
                        let _ = CloseHandle(handle);
                        if named {
                            let path = String::from_utf16_lossy(&buf[..len as usize]);
                            let name = std::path::Path::new(&path)
                                .file_name()
                                .and_then(|name| name.to_str())
                                .unwrap_or("");
                            if name.eq_ignore_ascii_case("maxelle-desktop.exe")
                                || name.eq_ignore_ascii_case("maxelle.exe")
                            {
                                // Helpers share the binary; they are short-lived and take an argument.
                                // Without a command line here, a second GUI is still the case that matters.
                                found.push(pid);
                            }
                        }
                    }
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    found
}

#[cfg(target_os = "macos")]
fn macos_gui_pids() -> Vec<u32> {
    use objc2_app_kit::NSWorkspace;
    let own = std::process::id() as i32;
    let mut found = Vec::new();
    for app in NSWorkspace::sharedWorkspace().runningApplications() {
        let pid = app.processIdentifier();
        if pid == own || pid <= 0 {
            continue;
        }
        let bundle = app
            .bundleIdentifier()
            .map(|value| value.to_string())
            .unwrap_or_default();
        let name = app
            .localizedName()
            .map(|value| value.to_string())
            .unwrap_or_default();
        if bundle == "ai.maxelle.maxelle" || name.eq_ignore_ascii_case("Maxelle") {
            found.push(pid as u32);
        }
    }
    found
}

fn tell() {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::WindowsAndMessaging::{
            MessageBoxW, MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND,
        };
        let text: Vec<u16> = ALREADY_OPEN.encode_utf16().chain(Some(0)).collect();
        let title: Vec<u16> = "Maxelle".encode_utf16().chain(Some(0)).collect();
        unsafe {
            let _ = MessageBoxW(
                None,
                PCWSTR(text.as_ptr()),
                PCWSTR(title.as_ptr()),
                MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND,
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "display alert \"Maxelle\" message \"{}\"",
            ALREADY_OPEN.replace('\\', "\\\\").replace('"', "\\\"")
        );
        let _ = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status();
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = std::process::Command::new("notify-send")
            .args(["Maxelle", ALREADY_OPEN])
            .status();
    }
}

fn focus_other() {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::WindowsAndMessaging::{
            FindWindowW, SetForegroundWindow, ShowWindow, SW_RESTORE,
        };
        let title: Vec<u16> = "Maxelle".encode_utf16().chain(Some(0)).collect();
        unsafe {
            if let Ok(window) = FindWindowW(None, PCWSTR(title.as_ptr())) {
                if !window.is_invalid() {
                    let _ = ShowWindow(window, SW_RESTORE);
                    let _ = SetForegroundWindow(window);
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
        use objc2_foundation::NSString;
        let bundle = NSString::from_str("ai.maxelle.maxelle");
        let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&bundle);
        let own = std::process::id() as i32;
        for app in apps {
            if app.processIdentifier() != own {
                #[allow(deprecated)]
                let _ = app
                    .activateWithOptions(NSApplicationActivationOptions::ActivateIgnoringOtherApps);
                break;
            }
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let raised = std::process::Command::new("wmctrl")
            .args(["-a", "Maxelle"])
            .status()
            .is_ok_and(|status| status.success());
        if !raised {
            let _ = std::process::Command::new("xdotool")
                .args(["search", "--name", "^Maxelle$", "windowactivate"])
                .status();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch() -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("maxelle-instance-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_second_process_cannot_claim_the_same_folder() {
        if let Ok(path) = std::env::var("MAXELLE_TEST_INSTANCE_LOCK") {
            match claim(Path::new(&path)) {
                Ok(_) => std::process::exit(0),
                Err(message) => {
                    assert_eq!(message, already_open());
                    std::process::exit(2);
                }
            }
        }
        let dir = scratch();
        let held = claim(&dir).expect("first claim");
        let exe = std::env::current_exe().unwrap();
        let status = Command::new(exe)
            .args([
                "--exact",
                "instance::tests::a_second_process_cannot_claim_the_same_folder",
                "--nocapture",
            ])
            .env("MAXELLE_TEST_INSTANCE_LOCK", &dir)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(2));
        drop(held);
        claim(&dir).expect("the folder is free after the first process lets go");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn helper_switches_are_not_a_second_window() {
        assert!(helper_args(&[
            "maxelle-desktop".into(),
            "--maxelle-control".into()
        ]));
        assert!(helper_args(&["maxelle-desktop".into(), "--held".into()]));
        assert!(!helper_args(&["maxelle-desktop".into()]));
        assert!(!helper_args(&[
            "maxelle-desktop".into(),
            "--some-flag".into()
        ]));
    }
}
