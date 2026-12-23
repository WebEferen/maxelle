//! Reminders shown by the operating system, and the click that opens them.
use tauri::{AppHandle, Emitter, Manager};

const UNAVAILABLE: &str = "notification_unavailable";

fn open(app: &AppHandle, reminder_id: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let _ = app.emit("notification-opened", reminder_id);
}

#[cfg(target_os = "macos")]
mod system {
    use super::{open, UNAVAILABLE};
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, ProtocolObject};
    use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
    use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
        UNNotification, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::ptr::NonNull;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::AppHandle;

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "MaxelleNotifications"]
        #[ivars = AppHandle]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Without this the system stays silent while Maxelle is in front.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn present(
                &self,
                _center: &UNUserNotificationCenter,
                _shown: &UNNotification,
                done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                done.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn opened(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                done: &DynBlock<dyn Fn()>,
            ) {
                let id = response.notification().request().identifier().to_string();
                open(self.ivars(), &id);
                done.call(());
            }
        }
    );

    /// The center raises an exception in a process that is not an app bundle.
    fn center() -> Option<Retained<UNUserNotificationCenter>> {
        NSBundle::mainBundle().bundleIdentifier()?;
        Some(UNUserNotificationCenter::currentNotificationCenter())
    }

    pub fn setup(app: &AppHandle) {
        let Some(center) = center() else { return };
        let delegate = Delegate::alloc().set_ivars(app.clone());
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center keeps only a weak reference.
        std::mem::forget(delegate);
        // Shows nothing: people who allowed banners earlier get the badge too.
        std::thread::spawn(|| {
            if state() == "granted" {
                request();
            }
        });
    }

    pub fn state() -> &'static str {
        let Some(center) = center() else {
            return "denied";
        };
        let (tell, answer) = mpsc::channel();
        let done = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let _ = tell.send(unsafe { settings.as_ref() }.authorizationStatus());
        });
        center.getNotificationSettingsWithCompletionHandler(&done);
        match answer.recv_timeout(Duration::from_secs(3)) {
            Ok(UNAuthorizationStatus::Denied) => "denied",
            Ok(UNAuthorizationStatus::NotDetermined) | Err(_) => "ask",
            Ok(_) => "granted",
        }
    }

    fn ask(done: &DynBlock<dyn Fn(Bool, *mut NSError)>) -> bool {
        let Some(center) = center() else { return false };
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert
                | UNAuthorizationOptions::Sound
                | UNAuthorizationOptions::Badge,
            done,
        );
        true
    }

    /// Shows the system question without waiting for the answer.
    pub fn request() -> bool {
        ask(&RcBlock::new(|_: Bool, _: *mut NSError| {}))
    }

    pub fn request_and_wait() -> &'static str {
        if state() == "ask" {
            let (tell, answer) = mpsc::channel();
            let done = RcBlock::new(move |_: Bool, _: *mut NSError| {
                let _ = tell.send(());
            });
            if ask(&done) {
                let _ = answer.recv_timeout(Duration::from_secs(60));
            }
        }
        state()
    }

    pub fn show(_app: &AppHandle, id: &str, title: &str, body: &str) -> Result<(), String> {
        let center = center().ok_or(UNAVAILABLE)?;
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(id),
            &content,
            None,
        );
        let (tell, answer) = mpsc::channel();
        let done = RcBlock::new(move |error: *mut NSError| {
            let _ = tell.send(error.is_null());
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
        match answer.recv_timeout(Duration::from_secs(5)) {
            Ok(true) => Ok(()),
            _ => Err(UNAVAILABLE.into()),
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use super::{open, UNAVAILABLE};
    use serde_json::Value;
    use tauri::{plugin::PermissionState, AppHandle};
    use tauri_plugin_notification::NotificationExt;

    pub fn setup(app: &AppHandle) {
        let handle = app.clone();
        let _ = app.notification().on_action(move |performed| {
            let id = performed
                .notification()
                .and_then(|shown| shown.extra().get("reminderId"))
                .and_then(Value::as_str);
            if let Some(id) = id {
                open(&handle, id);
            }
        });
    }

    pub fn request_and_wait(app: &AppHandle) -> Result<&'static str, String> {
        let permission = app
            .notification()
            .request_permission()
            .map_err(|_| UNAVAILABLE)?;
        Ok(match permission {
            PermissionState::Granted => "granted",
            PermissionState::Denied => "denied",
            _ => "prompt",
        })
    }

    pub fn show(app: &AppHandle, id: &str, title: &str, body: &str) -> Result<(), String> {
        app.notification()
            .builder()
            .title(title)
            .body(body)
            .extra("reminderId", id)
            .show()
            .map_err(|_| UNAVAILABLE.into())
    }
}

#[cfg(target_os = "macos")]
pub use system::{request, state};
pub use system::{setup, show};

/// How many conversations wait, on the icon in the Dock or taskbar.
#[tauri::command]
pub fn unread_badge(window: tauri::WebviewWindow, count: u16) -> Result<(), String> {
    window
        .set_badge_count((count > 0).then_some(count.into()))
        .map_err(|_| UNAVAILABLE.to_string())
}

/// Asks once and answers with what the person chose.
#[tauri::command]
pub async fn request_notifications(app: AppHandle) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let _ = &app;
            Ok(match system::request_and_wait() {
                "ask" => "prompt",
                answer => answer,
            })
        }
        #[cfg(not(target_os = "macos"))]
        system::request_and_wait(&app)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}
