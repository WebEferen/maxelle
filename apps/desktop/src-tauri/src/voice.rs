// The input stream stays on its worker thread; webview reloads and suspended timers
// cannot extend recording. Only voice_transcribe can send a stopped clip.
use std::{
    mem,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, SizedSample, Stream, StreamConfig};
use reqwest::{multipart, redirect::Policy, Client};
use serde::Serialize;

use crate::{runtime, speech};

const LIMIT: u64 = 45;
const RETENTION: Duration = Duration::from_secs(300);
/// A stream that nobody takes from closes the microphone.
const UNTAKEN: Duration = Duration::from_secs(3);
const STREAM_RATE: u32 = 16_000;
const UNAVAILABLE: &str = "Dictation is unavailable. Restart the application.";
const NO_CLIP: &str = "No recording is available. Start dictation again.";
const MIC_ERROR: &str = "Could not record audio. Check your microphone and system permissions.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInfo {
    max_seconds: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopInfo {
    duration_ms: u64,
}

#[derive(Serialize)]
pub struct Level {
    level: f64,
    seconds: f64,
}

#[derive(Serialize)]
pub struct Chunk {
    /// 16 bit mono PCM at `STREAM_RATE`, base64.
    audio: String,
    level: f64,
}

fn chunk(samples: &[i16], rate: u32) -> Chunk {
    let length = samples.len() * STREAM_RATE as usize / rate as usize;
    let mut out = Vec::with_capacity(length * 2);
    for index in 0..length {
        let part = &samples[index * samples.len() / length..(index + 1) * samples.len() / length];
        let sum: i64 = part.iter().map(|&s| i64::from(s)).sum();
        out.extend_from_slice(&((sum / part.len().max(1) as i64) as i16).to_le_bytes());
    }
    Chunk {
        audio: STANDARD.encode(out),
        level: measure(samples, rate).level,
    }
}

/// RMS of the last tenth of a second, 0 to 1.
fn measure(samples: &[i16], rate: u32) -> Level {
    let recent = &samples[samples.len().saturating_sub(rate as usize / 10)..];
    let sum: f64 = recent
        .iter()
        .map(|&s| (f64::from(s) / 32768.0).powi(2))
        .sum();
    Level {
        level: (sum / recent.len().max(1) as f64).sqrt().min(1.0),
        seconds: samples.len() as f64 / f64::from(rate),
    }
}

struct Live {
    stream: Stream,
    samples: Arc<Mutex<Vec<i16>>>,
    fault: Arc<AtomicBool>,
    rate: u32,
    deadline: Instant,
}

struct Clip {
    samples: Vec<i16>,
    rate: u32,
}

impl Clip {
    fn duration_ms(&self) -> u64 {
        self.samples.len() as u64 * 1000 / u64::from(self.rate)
    }

    fn wav(&self) -> Vec<u8> {
        wav(&self.samples, self.rate)
    }
}

/// The sound devices. On Windows cpal keeps one COM object for the whole process, which dangles once
/// the last thread that uses COM ends, so COM is held open from the first use.
pub(crate) fn sound_host() -> cpal::Host {
    #[cfg(windows)]
    {
        static HELD: std::sync::Once = std::sync::Once::new();
        HELD.call_once(|| {
            // SAFETY: it takes no arguments, and what it returns is only for giving it back.
            let _ = unsafe { windows::Win32::System::Com::CoIncrementMTAUsage() };
        });
    }
    cpal::default_host()
}

/// A mono 16 bit WAV file in memory.
pub(crate) fn wav(samples: &[i16], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(data_len as usize + 44);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1_u16.to_le_bytes()); // mono
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2_u16.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

fn downmix<T: Copy>(
    samples: &[T],
    channels: usize,
    target: &mut Vec<i16>,
    limit: usize,
    to_float: &impl Fn(T) -> f64,
) {
    for frame in samples
        .chunks_exact(channels)
        .take(limit.saturating_sub(target.len()))
    {
        let average = frame.iter().map(|&s| to_float(s)).sum::<f64>() / channels as f64;
        target.push((average.clamp(-1.0, 1.0) * 32768.0).round() as i16);
    }
}

