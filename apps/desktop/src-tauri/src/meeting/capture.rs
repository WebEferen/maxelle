//! Opens the two sources of a meeting. Sound goes to the recorder as 16 kHz mono and nowhere else.
use std::sync::mpsc::SyncSender;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, SizedSample, Stream, StreamConfig, SupportedStreamConfig};

use super::segment::{Resample, Side, RATE};
use super::Message;

pub struct Capture {
    /// Sends sound also while it is quiet, so a long silence means it broke.
    pub continuous: bool,
    _open: Box<dyn std::any::Any>,
}

impl Capture {
    pub fn new(continuous: bool, open: Box<dyn std::any::Any>) -> Self {
        Self {
            continuous,
            _open: open,
        }
    }
}

/// Collects a tenth of a second and hands it on without ever waiting.
fn collector(side: Side, rate: u32, sink: SyncSender<Message>) -> impl FnMut(f32) + Send {
    let mut resample = Resample::new(rate);
    let mut chunk = Vec::with_capacity(RATE / 10);
    move |sample| {
        resample.push(sample, &mut chunk);
        if chunk.len() >= RATE / 10 {
            let full = std::mem::replace(&mut chunk, Vec::with_capacity(RATE / 10));
            let _ = sink.try_send(Message::Sound(side, full));
        }
    }
}

fn stream<T: SizedSample + 'static>(
    device: &Device,
    config: &StreamConfig,
    side: Side,
    sink: SyncSender<Message>,
    to_float: fn(T) -> f32,
) -> Option<Stream> {
    let channels = usize::from(config.channels);
    let fault = sink.clone();
    let mut take = collector(side, config.sample_rate.0, sink);
    let stream = device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                for frame in data.chunks_exact(channels) {
                    let sum: f32 = frame.iter().map(|&s| to_float(s)).sum();
                    take(sum / channels as f32);
                }
            },
            move |_| {
                let _ = fault.try_send(Message::Fault(side));
            },
            None,
        )
        .ok()?;
    stream.play().ok()?;
    Some(stream)
}

fn open(
    device: &Device,
    supported: SupportedStreamConfig,
    side: Side,
    sink: &SyncSender<Message>,
) -> Option<Stream> {
    let format = supported.sample_format();
    let config: StreamConfig = supported.into();
    if !(1..=64).contains(&config.channels) {
        return None;
    }
    let sink = sink.clone();
    match format {
        SampleFormat::F32 => stream::<f32>(device, &config, side, sink, |v| v),
        SampleFormat::I16 => stream::<i16>(device, &config, side, sink, |v| f32::from(v) / 32768.0),
        SampleFormat::I32 => {
            stream::<i32>(device, &config, side, sink, |v| v as f32 / 2_147_483_648.0)
        }
        SampleFormat::U16 => stream::<u16>(device, &config, side, sink, |v| {
            f32::from(v) / 32768.0 - 1.0
        }),
        _ => None,
    }
}

pub fn microphone(sink: &SyncSender<Message>) -> Option<Capture> {
    let device = cpal::default_host().default_input_device()?;
    let config = device.default_input_config().ok()?;
    let open = open(&device, config, Side::You, sink)?;
    Some(Capture::new(true, Box::new(open)))
}

/// What the others say: everything this computer plays.
#[cfg(target_os = "macos")]
pub fn computer(sink: &SyncSender<Message>) -> Option<Capture> {
    let sink = sink.clone();
    let tap = super::tap::Tap::start(move |rate| Box::new(collector(Side::Others, rate, sink)))?;
    Some(Capture::new(true, Box::new(tap)))
}

/// An input stream on an output device is WASAPI loopback. It is silent when nothing plays.
#[cfg(windows)]
pub fn computer(sink: &SyncSender<Message>) -> Option<Capture> {
    let device = cpal::default_host().default_output_device()?;
    let config = device.default_output_config().ok()?;
    let open = open(&device, config, Side::Others, sink)?;
    Some(Capture::new(false, Box::new(open)))
}

/// The monitor source of PipeWire or PulseAudio is out of reach of the ALSA host.
#[cfg(not(any(target_os = "macos", windows)))]
pub fn computer(_sink: &SyncSender<Message>) -> Option<Capture> {
    None
}

/// Changes when sound goes to another device, such as headphones that were just put on.
pub fn output() -> Option<String> {
    #[cfg(target_os = "macos")]
    return super::tap::output().map(|id| id.to_string());
    #[cfg(not(target_os = "macos"))]
    return cpal::default_host()
        .default_output_device()
        .and_then(|device| device.name().ok());
}

pub fn input() -> Option<String> {
    cpal::default_host()
        .default_input_device()
        .and_then(|device| device.name().ok())
}
