//! See preview.rs.
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{msg_send, sel};
use objc2_foundation::{NSArray, NSString};
use objc2_web_kit::WKPreferences;

/// Without these two switched off a page could reach the network, so both must be found.
const REQUIRED: [&str; 2] = ["PeerConnectionEnabled", "LinkPreconnect"];
const ALSO: [&str; 2] = ["LinkPrefetchEnabled", "WebTransportEnabled"];

/// True only when each required feature was switched off and reads back as off.
pub fn close(preferences: &WKPreferences) -> bool {
    let Some(class) = AnyClass::get(c"WKPreferences") else {
        return false;
    };
    if !class.metaclass().responds_to(sel!(_features))
        || !class.responds_to(sel!(_setEnabled:forFeature:))
        || !class.responds_to(sel!(_isEnabledForFeature:))
    {
        return false;
    }
    // SAFETY: the selectors exist, and these are their types in WebKit.
    unsafe {
        let features: Retained<NSArray<AnyObject>> = msg_send![class, _features];
        let mut closed = 0;
        for feature in features.iter() {
            let key: Retained<NSString> = msg_send![&*feature, key];
            let key = key.to_string();
            let required = REQUIRED.contains(&key.as_str());
            if !required && !ALSO.contains(&key.as_str()) {
                continue;
            }
            let _: () = msg_send![preferences, _setEnabled: Bool::NO, forFeature: &*feature];
            let on: Bool = msg_send![preferences, _isEnabledForFeature: &*feature];
            if required && !on.as_bool() {
                closed += 1;
            }
        }
        closed == REQUIRED.len()
    }
}
