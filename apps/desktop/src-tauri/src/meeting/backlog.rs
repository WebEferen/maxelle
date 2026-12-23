//! Pieces that wait for the speech model. Bounded, and it survives the model failing.
use std::collections::VecDeque;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use super::segment::{Piece, Side, RATE};

/// Twenty minutes of speech, about 38 MB.
pub const MOST: usize = RATE * 60 * 20;
/// Waits between tries of one piece. A speech process that died starts again with the next call.
const TRIES: [u64; 6] = [1, 3, 10, 20, 45, 60];
pub const SKIPPED: &str = "[A part here could not be written down]";

#[derive(Default)]
struct Queue {
    pieces: VecDeque<Piece>,
    samples: usize,
    /// Where speech was dropped because the computer could not keep up.
    lost: Option<(u64, u64)>,
    closed: bool,
    dropped: bool,
}

pub struct Backlog {
    queue: Mutex<Queue>,
    more: Condvar,
    most: usize,
}

#[derive(Debug, PartialEq)]
pub struct Line {
    pub from: u64,
    pub to: u64,
    pub side: Side,
    pub text: String,
}

pub enum Failure {
    /// The piece held no words.
    Nothing,
    Broken,
}

impl Backlog {
    pub fn new(most: usize) -> Self {
        Self {
            queue: Mutex::default(),
            more: Condvar::new(),
            most,
        }
    }

    fn queue(&self) -> std::sync::MutexGuard<'_, Queue> {
        self.queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn push(&self, piece: Piece) {
        let mut queue = self.queue();
        queue.samples += piece.samples.len();
        queue.pieces.push_back(piece);
        while queue.samples > self.most && queue.pieces.len() > 1 {
            let old = queue.pieces.pop_front().expect("more than one");
            queue.samples -= old.samples.len();
            queue.lost = Some((queue.lost.map_or(old.from, |lost| lost.0), old.to));
        }
        self.more.notify_all();
    }

    /// No more pieces come. What waits is still written down.
    pub fn close(&self) {
        self.queue().closed = true;
        self.more.notify_all();
    }

    /// The meeting is deleted, so nothing that waits is wanted.
    pub fn discard(&self) {
        let mut queue = self.queue();
        queue.pieces.clear();
        queue.samples = 0;
        queue.lost = None;
        queue.closed = true;
        queue.dropped = true;
        self.more.notify_all();
    }

    pub fn seconds_waiting(&self) -> u64 {
        (self.queue().samples / RATE) as u64
    }

    fn next(&self) -> Option<(Option<(u64, u64)>, Piece)> {
        let mut queue = self.queue();
        loop {
            if let Some(piece) = queue.pieces.pop_front() {
                queue.samples -= piece.samples.len();
                return Some((queue.lost.take(), piece));
            }
            if queue.closed {
                return None;
            }
            queue = self
                .more
                .wait(queue)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }

    /// False when the meeting was discarded during the wait.
    fn pause(&self, time: Duration) -> bool {
        let queue = self.queue();
        let (queue, _) = self
            .more
            .wait_timeout_while(queue, time, |queue| !queue.dropped)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        !queue.dropped
    }

    /// Writes down piece after piece until the backlog is closed and empty.
    pub fn work(
        &self,
        unit: Duration,
        mut hear: impl FnMut(&Piece) -> Result<String, Failure>,
        mut save: impl FnMut(Line),
        mut trouble: impl FnMut(bool),
    ) {
        while let Some((lost, piece)) = self.next() {
            if let Some((from, to)) = lost {
                save(Line {
                    from,
                    to,
                    side: piece.side,
                    text: SKIPPED.into(),
                });
            }
            let mut tries = TRIES.iter();
            let text = loop {
                match hear(&piece) {
                    Ok(text) => {
                        trouble(false);
                        break Some(text);
                    }
                    Err(Failure::Nothing) => break None,
                    Err(Failure::Broken) => {
                        trouble(true);
                        match tries.next() {
                            Some(&wait) if self.pause(unit * wait as u32) => {}
                            Some(_) => return,
                            None => break Some(SKIPPED.into()),
                        }
                    }
                }
            };
            if self.queue().dropped {
                return;
            }
            if let Some(text) = text.filter(|text| !text.trim().is_empty()) {
                save(Line {
                    from: piece.from,
                    to: piece.to,
                    side: piece.side,
                    text: text.trim().into(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(from: u64, seconds: usize) -> Piece {
        Piece {
            side: Side::Others,
            from,
            to: from + seconds as u64 * 1000,
            samples: vec![0; RATE * seconds],
        }
    }
    fn run(backlog: &Backlog, hear: impl FnMut(&Piece) -> Result<String, Failure>) -> Vec<Line> {
        let mut lines = Vec::new();
        backlog.work(Duration::ZERO, hear, |line| lines.push(line), |_| {});
        lines
    }

    #[test]
    fn a_full_backlog_drops_the_oldest_and_says_where() {
        let backlog = Backlog::new(RATE * 25);
        for start in [0, 10_000, 20_000, 30_000] {
            backlog.push(piece(start, 10));
        }
        assert_eq!(backlog.seconds_waiting(), 20);
        backlog.close();
        let lines = run(&backlog, |piece| Ok(format!("at {}", piece.from)));
        assert_eq!(
            lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(),
            [SKIPPED, "at 20000", "at 30000"]
        );
        assert_eq!((lines[0].from, lines[0].to), (0, 20_000));
    }

    #[test]
    fn a_crashed_speech_process_gets_the_same_piece_again() {
        let backlog = Backlog::new(MOST);
        backlog.push(piece(0, 1));
        backlog.push(piece(1000, 1));
        backlog.close();
        let mut calls = 0;
        let lines = run(&backlog, |piece| {
            calls += 1;
            if calls < 4 {
                Err(Failure::Broken)
            } else {
                Ok(format!("at {}", piece.from))
            }
        });
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text, "at 0");
    }

    #[test]
    fn a_piece_that_never_works_is_marked_and_the_next_one_goes_on() {
        let backlog = Backlog::new(MOST);
        backlog.push(piece(0, 1));
        backlog.push(piece(1000, 1));
        backlog.push(piece(2000, 1));
        backlog.close();
        let lines = run(&backlog, |piece| match piece.from {
            0 => Err(Failure::Broken),
            1000 => Err(Failure::Nothing),
            _ => Ok(" Fine. ".into()),
        });
        assert_eq!(
            lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(),
            [SKIPPED, "Fine."]
        );
    }

    #[test]
    fn discarding_stops_a_wait_and_saves_nothing_more() {
        let backlog = std::sync::Arc::new(Backlog::new(MOST));
        backlog.push(piece(0, 1));
        let other = backlog.clone();
        let worker = std::thread::spawn(move || {
            let mut lines = 0;
            other.work(
                Duration::from_secs(60),
                |_| Err(Failure::Broken),
                |_| lines += 1,
                |_| {},
            );
            lines
        });
        std::thread::sleep(Duration::from_millis(50));
        backlog.discard();
        assert_eq!(worker.join().unwrap(), 0);
    }
}
