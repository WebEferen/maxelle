//! The sound of the computer through a Core Audio process tap (macOS 14.2 and later). The calls
//! that only newer systems have are looked up by name, so the app still starts on macOS 13.
use std::ffi::{c_char, c_void};
use std::mem::{size_of, MaybeUninit};
use std::ptr::{null, NonNull};

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use coreaudio_sys::{
    kAudioDevicePropertyDeviceUID, kAudioHardwarePropertyDefaultOutputDevice,
    kAudioObjectPropertyElementMain, kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject,
    AudioBufferList, AudioDeviceCreateIOProcID, AudioDeviceDestroyIOProcID, AudioDeviceIOProcID,
    AudioDeviceStart, AudioDeviceStop, AudioHardwareCreateAggregateDevice,
    AudioHardwareDestroyAggregateDevice, AudioObjectGetPropertyData, AudioObjectID,
    AudioObjectPropertyAddress, AudioStreamBasicDescription, AudioTimeStamp, OSStatus,
};
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{msg_send, sel};
use objc2_foundation::{NSArray, NSNumber, NSString};

const fn code(name: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*name)
}
const PROCESS_OF_PID: u32 = code(b"id2p");
const TAP_FORMAT: u32 = code(b"tfmt");
const FLOAT: u32 = 1;
const APART: u32 = 1 << 5;

type CreateTap = unsafe extern "C" fn(*const AnyObject, *mut AudioObjectID) -> OSStatus;
type DestroyTap = unsafe extern "C" fn(AudioObjectID) -> OSStatus;

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

fn functions() -> Option<(CreateTap, DestroyTap)> {
    let everywhere = -2isize as *mut c_void;
    // SAFETY: the names are those of two functions with exactly these signatures.
    unsafe {
        let create = dlsym(everywhere, c"AudioHardwareCreateProcessTap".as_ptr());
        let destroy = dlsym(everywhere, c"AudioHardwareDestroyProcessTap".as_ptr());
        if create.is_null() || destroy.is_null() {
            return None;
        }
        Some((
            std::mem::transmute::<*mut c_void, CreateTap>(create),
            std::mem::transmute::<*mut c_void, DestroyTap>(destroy),
        ))
    }
}

/// # Safety
/// `T` must be the type Core Audio has for this property.
unsafe fn read<T, Q>(object: AudioObjectID, selector: u32, qualifier: Option<&Q>) -> Option<T> {
    let address = AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut value = MaybeUninit::<T>::zeroed();
    let mut size = size_of::<T>() as u32;
    let status = AudioObjectGetPropertyData(
        object,
        &address,
        qualifier.map_or(0, |_| size_of::<Q>() as u32),
        qualifier.map_or(null(), |q| (q as *const Q).cast()),
        &mut size,
        value.as_mut_ptr().cast(),
    );
    (status == 0).then(|| value.assume_init())
}

/// The device sound plays on. The tap is rebuilt when this changes.
pub fn output() -> Option<AudioObjectID> {
    // SAFETY: this property is one AudioObjectID.
    unsafe {
        read::<AudioObjectID, ()>(
            kAudioObjectSystemObject,
            kAudioHardwarePropertyDefaultOutputDevice,
            None,
        )
    }
}

/// Everything that plays except this app, mixed to stereo, heard without muting it.
fn description() -> Option<(Retained<AnyObject>, String)> {
    let class = AnyClass::get(c"CATapDescription")?;
    let pid = std::process::id() as i32;
    // SAFETY: this property takes a pid and gives the object of that process, 0 when it has none.
    let own: AudioObjectID =
        unsafe { read(kAudioObjectSystemObject, PROCESS_OF_PID, Some(&pid)) }.unwrap_or(0);
    let left_out: Vec<_> = (own != 0)
        .then(|| NSNumber::new_u32(own))
        .into_iter()
        .collect();
    let left_out = NSArray::from_retained_slice(&left_out);
    // SAFETY: the selectors and types are those of CATapDescription.
    unsafe {
        let fresh: Allocated<AnyObject> = msg_send![class, alloc];
        let description: Retained<AnyObject> =
            msg_send![fresh, initStereoGlobalTapButExcludeProcesses: &*left_out];
        let name = NSString::from_str("Maxelle meeting");
        let _: () = msg_send![&*description, setName: &*name];
        let private: bool = msg_send![&*description, respondsToSelector: sel!(setPrivate:)];
        if private {
            let _: () = msg_send![&*description, setPrivate: Bool::YES];
        }
        let uuid: Retained<AnyObject> = msg_send![&*description, UUID];
        let uuid: Retained<NSString> = msg_send![&*uuid, UUIDString];
        Some((description, uuid.to_string()))
    }
}

/// The description of a private device that carries the tap, clocked by the output device.
fn aggregate(output_uid: &str, tap_uid: &str) -> CFDictionary<CFString, CFType> {
    let text = |value: &str| CFString::new(value).as_CFType();
    let yes = || CFBoolean::true_value().as_CFType();
    let dictionary = |pairs: Vec<(&str, CFType)>| {
        let pairs: Vec<_> = pairs
            .into_iter()
            .map(|(key, value)| (CFString::new(key), value))
            .collect();
        CFDictionary::from_CFType_pairs(&pairs)
    };
    let list = |item: CFDictionary<CFString, CFType>| CFArray::from_CFTypes(&[item]).as_CFType();
    let own = format!("ai.maxelle.meeting.{tap_uid}");
    dictionary(vec![
        ("name", text("Maxelle meeting")),
        ("uid", text(&own)),
        ("master", text(output_uid)),
        ("private", yes()),
        ("stacked", CFBoolean::false_value().as_CFType()),
        ("tapautostart", yes()),
        (
            "subdevices",
            list(dictionary(vec![("uid", text(output_uid))])),
        ),
        (
            "taps",
            list(dictionary(vec![("uid", text(tap_uid)), ("drift", yes())])),
        ),
    ])
}

