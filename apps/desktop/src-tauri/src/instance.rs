//! One desktop process owns a user's data folder. A second launch brings that window forward.
use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const LOCK_NAME: &str = "instance.lock";
const ALREADY_OPEN: &str =
    "Maxelle is already open. Use the window that is already running, or close it and try again.";
/// How long to wait for the folder lock while another copy is still closing or restarting.
const LOCK_WAIT: Duration = Duration::from_secs(5);
/// A copy started less than this long before us may be a launch racing with ours, not an older build.
const OLDER_BY: Duration = Duration::from_secs(5);
/// An older copy that is on its way out gets this long to disappear before we refuse.
const OLDER_RETRY: Duration = Duration::from_millis(1500);

/// Held for the life of the process so a second copy cannot open the same folder.
pub struct Guard(#[allow(dead_code)] File);

/// What claiming the data folder found.
pub enum Claim {
    /// This process holds the lock.
    Held(Guard),
    /// Another process holds the lock.
    Busy,
    /// The folder is on a filesystem that cannot lock. The caller carries on without the lock.
    Unsupported,
    /// The lock file could not be opened or locked for another reason, such as permissions.
    Failed(String),
}

pub fn claim(directory: &Path) -> Claim {
    let path = directory.join(LOCK_NAME);
    let file = match OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(&path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::Unsupported => return Claim::Unsupported,
        Err(error) => {
            return Claim::Failed(format!("Cannot open {}: {error}.", path.display()));
        }
    };
    match file.try_lock() {
        Ok(()) => Claim::Held(Guard(file)),
        Err(TryLockError::WouldBlock) => Claim::Busy,
        Err(TryLockError::Error(error)) if error.kind() == std::io::ErrorKind::Unsupported => {
            Claim::Unsupported
        }
        Err(TryLockError::Error(error)) => {
            Claim::Failed(format!("Cannot lock {}: {error}.", path.display()))
        }
    }
}

/// Claims the folder, waiting a few seconds while another copy still holds it, so a restart or a
/// copy that is closing does not turn the next launch away.
pub fn claim_waiting(directory: &Path) -> Claim {
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match claim(directory) {
            Claim::Busy if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(150));
            }
            other => return other,
        }
    }
}

/// The running copy: leave focus mode if it is on, then show the main window.
pub fn raise(app: &AppHandle) {
    // On Windows a second launch can arrive while the web view is still being created, before
    // setup manages the focus state. Focus mode cannot be on yet then.
    let focus_on = app.try_state::<crate::focus::Focus>().is_some() && crate::focus::is_on(app);
    if focus_on {
        crate::focus::set(app, false);
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// An older build never took the folder lock or the single-instance name. Only a window of this
/// user that started clearly before this process counts, and only if it is still there after a
/// short wait, so a launch racing with ours or a copy that is closing is not mistaken for one.
pub fn older_gui_running() -> bool {
    if older_gui_pids().is_empty() {
        return false;
    }
    std::thread::sleep(OLDER_RETRY);
    !older_gui_pids().is_empty()
}

fn older_gui_pids() -> Vec<u32> {
    let own = std::process::id();
    let Some(own_started) = started_at(own) else {
        // Without our own start time nothing can be shown to be older.
        return Vec::new();
    };
    gui_pids()
        .into_iter()
        .filter(|pid| *pid != own)
        .filter(|pid| started_at(*pid).is_some_and(|started| clearly_older(started, own_started)))
        .collect()
}

/// Both times are in seconds on the same clock.
fn clearly_older(other: f64, own: f64) -> bool {
    own - other >= OLDER_BY.as_secs_f64()
}

/// Used when the data folder is taken and the single-instance channel did not run.
pub fn refuse() {
    eprintln!("{ALREADY_OPEN}");
    tell(ALREADY_OPEN);
    focus_other();
}

/// The folder could not be locked for a reason other than another copy. Say what happened.
pub fn fail(message: &str) {
    let text = format!("Maxelle cannot start. {message}");
    eprintln!("{text}");
    tell(&text);
}

#[cfg(any(target_os = "linux", test))]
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

/// Seconds since boot at which the process started, on a clock shared by all processes.
#[cfg(target_os = "linux")]
fn started_at(pid: u32) -> Option<f64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The command name sits in parentheses and may itself contain spaces or parentheses.
    let rest = &stat[stat.rfind(')')? + 1..];
    // starttime is field 22; field 3 is the first one after the name.
    let ticks: f64 = rest.split_whitespace().nth(19)?.parse().ok()?;
    // _SC_CLK_TCK is 2 on Linux.
    let hz = unsafe { sysconf(2) };
    let hz = if hz > 0 { hz as f64 } else { 100.0 };
    Some(ticks / hz)
}

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn sysconf(name: i32) -> i64;
}

#[cfg(windows)]
fn started_at(pid: u32) -> Option<f64> {
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    unsafe {
        if pid == std::process::id() {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut created,
                &mut exited,
                &mut kernel,
                &mut user,
            )
            .ok()?;
        } else {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let read =
                GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user).is_ok();
            let _ = CloseHandle(handle);
            if !read {
                return None;
            }
        }
    }
    let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
    // 100 ns units.
    Some(ticks as f64 / 10_000_000.0)
}