fn input<T, F>(
    device: &Device,
    config: &StreamConfig,
    samples: Arc<Mutex<Vec<i16>>>,
    fault: Arc<AtomicBool>,
    convert: F,
) -> Result<Stream, String>
where
    T: SizedSample + Copy,
    F: Fn(T) -> f64 + Send + 'static,
{
    let channels = config.channels as usize;
    let limit = config.sample_rate.0 as usize * LIMIT as usize;
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                if let Ok(mut output) = samples.lock() {
                    downmix(data, channels, &mut output, limit, &convert);
                }
            },
            move |_| fault.store(true, Ordering::Release),
            None,
        )
        .map_err(|_| MIC_ERROR.to_string())
}

fn start_capture() -> Result<Live, String> {
    let device = sound_host().default_input_device().ok_or(MIC_ERROR)?;
    let supported = device.default_input_config().map_err(|_| MIC_ERROR)?;
    let format = supported.sample_format();
    let config: StreamConfig = supported.into();
    let rate = config.sample_rate.0;
    // At 192 kHz, the mono 45 s WAV stays below the transcription upload limit.
    if !(8000..=192000).contains(&rate) || !(1..=64).contains(&config.channels) {
        return Err("This microphone format is unsupported. Choose a standard audio input.".into());
    }
    let samples = Arc::new(Mutex::new(Vec::with_capacity(
        rate as usize * LIMIT as usize,
    )));
    let fault = Arc::new(AtomicBool::new(false));
    macro_rules! native_input {
        ($sample:ty, $convert:expr) => {
            input::<$sample, _>(&device, &config, samples.clone(), fault.clone(), $convert)?
        };
    }
    let stream = match format {
        SampleFormat::F32 => native_input!(f32, |v| v as f64),
        SampleFormat::F64 => native_input!(f64, |v| v),
        SampleFormat::I8 => native_input!(i8, |v| v as f64 / 128.0),
        SampleFormat::I16 => native_input!(i16, |v| v as f64 / 32768.0),
        SampleFormat::I32 => native_input!(i32, |v| v as f64 / 2147483648.0),
        SampleFormat::I64 => native_input!(i64, |v| v as f64 / 9223372036854775808.0),
        SampleFormat::U8 => native_input!(u8, |v| v as f64 / 128.0 - 1.0),
        SampleFormat::U16 => native_input!(u16, |v| v as f64 / 32768.0 - 1.0),
        SampleFormat::U32 => native_input!(u32, |v| v as f64 / 2147483648.0 - 1.0),
        SampleFormat::U64 => native_input!(u64, |v| v as f64 / 9223372036854775808.0 - 1.0),
        _ => return Err("The selected microphone format is unsupported.".into()),
    };
    stream.play().map_err(|_| MIC_ERROR)?;
    Ok(Live {
        stream,
        samples,
        fault,
        rate,
        deadline: Instant::now() + Duration::from_secs(LIMIT),
    })
}

type ResultTx<T> = Sender<Result<T, String>>;

enum Command {
    Start(ResultTx<()>),
    Stop(ResultTx<u64>),
    Discard(ResultTx<()>),
    Acquire(ResultTx<(u64, Arc<Clip>)>),
    Finish(u64, bool, ResultTx<()>),
    Level(ResultTx<Level>),
    Stream(ResultTx<()>),
    Take(ResultTx<Chunk>),
}

enum State {
    Idle,
    Recording(Live),
    /// A call with the cloud voice: taken piece by piece and never kept.
    Streaming(Live),
    Review {
        clip: Arc<Clip>,
        expires: Instant,
        uploading: Option<u64>,
    },
    Failed,
}

