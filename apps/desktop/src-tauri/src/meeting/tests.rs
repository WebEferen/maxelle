use super::segment::tests::{quiet, voice};
use super::segment::RATE;
use super::*;

fn nothing(_: Side, _: &SyncSender<Message>) -> Option<Capture> {
    Some(Capture::new(false, Box::new(())))
}

struct Running {
    control: SyncSender<Message>,
    shared: Arc<Shared>,
    recorder: thread::JoinHandle<()>,
}

fn start() -> Running {
    let shared = Shared::new();
    let (control, rx) = mpsc::sync_channel(256);
    let (ready, opened) = mpsc::channel();
    let (sink, state) = (control.clone(), shared.clone());
    let recorder = thread::spawn(move || record(rx, sink, state, nothing, ready, |_| {}));
    assert!(opened.recv().unwrap());
    Running {
        control,
        shared,
        recorder,
    }
}

impl Running {
    fn play(&self, side: Side, sound: &[i16]) {
        for chunk in sound.chunks(RATE / 10) {
            self.control
                .send(Message::Sound(side, chunk.to_vec()))
                .unwrap();
        }
    }
    fn lines(self) -> Vec<(i64, String, String)> {
        self.control.send(Message::Stop).unwrap();
        self.recorder.join().unwrap();
        let mut lines = Vec::new();
        let mut count = 0;
        write(
            &self.shared,
            Duration::ZERO,
            |piece| {
                count += 1;
                Ok(format!("{} {}", piece.side.name(), count))
            },
            |seq, line| {
                lines.push((seq, line.side.clone(), line.text.clone()));
                true
            },
        );
        assert_eq!(self.shared.status("m").phase, Phase::Done);
        lines
    }
}

#[test]
fn each_side_gets_its_own_lines_and_the_end_is_not_lost() {
    let running = start();
    running.play(Side::Others, &voice(1000));
    running.play(Side::Others, &quiet(1000));
    running.play(Side::You, &voice(800));
    let lines = running.lines();
    assert_eq!(
        lines,
        [
            (1, "others".into(), "others 1".into()),
            (2, "you".into(), "you 2".into())
        ]
    );
}

#[test]
fn nothing_is_taken_while_paused() {
    let running = start();
    running.play(Side::You, &voice(600));
    running.control.send(Message::Pause).unwrap();
    running.play(Side::You, &voice(3000));
    running.play(Side::Others, &voice(3000));
    running.control.send(Message::Resume).unwrap();
    let lines = running.lines();
    assert_eq!(lines.len(), 1, "{lines:?}");
}

#[test]
fn a_meeting_does_not_start_without_the_microphone() {
    let (control, rx) = mpsc::sync_channel(8);
    let (ready, opened) = mpsc::channel();
    record(rx, control, Shared::new(), |_, _| None, ready, |_| {});
    assert!(!opened.recv().unwrap());
}

#[test]
fn a_permission_given_too_late_records_nothing() {
    let (control, rx) = mpsc::sync_channel(8);
    let (ready, opened) = mpsc::channel();
    drop(opened);
    let recorder =
        thread::spawn(move || record(rx, control, Shared::new(), nothing, ready, |_| {}));
    for _ in 0..100 {
        if recorder.is_finished() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("still recording");
}

#[test]
fn a_missing_computer_sound_is_told_and_the_meeting_goes_on() {
    let (control, rx) = mpsc::sync_channel(8);
    let (ready, opened) = mpsc::channel();
    let shared = Shared::new();
    control.send(Message::Stop).unwrap();
    record(
        rx,
        control,
        shared.clone(),
        |side, _| (side == Side::You).then(|| Capture::new(false, Box::new(()))),
        ready,
        |_| {},
    );
    assert!(opened.recv().unwrap());
    assert_eq!(shared.status("m").others, Heard::Missing);
}

#[test]
fn only_plain_ids_reach_the_database() {
    assert!(known("a1-b_2.c").is_ok());
    for bad in ["", "a b", "../x", "a'--", &"x".repeat(129)] {
        assert!(known(bad).is_err(), "{bad}");
    }
}

/// Two hours of talking, fed as fast as the computer takes it, with a speech model that fails
/// now and then. Prints what it cost: `cargo test --release two_hours -- --ignored --nocapture`.
#[test]
#[ignore]
fn two_hours_stay_bounded() {
    let shared = Shared::new();
    let (control, rx) = mpsc::sync_channel(256);
    let (ready, opened) = mpsc::channel();
    let (sink, state) = (control.clone(), shared.clone());
    let recorder = thread::spawn(move || record(rx, sink, state, nothing, ready, |_| {}));
    assert!(opened.recv().unwrap());
    let writer = {
        let shared = shared.clone();
        thread::spawn(move || {
            let store = Store::open(std::path::Path::new(":memory:")).unwrap();
            let (mut calls, mut saved) = (0, 0);
            write(
                &shared,
                Duration::ZERO,
                |_| {
                    calls += 1;
                    if calls % 97 < 3 {
                        return Err(Failure::Broken);
                    }
                    Ok("We should ship the offer on Friday and ask them about the budget.".into())
                },
                |_, line| {
                    saved += 1;
                    store.add_meeting_line("long", line).is_ok()
                },
            );
            (saved, store.meeting_lines("long", 0).unwrap().len())
        })
    };
    let turn = [voice(4000), quiet(1000)].concat();
    let before = Instant::now();
    let mut most_waiting = 0;
    for turns in 0..2 * 60 * 60 / 5 {
        let side = if turns % 2 == 0 {
            Side::You
        } else {
            Side::Others
        };
        for chunk in turn.chunks(RATE / 10) {
            control.send(Message::Sound(side, chunk.to_vec())).unwrap();
        }
        most_waiting = most_waiting.max(shared.backlog.seconds_waiting());
    }
    control.send(Message::Stop).unwrap();
    recorder.join().unwrap();
    let (saved, first_page) = writer.join().unwrap();
    println!(
        "{saved} lines in {:.1} s, at most {most_waiting} s of speech waiting",
        before.elapsed().as_secs_f32()
    );
    assert!(saved >= 1400);
    assert_eq!(first_page, 500);
    assert!(most_waiting <= (backlog::MOST / RATE) as u64);
}