type Heard = Box<dyn FnMut(f32) + Send>;

struct Reader {
    heard: Heard,
    channels: usize,
    apart: bool,
}

/// The tap is the last input of the device, after any the output device has itself.
unsafe extern "C" fn input(
    _device: AudioObjectID,
    _now: *const AudioTimeStamp,
    data: *const AudioBufferList,
    _time: *const AudioTimeStamp,
    _out: *mut AudioBufferList,
    _out_time: *const AudioTimeStamp,
    client: *mut c_void,
) -> OSStatus {
    let (Some(data), Some(reader)) = (data.as_ref(), client.cast::<Reader>().as_mut()) else {
        return 0;
    };
    let buffers = std::slice::from_raw_parts(data.mBuffers.as_ptr(), data.mNumberBuffers as usize);
    let wanted = if reader.apart { reader.channels } else { 1 };
    let Some(first) = buffers.len().checked_sub(wanted) else {
        return 0;
    };
    let buffers = &buffers[first..];
    let samples = |index: usize| {
        let buffer = &buffers[index];
        if buffer.mData.is_null() {
            return &[][..];
        }
        std::slice::from_raw_parts(
            buffer.mData.cast::<f32>(),
            buffer.mDataByteSize as usize / size_of::<f32>(),
        )
    };
    if reader.apart {
        let frames = (0..wanted).map(|i| samples(i).len()).min().unwrap_or(0);
        for frame in 0..frames {
            let sum: f32 = (0..wanted).map(|i| samples(i)[frame]).sum();
            (reader.heard)(sum / wanted as f32);
        }
    } else {
        for frame in samples(0).chunks_exact(reader.channels) {
            (reader.heard)(frame.iter().sum::<f32>() / reader.channels as f32);
        }
    }
    0
}

pub struct Tap {
    tap: AudioObjectID,
    device: AudioObjectID,
    proc: AudioDeviceIOProcID,
    reader: Option<NonNull<Reader>>,
    destroy: DestroyTap,
}

impl Tap {
    /// `make` gets the sample rate and returns what takes the mono samples.
    pub fn start(make: impl FnOnce(u32) -> Heard) -> Option<Self> {
        let (create, destroy) = functions()?;
        let (description, tap_uid) = description()?;
        let mut tap = Tap {
            tap: 0,
            device: 0,
            proc: None,
            reader: None,
            destroy,
        };
        // SAFETY: every out pointer and property type matches, and Drop undoes what was made.
        unsafe {
            if create(Retained::as_ptr(&description), &mut tap.tap) != 0 {
                return None;
            }
            let format: AudioStreamBasicDescription = read::<_, ()>(tap.tap, TAP_FORMAT, None)?;
            if format.mFormatFlags & FLOAT == 0 || format.mBitsPerChannel != 32 {
                return None;
            }
            let speakers = output()?;
            let uid: CFStringRef = read::<_, ()>(speakers, kAudioDevicePropertyDeviceUID, None)?;
            if uid.is_null() {
                return None;
            }
            let uid = CFString::wrap_under_create_rule(uid).to_string();
            let whole = aggregate(&uid, &tap_uid);
            if AudioHardwareCreateAggregateDevice(
                whole.as_concrete_TypeRef().cast(),
                &mut tap.device,
            ) != 0
            {
                return None;
            }
            let reader = NonNull::from(Box::leak(Box::new(Reader {
                heard: make(format.mSampleRate as u32),
                channels: (format.mChannelsPerFrame as usize).clamp(1, 16),
                apart: format.mFormatFlags & APART != 0,
            })));
            tap.reader = Some(reader);
            if AudioDeviceCreateIOProcID(
                tap.device,
                Some(input),
                reader.as_ptr().cast(),
                &mut tap.proc,
            ) != 0
                || AudioDeviceStart(tap.device, tap.proc) != 0
            {
                return None;
            }
        }
        Some(tap)
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        // SAFETY: each id is destroyed once, and the reader only after the device stopped.
        unsafe {
            if self.proc.is_some() {
                AudioDeviceStop(self.device, self.proc);
                AudioDeviceDestroyIOProcID(self.device, self.proc);
            }
            if self.device != 0 {
                AudioHardwareDestroyAggregateDevice(self.device);
            }
            if self.tap != 0 {
                (self.destroy)(self.tap);
            }
            if let Some(reader) = self.reader.take() {
                drop(Box::from_raw(reader.as_ptr()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Only describes a tap. Creating one would ask the person for a permission.
    #[test]
    fn a_tap_and_its_device_can_be_described() {
        if functions().is_none() {
            return;
        }
        let (_, uid) = description().expect("macOS 14.2 has CATapDescription");
        assert_eq!(uid.len(), 36);
        let device = aggregate("speakers", &uid);
        assert_eq!(device.len(), 8);
        assert!(device.find(CFString::new("taps")).is_some());
    }
}