impl State {
    fn stop(&mut self) -> Result<u64, String> {
        match self {
            Self::Review { clip, .. } => return Ok(clip.duration_ms()),
            Self::Failed => return Err(MIC_ERROR.into()),
            Self::Idle => return Err(NO_CLIP.into()),
            Self::Streaming(_) => return Err(NO_CLIP.into()),
            Self::Recording(_) => {}
        }
        let Self::Recording(live) = mem::replace(self, State::Failed) else {
            unreachable!()
        };
        drop(live.stream);
        if live.fault.load(Ordering::Acquire) {
            return Err(MIC_ERROR.into());
        }
        let samples = mem::take(&mut *live.samples.lock().map_err(|_| MIC_ERROR)?);
        if samples.is_empty() {
            return Err(MIC_ERROR.into());
        }
        let clip = Arc::new(Clip {
            samples,
            rate: live.rate,
        });
        let duration = clip.duration_ms();
        *self = Self::Review {
            clip,
            expires: Instant::now() + RETENTION,
            uploading: None,
        };
        Ok(duration)
    }

    fn acquire(&mut self, id: u64) -> Result<(u64, Arc<Clip>), String> {
        match self {
            Self::Review {
                clip,
                uploading,
                expires,
            } if uploading.is_none() => {
                *uploading = Some(id);
                *expires = Instant::now() + RETENTION;
                Ok((id, clip.clone()))
            }
            Self::Review { .. } => Err("Transcription is already in progress.".into()),
            Self::Recording(_) => Err("Stop recording first.".into()),
            _ => Err(NO_CLIP.into()),
        }
    }

    fn finish(&mut self, id: u64, success: bool) -> Result<(), String> {
        let Self::Review { uploading, .. } = self else {
            return Err(NO_CLIP.into());
        };
        if *uploading != Some(id) {
            return Err(NO_CLIP.into());
        }
        if success {
            *self = Self::Idle
        } else {
            *uploading = None
        }
        Ok(())
    }

    fn level(&self) -> Result<Level, String> {
        let Self::Recording(live) = self else {
            return Err("The recording stopped.".into());
        };
        if live.fault.load(Ordering::Acquire) {
            return Err(MIC_ERROR.into());
        }
        let samples = live.samples.lock().map_err(|_| MIC_ERROR)?;
        Ok(measure(&samples, live.rate))
    }

    fn take(&mut self) -> Result<Chunk, String> {
        let Self::Streaming(live) = self else {
            return Err("The microphone stopped.".into());
        };
        if live.fault.load(Ordering::Acquire) {
            return Err(MIC_ERROR.into());
        }
        live.deadline = Instant::now() + UNTAKEN;
        let samples = mem::take(&mut *live.samples.lock().map_err(|_| MIC_ERROR)?);
        Ok(chunk(&samples, live.rate))
    }

    fn deadline(&self) -> Option<Instant> {
        match self {
            Self::Recording(live) | Self::Streaming(live) => Some(live.deadline),
            Self::Review { expires, .. } => Some(*expires),
            _ => None,
        }
    }
}

fn worker(rx: mpsc::Receiver<Command>) {
    let mut state = State::Idle;
    let mut sequence = 0u64;
    loop {
        let command = if let Some(deadline) = state.deadline() {
            let time_left = deadline.saturating_duration_since(Instant::now());
            if time_left.is_zero() {
                if matches!(&state, State::Recording(_)) {
                    let _ = state.stop();
                } else {
                    state = State::Idle
                }
                continue;
            }
            match rx.recv_timeout(time_left) {
                Ok(command) => command,
                Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) => continue,
            }
        } else {
            match rx.recv() {
                Ok(command) => command,
                Err(_) => return,
            }
        };
        match command {
            Command::Start(out) => {
                let result = if matches!(&state, State::Idle | State::Failed) {
                    start_capture().map(|live| state = State::Recording(live))
                } else {
                    Err("Finish or discard the previous recording.".into())
                };
                let _ = out.send(result);
            }
            Command::Stop(out) => {
                let _ = out.send(state.stop());
            }
            Command::Discard(out) => {
                state = State::Idle;
                let _ = out.send(Ok(()));
            }
            Command::Acquire(out) => {
                sequence += 1;
                let _ = out.send(state.acquire(sequence));
            }
            Command::Finish(id, success, out) => {
                let _ = out.send(state.finish(id, success));
            }
            Command::Level(out) => {
                let _ = out.send(state.level());
            }
            Command::Stream(out) => {
                let result = if matches!(&state, State::Idle | State::Failed) {
                    start_capture().map(|mut live| {
                        live.deadline = Instant::now() + UNTAKEN;
                        state = State::Streaming(live)
                    })
                } else {
                    Err("Finish or discard the previous recording.".into())
                };
                let _ = out.send(result);
            }
            Command::Take(out) => {
                let _ = out.send(state.take());
            }
        }
    }
}

