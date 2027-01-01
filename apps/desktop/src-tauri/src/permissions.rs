//! What the operating system lets Maxelle do. Only the person can change it, in system settings.
use serde_json::{json, Value};

#[cfg(target_os = "macos")]
mod system {
    use block2::RcBlock;
    use core_foundation::base::{CFTypeRef, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::string::{CFString, CFStringRef};
    use objc2::runtime::Bool;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    use objc2_speech::{SFSpeechRecognizer, SFSpeechRecognizerAuthorizationStatus};

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    fn trusted(prompt: bool) -> bool {
        unsafe {
            let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
            let options = CFDictionary::from_CFType_pairs(&[(key, CFBoolean::from(prompt))]);
            AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef() as CFTypeRef as _)
        }
    }
    fn microphone() -> &'static str {
        let audio = NSString::from_str("soun");
        let status: isize =
            unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: &*audio] };
        match status {
            3 => "granted",
            0 => "ask",
            _ => "denied",
        }
    }
    fn speech() -> &'static str {
        match unsafe { SFSpeechRecognizer::authorizationStatus() } {
            SFSpeechRecognizerAuthorizationStatus::Authorized => "granted",
            SFSpeechRecognizerAuthorizationStatus::NotDetermined => "ask",
            _ => "denied",
        }
    }
    pub fn granted(kind: &str) -> bool {
        match kind {
            "accessibility" => trusted(false),
            _ => unsafe { CGPreflightScreenCaptureAccess() },
        }
    }
    pub fn status() -> Vec<(&'static str, &'static str)> {
        let given = |on: bool| if on { "granted" } else { "ask" };
        vec![
            ("accessibility", given(trusted(false))),
            ("screen", given(unsafe { CGPreflightScreenCaptureAccess() })),
            ("microphone", microphone()),
            ("speech", speech()),
            ("notifications", crate::notifications::state()),
        ]
    }
    /// Shows the system question. False means the answer is only possible in system settings.
    pub fn request(kind: &str) -> bool {
        match kind {
            "accessibility" => {
                trusted(true);
            }
            "screen" => unsafe {
                CGRequestScreenCaptureAccess();
            },
            "microphone" if microphone() == "ask" => {
                let audio = NSString::from_str("soun");
                let done = RcBlock::new(|_: Bool| {});
                let _: () = unsafe {
                    msg_send![class!(AVCaptureDevice), requestAccessForMediaType: &*audio, completionHandler: &*done]
                };
            }
            "speech" if speech() == "ask" => {
                let done = RcBlock::new(|_: SFSpeechRecognizerAuthorizationStatus| {});
                unsafe { SFSpeechRecognizer::requestAuthorization(&done) };
            }
            "notifications" if crate::notifications::state() == "ask" => {
                return crate::notifications::request();
            }
            _ => return false,
        }
        true
    }
    pub fn open(kind: &str) -> Option<std::process::Command> {
        let pane = match kind {
            "accessibility" => "com.apple.preference.security?Privacy_Accessibility",
            "screen" => "com.apple.preference.security?Privacy_ScreenCapture",
            "microphone" => "com.apple.preference.security?Privacy_Microphone",
            "speech" => "com.apple.preference.security?Privacy_SpeechRecognition",
            "notifications" => "com.apple.Notifications-Settings.extension",
            _ => return None,
        };
        let mut command = std::process::Command::new("/usr/bin/open");
        command.arg(format!("x-apple.systempreferences:{pane}"));
        Some(command)
    }
}

#[cfg(windows)]
mod system {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };

    fn allowed(root: HKEY, path: PCWSTR) -> bool {
        let mut text = [0u16; 16];
        let mut size = std::mem::size_of_val(&text) as u32;
        let found = unsafe {
            RegGetValueW(
                root,
                path,
                w!("Value"),
                RRF_RT_REG_SZ,
                None,
                Some(text.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        // Without a value Windows lets desktop apps through.
        found.is_err() || !String::from_utf16_lossy(&text).starts_with("Deny")
    }
    pub fn status() -> Vec<(&'static str, &'static str)> {
        let store = w!("Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone");
        let desktop = w!("Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged");
        let on = allowed(HKEY_LOCAL_MACHINE, store)
            && allowed(HKEY_CURRENT_USER, store)
            && allowed(HKEY_CURRENT_USER, desktop);
        vec![("microphone", if on { "granted" } else { "denied" })]
    }
    pub fn request(_kind: &str) -> bool {
        false
    }
    pub fn open(kind: &str) -> Option<std::process::Command> {
        let page = match kind {
            "microphone" => "ms-settings:privacy-microphone",
            "notifications" => "ms-settings:notifications",
            _ => return None,
        };
        let mut command = std::process::Command::new("explorer.exe");
        command.arg(page);
        Some(command)
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod system {
    pub fn status() -> Vec<(&'static str, &'static str)> {
        Vec::new()
    }
    pub fn request(_kind: &str) -> bool {
        false
    }
    pub fn open(_kind: &str) -> Option<std::process::Command> {
        None
    }
}

#[cfg(target_os = "macos")]
pub use system::granted;

/// The permissions this system has, with "granted", "denied" or "ask" for each.
#[tauri::command]
pub async fn permission_status() -> Value {
    let list: Vec<_> = system::status()
        .into_iter()
        .map(|(id, state)| json!({ "id": id, "state": state }))
        .collect();
    json!({ "platform": std::env::consts::OS, "permissions": list })
}

#[tauri::command]
pub async fn permission_request(app: tauri::AppHandle, kind: String) -> Result<(), String> {
    // The card at the list says more than the question of the system, which only leads there.
    if !crate::guide::helps(&kind) && system::request(&kind) {
        return Ok(());
    }
    permission_open(app, kind).await
}

#[tauri::command]
pub async fn permission_open(app: tauri::AppHandle, kind: String) -> Result<(), String> {
    system::open(&kind)
        .ok_or("There is no system setting for this.")?
        .spawn()
        .map_err(|_| "Could not open system settings.")?;
    crate::guide::show(&app, &kind);
    Ok(())
}

/// Some permissions count only for a process started after they were given.
#[tauri::command]
pub async fn app_reopen(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = std::env::current_exe()
        .ok()
        .and_then(|path| Some(path.ancestors().nth(3)?.to_path_buf()))
        .filter(|path| path.extension().is_some_and(|end| end == "app"))
    {
        let waiting = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open \"$2\"",
                "sh",
            ])
            .arg(std::process::id().to_string())
            .arg(bundle)
            .spawn();
        if waiting.is_ok() {
            return app.exit(0);
        }
    }
    app.request_restart();
}
