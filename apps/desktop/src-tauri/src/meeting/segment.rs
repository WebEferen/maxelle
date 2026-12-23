//! Cuts a running stream of one side of a meeting into pieces at pauses. Pure, so it is tested
//! with made up sound.

pub const RATE: usize = 16_000;
const FRAME: usize = RATE * 30 / 1000;
const FRAME_MS: u64 = 30;
/// Sound kept from before the first loud frame, so the first syllable is not cut off.
const LEAD: usize = RATE * 3 / 10;
/// Silence that ends a piece.
const PAUSE_MS: u64 = 700;
/// From this length a shorter pause is enough, and at the second one the piece is cut anyway.
const LONG: usize = RATE * 18;
const SHORT_PAUSE_MS: u64 = 240;
pub const LONGEST: usize = RATE * 28;
/// Pieces with less voice than this are clicks and keys.
const LEAST_VOICE_MS: u64 = 250;
/// Sound that arrives this much later than it should has a hole before it.
const HOLE_MS: u64 = 600;
const QUIETEST: f32 = 0.006;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    You,
    Others,
}

impl Side {
    pub fn name(self) -> &'static str {
        match self {
            Side::You => "you",
            Side::Others => "others",
        }
    }
}

pub struct Piece {
    pub side: Side,
    /// Milliseconds since the meeting started.
    pub from: u64,
    pub to: u64,
    pub samples: Vec<i16>,
}

/// Turns mono sound of any rate into the 16 kHz the speech model takes.
pub struct Resample {
    step: f64,
    at: f64,
    sum: f32,
    count: u32,
}

impl Resample {
    pub fn new(rate: u32) -> Self {
        Self {
            step: RATE as f64 / f64::from(rate.max(1)),
            at: 0.0,
            sum: 0.0,
            count: 0,
        }
    }

    pub fn push(&mut self, sample: f32, out: &mut Vec<i16>) {
        self.sum += sample;
        self.count += 1;
        self.at += self.step;
        if self.at < 1.0 {
            return;
        }
        let value = (self.sum / self.count as f32).clamp(-1.0, 1.0);
        while self.at >= 1.0 {
            out.push((value * 32767.0) as i16);
            self.at -= 1.0;
        }
        self.sum = 0.0;
        self.count = 0;
    }
}

pub struct Cutter {
    side: Side,
    /// The loudness of the room or the line when nobody talks.
    floor: f32,
    waiting: Vec<i16>,
    lead: Vec<i16>,
    piece: Vec<i16>,
    from: u64,
    voiced_ms: u64,
    silent_ms: u64,
    /// When the sound handled so far ended.
    until: Option<u64>,
}

impl Cutter {
    pub fn new(side: Side) -> Self {
        Self {
            side,
            floor: 0.002,
            waiting: Vec::with_capacity(FRAME * 2),
            lead: Vec::new(),
            piece: Vec::new(),
            from: 0,
            voiced_ms: 0,
            silent_ms: 0,
            until: None,
        }
    }

    /// Takes sound that ended at `now`. Returns true when somebody was heard in it.
    pub fn push(&mut self, sound: &[i16], now: u64, done: &mut Vec<Piece>) -> bool {
        let length = (sound.len() * 1000 / RATE) as u64;
        let began = now.saturating_sub(length);
        if self.until.is_some_and(|until| began > until + HOLE_MS) {
            self.flush(done);
        }
        let mut at = match self.until {
            Some(until) if began <= until + HOLE_MS => until,
            _ => began,
        };
        at = at.saturating_sub((self.waiting.len() * 1000 / RATE) as u64);
        self.until = Some(at + (((self.waiting.len() + sound.len()) * 1000 / RATE) as u64));
        self.waiting.extend_from_slice(sound);
        let mut heard = false;
        let mut used = 0;
        while self.waiting.len() - used >= FRAME {
            let frame: [i16; FRAME] = self.waiting[used..used + FRAME]
                .try_into()
                .expect("a whole frame");
            heard |= self.frame(&frame, at, done);
            used += FRAME;
            at += FRAME_MS;
        }
        self.waiting.drain(..used);
        heard
    }

    fn frame(&mut self, frame: &[i16], at: u64, done: &mut Vec<Piece>) -> bool {
        let loudness = (frame
            .iter()
            .map(|&s| (f32::from(s) / 32768.0).powi(2))
            .sum::<f32>()
            / frame.len() as f32)
            .sqrt();
        let voiced = loudness > (self.floor * 3.0).max(QUIETEST);
        // Falls fast and rises slowly, so speech does not become the new silence.
        self.floor = if loudness < self.floor {
            (self.floor + loudness) / 2.0
        } else {
            (self.floor * 1.001).min(loudness).min(0.05)
        }
        .max(0.0005);
        if self.piece.is_empty() {
            if !voiced {
                self.lead.extend_from_slice(frame);
                let extra = self.lead.len().saturating_sub(LEAD);
                self.lead.drain(..extra);
                return false;
            }
            self.from = at.saturating_sub((self.lead.len() * 1000 / RATE) as u64);
            self.piece.append(&mut self.lead);
        }
        self.piece.extend_from_slice(frame);
        if voiced {
            self.voiced_ms += FRAME_MS;
            self.silent_ms = 0;
        } else {
            self.silent_ms += FRAME_MS;
        }
        let pause = if self.piece.len() >= LONG {
            SHORT_PAUSE_MS
        } else {
            PAUSE_MS
        };
        if self.silent_ms >= pause || self.piece.len() >= LONGEST {
            self.close(done);
        }
        voiced
    }

