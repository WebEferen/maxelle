//! Dictation with the speech recognizer built into macOS. The audio stays on this computer:
//! a language without an on-device model is reported as unavailable.
#[cfg(target_os = "macos")]
mod native {
    use std::{
        fs::{self, OpenOptions},
        io::Write,
        os::unix::fs::OpenOptionsExt,
        path::PathBuf,
        sync::{
            atomic::{AtomicU64, Ordering},
            mpsc,
        },
        time::Duration,
    };

    use block2::RcBlock;
    use objc2::{rc::Retained, AnyThread};
    use objc2_foundation::{NSError, NSLocale, NSString, NSURL};
    use objc2_speech::{
        SFSpeechRecognitionResult, SFSpeechRecognizer, SFSpeechRecognizerAuthorizationStatus,
        SFSpeechURLRecognitionRequest,
    };

    const FAILED: &str = "Could not transcribe this recording. Try again.";

    /// The recognizer reads files only, so the clip exists on disk just for this call.
    struct TempClip(PathBuf);
    impl TempClip {
        fn new(wav: &[u8]) -> Result<Self, String> {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let name = format!(
                "maxelle-dictation-{}-{}.wav",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            );
            let clip = Self(std::env::temp_dir().join(name));
            let _ = fs::remove_file(&clip.0);
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&clip.0)
                .and_then(|mut file| file.write_all(wav))
                .map_err(|_| FAILED.to_string())?;
            Ok(clip)
        }
    }
    impl Drop for TempClip {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    fn recognizer(language: &str) -> Option<Retained<SFSpeechRecognizer>> {
        let locale =
            NSLocale::initWithLocaleIdentifier(NSLocale::alloc(), &NSString::from_str(language));
        // SAFETY: plain initializer and property reads without extra requirements.
        unsafe {
            let recognizer =
                SFSpeechRecognizer::initWithLocale(SFSpeechRecognizer::alloc(), &locale)?;
            (recognizer.supportsOnDeviceRecognition() && recognizer.isAvailable())
                .then_some(recognizer)
        }
    }

    pub fn available(language: &str) -> bool {
        recognizer(language).is_some()
    }

    fn authorize() -> Result<(), String> {
        let (tx, rx) = mpsc::channel();
        let answer = RcBlock::new(move |status: SFSpeechRecognizerAuthorizationStatus| {
            let _ = tx.send(status);
        });
        // SAFETY: the block is copied by the framework and owns everything it uses.
        unsafe { SFSpeechRecognizer::requestAuthorization(&answer) };
        match rx.recv_timeout(Duration::from_secs(120)) {
            Ok(SFSpeechRecognizerAuthorizationStatus::Authorized) => Ok(()),
            _ => Err(
                "Allow speech recognition for Maxelle in System Settings, Privacy & Security."
                    .into(),
            ),
        }
    }

    pub fn transcribe(wav: &[u8], language: &str) -> Result<String, String> {
        let recognizer =
            recognizer(language).ok_or("This language is not available on this Mac.")?;
        authorize()?;
        let clip = TempClip::new(wav)?;
        let path = NSString::from_str(clip.0.to_str().ok_or(FAILED)?);
        let (tx, rx) = mpsc::channel();
        let answer = RcBlock::new(
            move |result: *mut SFSpeechRecognitionResult, error: *mut NSError| {
                // SAFETY: the framework passes null or an object that lives through this call.
                let result = unsafe { result.as_ref() };
                if !error.is_null() {
                    let _ = tx.send(None);
                } else if let Some(result) = result {
                    // SAFETY: property reads on a live result.
                    unsafe {
                        if result.isFinal() {
                            let text = result.bestTranscription().formattedString().to_string();
                            let _ = tx.send(Some(text));
                        }
                    }
                }
            },
        );
        // SAFETY: every object is alive until the answer arrives or the task is cancelled below.
        let task = unsafe {
            let request = SFSpeechURLRecognitionRequest::initWithURL(
                SFSpeechURLRecognitionRequest::alloc(),
                &NSURL::fileURLWithPath(&path),
            );
            request.setRequiresOnDeviceRecognition(true);
            request.setShouldReportPartialResults(false);
            request.setAddsPunctuation(true);
            recognizer.recognitionTaskWithRequest_resultHandler(&request, &answer)
        };
        let text = rx.recv_timeout(Duration::from_secs(60));
        // SAFETY: cancelling a finished task does nothing.
        unsafe { task.cancel() };
        let text = text.map_err(|_| FAILED)?.unwrap_or_default();
        match text.trim() {
            "" => Err("No speech was detected.".into()),
            text => Ok(text.to_owned()),
        }
    }
}

#[cfg(target_os = "macos")]
pub use native::{available, transcribe};

#[cfg(not(target_os = "macos"))]
pub fn available(_language: &str) -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub fn transcribe(_wav: &[u8], _language: &str) -> Result<String, String> {
    Err("On-device dictation is available on macOS.".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn unknown_languages_are_unavailable() {
        assert!(!super::available("xx-XX"));
        for language in ["en-US", "pl-PL"] {
            println!("{language}: {}", super::available(language));
        }
    }
}