/// Seconds the process has been running, turned negative so that earlier starts are smaller.
#[cfg(target_os = "macos")]
fn started_at(pid: u32) -> Option<f64> {
    let output = std::process::Command::new("ps")
        .args(["-o", "etime=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let elapsed = parse_elapsed(String::from_utf8_lossy(&output.stdout).trim())?;
    Some(-elapsed)
}

/// Elapsed time as ps prints it: [[dd-]hh:]mm:ss.
#[cfg(any(target_os = "macos", test))]
fn parse_elapsed(text: &str) -> Option<f64> {
    let (days, clock) = match text.split_once('-') {
        Some((days, clock)) => (days.trim().parse::<f64>().ok()?, clock),
        None => (0.0, text),
    };
    let parts: Vec<&str> = clock.trim().split(':').collect();
    if parts.is_empty() || parts.len() > 3 || clock.trim().is_empty() {
        return None;
    }
    let mut seconds = 0.0;
    for part in parts {
        seconds = seconds * 60.0 + part.trim().parse::<f64>().ok()?;
    }
    Some(days * 86_400.0 + seconds)
}

#[cfg(target_os = "linux")]
fn linux_gui_pids() -> Vec<u32> {
    use std::os::unix::fs::MetadataExt;
    let mut found = Vec::new();
    let Ok(own_uid) = std::fs::metadata("/proc/self").map(|meta| meta.uid()) else {
        return found;
    };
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
        // Another user's Maxelle has its own data folder and must not block this one.
        if !entry.metadata().is_ok_and(|meta| meta.uid() == own_uid) {
            continue;
        }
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

/// Process ids that own at least one top-level window. Helper processes (--held,
/// --maxelle-control) share the binary but never open a window.
#[cfg(windows)]
fn window_pids() -> Vec<u32> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId};

    unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
        let pids = unsafe { &mut *(data.0 as *mut Vec<u32>) };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
        if pid != 0 && !pids.contains(&pid) {
            pids.push(pid);
        }
        BOOL(1)
    }

    let mut pids: Vec<u32> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut pids as *mut Vec<u32> as isize));
    }
    pids
}

#[cfg(windows)]
fn windows_gui_pids() -> Vec<u32> {
    use windows::Win32::Foundation::{CloseHandle, MAX_PATH};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let mut found = Vec::new();
    for pid in window_pids() {
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                continue;
            };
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
                    found.push(pid);
                }
            }
        }
    }
    found
}

#[cfg(target_os = "macos")]
fn macos_helper(pid: i32) -> bool {
    std::process::Command::new("ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .output()
        .is_ok_and(|output| helper_command(&String::from_utf8_lossy(&output.stdout)))
}

/// The path may hold spaces, so the switch is read from the end.
#[cfg(any(target_os = "macos", test))]
fn helper_command(command: &str) -> bool {
    command
        .split_whitespace()
        .next_back()
        .is_some_and(|last| last == "--maxelle-control" || last == "--held")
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
        let ours = app
            .bundleIdentifier()
            .is_some_and(|value| value.to_string() == "ai.maxelle.maxelle");
        // The control helper shares the bundle, and one left behind must not block the next launch.
        if ours && !macos_helper(pid) {
            found.push(pid as u32);
        }
    }
    found
}

fn tell(message: &str) {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::WindowsAndMessaging::{
            MessageBoxW, MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND,
        };
        let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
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
            message.replace('\\', "\\\\").replace('"', "\\\"")
        );
        let _ = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status();
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = std::process::Command::new("notify-send")
            .args(["Maxelle", message])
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
                Claim::Held(_) => std::process::exit(0),
                Claim::Busy => std::process::exit(2),
                _ => std::process::exit(3),
            }
        }
        let dir = scratch();
        let held = claim(&dir);
        assert!(matches!(held, Claim::Held(_)));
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
        assert!(matches!(claim(&dir), Claim::Held(_)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_lock_that_cannot_be_opened_is_not_reported_as_another_copy() {
        let dir = scratch();
        // A folder where the lock file should be makes opening it fail.
        std::fs::create_dir_all(dir.join(LOCK_NAME)).unwrap();
        match claim(&dir) {
            Claim::Failed(message) => assert!(message.contains(LOCK_NAME)),
            _ => panic!("expected a failure that names the lock file"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn waiting_takes_the_lock_once_the_other_copy_lets_go() {
        let dir = scratch();
        let held = claim(&dir);
        assert!(matches!(held, Claim::Held(_)));
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            drop(held);
        });
        assert!(matches!(claim_waiting(&dir), Claim::Held(_)));
        release.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_copy_started_clearly_earlier_counts_as_older() {
        assert!(clearly_older(100.0, 106.0));
        assert!(clearly_older(100.0, 105.0));
        assert!(!clearly_older(100.0, 104.9));
        assert!(!clearly_older(100.0, 100.2));
        assert!(!clearly_older(100.5, 100.0));
    }

    #[test]
    fn elapsed_time_from_ps_is_read_in_seconds() {
        assert_eq!(parse_elapsed("00:05"), Some(5.0));
        assert_eq!(parse_elapsed("02:03"), Some(123.0));
        assert_eq!(parse_elapsed("01:02:03"), Some(3723.0));
        assert_eq!(parse_elapsed("2-01:00:00"), Some(176_400.0));
        assert_eq!(parse_elapsed(""), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn start_times_can_be_read_for_this_process() {
        let started = started_at(std::process::id()).expect("own start time");
        let uptime: f64 = std::fs::read_to_string("/proc/uptime")
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(started <= uptime + 1.0 && started > 0.0);
    }

    #[test]
    fn a_helper_is_told_by_its_command_line() {
        assert!(helper_command(
            "/My Apps/Maxelle.app/Contents/MacOS/maxelle-desktop --maxelle-control\n"
        ));
        assert!(!helper_command(
            "/Applications/Maxelle.app/Contents/MacOS/maxelle-desktop\n"
        ));
        assert!(!helper_command(""));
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