    fn close(&mut self, done: &mut Vec<Piece>) {
        let samples = std::mem::take(&mut self.piece);
        let voiced = std::mem::take(&mut self.voiced_ms);
        self.silent_ms = 0;
        if voiced >= LEAST_VOICE_MS {
            done.push(Piece {
                side: self.side,
                from: self.from,
                to: self.from + (samples.len() * 1000 / RATE) as u64,
                samples,
            });
        }
    }

    /// Ends the piece in progress, when the sound stops.
    pub fn flush(&mut self, done: &mut Vec<Piece>) {
        self.close(done);
        self.waiting.clear();
        self.lead.clear();
        self.until = None;
    }

    /// Some sources send nothing while it is quiet.
    pub fn idle(&mut self, now: u64, done: &mut Vec<Piece>) {
        if self.until.is_some_and(|until| now > until + HOLE_MS * 2) {
            self.flush(done);
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A tone with a slow swell, which is loud the way speech is.
    pub fn voice(ms: usize) -> Vec<i16> {
        (0..RATE * ms / 1000)
            .map(|i| {
                let t = i as f32 / RATE as f32;
                let swell = 0.6 + 0.4 * (t * 9.0).sin();
                ((t * 220.0 * std::f32::consts::TAU).sin() * swell * 6000.0) as i16
            })
            .collect()
    }
    pub fn quiet(ms: usize) -> Vec<i16> {
        (0..RATE * ms / 1000)
            .map(|i| if i % 2 == 0 { 12 } else { -12 })
            .collect()
    }

    /// Feeds sound in chunks of 10 ms, as a device would.
    fn feed(cutter: &mut Cutter, sound: &[i16], at: &mut u64, done: &mut Vec<Piece>) {
        for chunk in sound.chunks(RATE / 100) {
            *at += (chunk.len() * 1000 / RATE) as u64;
            cutter.push(chunk, *at, done);
        }
    }

    #[test]
    fn a_pause_ends_a_piece_and_times_point_into_the_meeting() {
        let (mut cutter, mut at, mut done) = (Cutter::new(Side::Others), 0, Vec::new());
        for sound in [
            quiet(2000),
            voice(1500),
            quiet(1500),
            voice(900),
            quiet(1500),
        ] {
            feed(&mut cutter, &sound, &mut at, &mut done);
        }
        assert_eq!(done.len(), 2);
        assert!((1600..=2000).contains(&done[0].from), "{}", done[0].from);
        assert!((4100..=4500).contains(&done[0].to), "{}", done[0].to);
        assert!((4600..=5000).contains(&done[1].from), "{}", done[1].from);
        assert_eq!(done[0].side, Side::Others);
    }

    #[test]
    fn long_speech_is_cut_and_nothing_grows_without_end() {
        let (mut cutter, mut at, mut done) = (Cutter::new(Side::You), 0, Vec::new());
        feed(&mut cutter, &voice(100_000), &mut at, &mut done);
        assert!(done.len() >= 3);
        assert!(done
            .iter()
            .all(|piece| piece.samples.len() <= LONGEST + FRAME));
        assert!(cutter.piece.len() <= LONGEST + FRAME && cutter.lead.len() <= LEAD);
    }

    #[test]
    fn silence_and_clicks_give_nothing() {
        let (mut cutter, mut at, mut done) = (Cutter::new(Side::You), 0, Vec::new());
        for sound in [quiet(5000), voice(90), quiet(5000), vec![0; RATE * 5]] {
            feed(&mut cutter, &sound, &mut at, &mut done);
        }
        cutter.flush(&mut done);
        assert!(done.is_empty());
    }

    #[test]
    fn a_hole_in_the_sound_ends_the_piece_and_keeps_the_clock() {
        let (mut cutter, mut at, mut done) = (Cutter::new(Side::Others), 0, Vec::new());
        feed(&mut cutter, &voice(1000), &mut at, &mut done);
        cutter.idle(at + 100, &mut done);
        assert!(done.is_empty());
        at += 30_000;
        feed(&mut cutter, &voice(1000), &mut at, &mut done);
        cutter.idle(at + 2000, &mut done);
        assert_eq!(done.len(), 2);
        assert!(done[1].from >= 30_900, "{}", done[1].from);
    }

    #[test]
    fn any_device_rate_becomes_sixteen_thousand() {
        for rate in [8000, 16_000, 44_100, 48_000, 96_000] {
            let (mut resample, mut out) = (Resample::new(rate), Vec::new());
            for _ in 0..rate {
                resample.push(0.5, &mut out);
            }
            assert!(out.len().abs_diff(RATE) <= 1, "{rate}: {}", out.len());
            assert_eq!(out[100], 16383);
        }
    }
}
