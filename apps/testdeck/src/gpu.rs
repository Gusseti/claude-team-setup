//! The graphics card (issue #32): what `nvidia-smi` says of it, and when it counts as full. It is read on a thread of
//! its own, as the answer can take a second. A PC where it says nothing has no card here, and no job waits
//! for one; only until the first question has ended a card job waits (`ASKING_AT_MOST`), as that is not known before.
//! `core/gate/gpu-turn.sh` has the same rules for the queue without this app.
use serde::Serialize;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Card {
    /// How busy it is, in percent.
    pub load: f32,
    pub used_gb: f32,
    pub total_gb: f32,
}

impl Card {
    /// The first line of `--query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits`.
    pub fn parse(text: &str) -> Option<Card> {
        let mut n = text.lines().next()?.split(',');
        let mut next = || n.next()?.trim().parse::<f32>().ok();
        let (load, used, total) = (next()?, next()?, next()?);
        (total > 0.0).then(|| Card {
            load,
            used_gb: used / 1024.0,
            total_gb: total / 1024.0,
        })
    }

    /// Less than a fifth of its memory is free, or it is 90 % busy while no job of ours holds it (`held`): a new job
    /// waits for the other programs.
    pub fn full(&self, held: bool) -> bool {
        (!held && self.load >= 90.0) || (self.total_gb - self.used_gb) * 5.0 < self.total_gb
    }

    pub fn words(&self) -> String {
        format!(
            "{:.0} % busy, {:.1} of {:.1} GB of its memory used",
            self.load, self.used_gb, self.total_gb
        )
    }
}

const EVERY: Duration = Duration::from_secs(5);
const ANSWER_WITHIN: Duration = Duration::from_secs(5);
/// After this long without a first answer card jobs no longer wait for it: `read` has no limit of its own where the
/// program does not end when killed, or a child of it holds its output open.
const ASKING_AT_MOST: Duration = ANSWER_WITHIN.saturating_add(Duration::from_secs(1));
/// A reading older than this says nothing any more.
const STALE: Duration = Duration::from_secs(60);

/// One question to `program`; None when it is not there, fails, hangs or says something else.
pub fn read(program: &str) -> Option<Card> {
    let mut cmd = Command::new(program);
    cmd.args([
        "--query-gpu=utilization.gpu,memory.used,memory.total",
        "--format=csv,noheader,nounits",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().ok()?;
    let from = Instant::now();
    // The answer is a few bytes, so the program never waits for a reader.
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if from.elapsed() < ANSWER_WITHIN => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut text = String::new();
    child.stdout.take()?.read_to_string(&mut text).ok()?;
    status.success().then(|| Card::parse(&text))?
}

/// None until the first question has ended, then the last reading, None where there was none yet.
type Reading = Option<Option<(Instant, Card)>>;

/// The last reading of the thread that asks every few seconds.
pub struct Watch {
    last: Arc<Mutex<Reading>>,
    /// When the first question was asked.
    from: Instant,
}

impl Default for Watch {
    fn default() -> Self {
        // TEAM_NVIDIA_SMI stands in for the program (tests).
        Self::asking(std::env::var("TEAM_NVIDIA_SMI").unwrap_or_else(|_| "nvidia-smi".into()))
    }
}

impl Watch {
    fn asking(program: String) -> Self {
        let last = Arc::new(Mutex::new(Reading::None));
        let to = Arc::downgrade(&last);
        std::thread::spawn(move || {
            // Ends with its `Watch`.
            while let Some(last) = to.upgrade() {
                let card = read(&program).map(|card| (Instant::now(), card));
                let mut kept = last.lock().unwrap_or_else(|e| e.into_inner());
                // A question without an answer keeps the reading before it.
                *kept = Some(card.or(kept.flatten()));
                drop(kept);
                drop(last);
                std::thread::sleep(EVERY);
            }
        });
        Self {
            last,
            from: Instant::now(),
        }
    }

    /// None until the first question has ended, with an answer or without, `ASKING_AT_MOST` at most: whether there is
    /// a card is not known yet. Then the reading, None where there is none.
    pub fn card(&self) -> Option<Option<Card>> {
        let last = *self.last.lock().unwrap_or_else(|e| e.into_inner());
        match last {
            Some(reading) => Some(
                reading
                    .filter(|(at, _)| at.elapsed() < STALE)
                    .map(|(_, card)| card),
            ),
            None => (self.from.elapsed() >= ASKING_AT_MOST).then_some(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_of_nvidia_smi_is_read_and_everything_else_is_no_card() {
        let card = Card::parse("97, 9300, 10240\r\n3, 1, 2\r\n").unwrap();
        assert_eq!(card.words(), "97 % busy, 9.1 of 10.0 GB of its memory used");
        for other in [
            "",
            "[N/A], 1, 2",
            "No devices were found",
            "1, 2",
            "1, 2, 0",
        ] {
            assert_eq!(Card::parse(other), None, "{other}");
        }
        assert_eq!(read("no-such-nvidia-smi"), None);
    }

    #[test]
    fn nothing_is_known_of_the_card_until_the_first_question_has_ended() {
        let watch = Watch::asking("no-such-nvidia-smi".into());
        let from = Instant::now();
        while watch.card().is_none() {
            assert!(
                from.elapsed() < ANSWER_WITHIN * 2,
                "the first question never ended"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(watch.card(), Some(None), "a failure says there is no card");
    }

    #[test]
    fn a_first_question_that_never_ends_holds_no_card_job() {
        // No thread behind it: the question asked `ago` has not come back and never will.
        let asked = |ago| Watch {
            last: Default::default(),
            from: Instant::now() - ago,
        };
        assert_eq!(asked(Duration::ZERO).card(), None);
        assert_eq!(
            asked(ANSWER_WITHIN).card(),
            None,
            "its answer may be on the way"
        );
        assert_eq!(asked(ANSWER_WITHIN * 2).card(), Some(None));
    }

    #[test]
    fn full_is_little_memory_free_or_a_load_that_is_not_ours() {
        let card = |load, used_gb| Card {
            load,
            used_gb,
            total_gb: 10.0,
        };
        assert!(!card(89.0, 8.0).full(false));
        assert!(card(90.0, 1.0).full(false));
        assert!(
            !card(100.0, 1.0).full(true),
            "the load of the job that holds it"
        );
        assert!(card(0.0, 8.1).full(true), "memory counts whoever holds it");
    }

    #[test]
    #[cfg(windows)]
    fn a_program_is_asked_and_a_failing_one_says_nothing() {
        let dir = std::env::temp_dir().join(format!("testdeck-gpu-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _scratch = crate::mirror::Scratch(dir.clone());
        let ask = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, format!("@echo off\r\n{body}\r\n")).unwrap();
            read(path.to_str().unwrap())
        };
        assert_eq!(
            ask("ok.cmd", "echo 5, 1024, 10240").map(|c| c.used_gb),
            Some(1.0)
        );
        assert_eq!(ask("bad.cmd", "echo 5, 1024, 10240\r\nexit /b 9"), None);
    }
}