async fn ask<T: Send + 'static>(
    command: impl FnOnce(ResultTx<T>) -> Command + Send + 'static,
) -> Result<T, String> {
    static WORKER: OnceLock<Sender<Command>> = OnceLock::new();
    tauri::async_runtime::spawn_blocking(move || {
        let worker_tx = WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::channel();
            thread::spawn(move || worker(rx));
            tx
        });
        let (tx, rx) = mpsc::channel();
        worker_tx
            .send(command(tx))
            .map_err(|_| UNAVAILABLE.to_string())?;
        rx.recv().map_err(|_| UNAVAILABLE.to_string())?
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

#[tauri::command]
pub async fn voice_start() -> Result<StartInfo, String> {
    ask(Command::Start).await?;
    Ok(StartInfo { max_seconds: LIMIT })
}

#[tauri::command]
pub async fn voice_stop() -> Result<StopInfo, String> {
    Ok(StopInfo {
        duration_ms: ask(Command::Stop).await?,
    })
}

#[tauri::command]
pub async fn voice_discard() -> Result<(), String> {
    ask(Command::Discard).await
}

#[tauri::command]
pub async fn voice_stream_start() -> Result<(), String> {
    ask(Command::Stream).await
}

#[tauri::command]
pub async fn voice_stream_take() -> Result<Chunk, String> {
    ask(Command::Take).await
}

#[tauri::command]
pub async fn voice_level() -> Result<Level, String> {
    ask(Command::Level).await
}

async fn upload(clip: Arc<Clip>, key: String) -> Result<String, String> {
    let wav = tauri::async_runtime::spawn_blocking(move || clip.wav())
        .await
        .map_err(|_| UNAVAILABLE)?;
    let part = multipart::Part::bytes(wav)
        .file_name("dictation.wav")
        .mime_str("audio/wav")
        .map_err(|_| "Invalid audio format.")?;
    let form = multipart::Form::new()
        .part("file", part)
        .text("model", "whisper-1");
    let client = Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(100))
        .build()
        .map_err(|_| "Could not initialize the transcription client.")?;
    let mut response = client
        .post("https://api.openai.com/v1/audio/transcriptions")
        .bearer_auth(key)
        .multipart(form)
        .send()
        .await
        .map_err(|_| "Could not reach OpenAI transcription.")?;
    if !response.status().is_success() {
        return Err(format!(
            "OpenAI rejected the transcription (HTTP {}). Check your API key and billing.",
            response.status().as_u16()
        ));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Transcription was interrupted.")?
    {
        if body.len() + chunk.len() > 262144 {
            return Err("The transcription exceeds the size limit.".into());
        }
        body.extend_from_slice(&chunk);
    }
    let payload: serde_json::Value = serde_json::from_slice(&body)
        .map_err(|_| "OpenAI returned an invalid transcription response.")?;
    let text = payload["text"].as_str().unwrap_or("").trim();
    if text.is_empty() {
        return Err("No speech was detected.".into());
    }
    Ok(text.to_owned())
}

/// The languages of the bundled model, Parakeet Redux.
pub(crate) fn bundled(language: &str) -> bool {
    let base = language.split(['-', '_']).next().unwrap_or_default();
    [
        "bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it", "lt", "lv",
        "mt", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk",
    ]
    .iter()
    .any(|known| base.eq_ignore_ascii_case(known))
}

#[tauri::command]
pub async fn voice_on_device(app: tauri::AppHandle, language: String) -> bool {
    if bundled(&language) && runtime::can_hear(&app) {
        tauri::async_runtime::spawn(runtime::wake_hearing(app));
        return true;
    }
    tauri::async_runtime::spawn_blocking(move || speech::available(&language))
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub async fn voice_transcribe(
    app: tauri::AppHandle,
    engine: String,
    language: String,
) -> Result<String, String> {
    if !matches!(engine.as_str(), "device" | "openai") {
        return Err("Unknown dictation service.".into());
    }
    let (id, clip) = ask(Command::Acquire).await?;
    let result = async {
        // On-device dictation never falls back to the network.
        if engine == "device" && bundled(&language) && runtime::can_hear(&app) {
            return runtime::hear(app, clip.wav(), &language).await;
        }
        if engine == "device" {
            return tauri::async_runtime::spawn_blocking(move || {
                speech::transcribe(&clip.wav(), &language)
            })
            .await
            .map_err(|_| UNAVAILABLE.to_string())?;
        }
        let key = super::provider::required_openai_key().await?;
        upload(clip, key).await
    }
    .await;
    let success = result.is_ok();
    ask(move |tx| Command::Finish(id, success, tx)).await?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_streamed_chunk_is_resampled_to_the_rate_of_the_service() {
        let taken = chunk(&[1000; 4800], 48_000);
        let bytes = STANDARD.decode(taken.audio).unwrap();
        assert_eq!(bytes.len(), 1600 * 2);
        assert_eq!(i16::from_le_bytes([bytes[0], bytes[1]]), 1000);
        assert!(chunk(&[], 44_100).audio.is_empty());
    }

    #[test]
    fn mono_capture_and_wav_header_are_bounded_and_little_endian() {
        let mut samples = vec![];
        downmix(
            &[0.0, 1.0, -1.0, -1.0, 1.0, 1.0],
            2,
            &mut samples,
            2,
            &|v| v,
        );
        assert_eq!(samples, [16384, -32768]);
        let wav = Clip {
            samples,
            rate: 16000,
        }
        .wav();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(&wav[24..28], &16000_u32.to_le_bytes());
        assert_eq!(&wav[40..], &[4, 0, 0, 0, 0, 64, 0, 128]);
    }

    #[test]
    fn the_level_covers_only_the_last_tenth_of_a_second() {
        let mut samples = vec![i16::MIN; 1600];
        samples.extend(vec![0; 1600]);
        let quiet = measure(&samples, 16000);
        assert_eq!((quiet.level, quiet.seconds), (0.0, 0.2));
        assert_eq!(measure(&samples[..1600], 16000).level, 1.0);
        assert_eq!(measure(&[], 16000).level, 0.0);
        assert!(State::Idle.level().is_err());
    }

    #[test]
    fn the_bundled_model_is_chosen_by_language_and_not_by_region() {
        assert!(bundled("pl") && bundled("pl-PL") && bundled("PT_br"));
        assert!(!bundled("ja-JP") && !bundled("tr") && !bundled(""));
    }

    #[test]
    fn stop_is_repeatable_and_failed_upload_can_be_retried() {
        let clip = Arc::new(Clip {
            samples: vec![0; 1600],
            rate: 16000,
        });
        let mut state = State::Review {
            clip,
            expires: Instant::now() + RETENTION,
            uploading: None,
        };
        assert_eq!(state.stop().unwrap(), 100);
        assert_eq!(state.stop().unwrap(), 100);
        assert!(state.acquire(1).is_ok());
        assert!(state.acquire(2).is_err());
        assert!(state.finish(2, true).is_err());
        state.finish(1, false).unwrap();
        assert!(state.acquire(3).is_ok());
        state.finish(3, true).unwrap();
        assert!(state.stop().is_err());
        assert!(State::Idle.acquire(4).is_err());
    }
}
