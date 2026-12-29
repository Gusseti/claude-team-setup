//! `POST /landing {pr, win_pid, done, repo}`: the turn to merge. One landing per repository at a time takes staging in
//! and merges, so none moves staging under another. `core/gate/land.sh` asks; the long check and the wait for the deploy are outside the turn.
//! The line lives in memory: after a restart of the app a landing asks again and sees by `turn` that it is a new one.
use crate::scheduler::Secs;
use crate::state::Shared;
use crate::ui::fmt_dur;
use axum::extract::State;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// A landing that waits and does not ask for so long has gone away. The one that has the turn may be silent.
const SILENT: Secs = crate::scheduler::QUEUE_POLL_TIMEOUT;

struct Landing {
    pr: u32,
    /// "owner/name", lower case; empty from a script that does not say, and then it stands in every repository's line.
    repo: String,
    win_pid: u32,
    /// When that process started, so another process with the same id is not taken for it. None = unreadable.
    born: Option<u64>,
    asked: Secs,
    /// It has the turn: since when, and the turn's own number.
    turn: Option<(Secs, u64)>,
}

#[derive(Debug, PartialEq)]
enum Answer {
    Yours(u64),
    Waiting { position: usize, holder: u32 },
}

fn same(a: &str, b: &str) -> bool {
    a.is_empty() || b.is_empty() || a == b
}

/// Every landing in the order it came; one waits for those before it in the same repository.
#[derive(Default)]
struct Line(Vec<Landing>);

static LINE: Mutex<Line> = Mutex::new(Line(Vec::new()));

fn line() -> MutexGuard<'static, Line> {
    LINE.lock().unwrap_or_else(|e| e.into_inner())
}

impl Line {
    /// Lines a landing up, or asks again for it. `number` becomes the turn's number when it gets the turn now.
    fn ask(
        &mut self,
        (pr, repo): (u32, &str),
        win_pid: u32,
        now: Secs,
        number: u64,
        born: &dyn Fn(u32) -> Option<u64>,
        alive: &dyn Fn(u32) -> bool,
    ) -> Answer {
        self.0.retain(|l| {
            alive(l.win_pid)
                && (l.born.is_none() || born(l.win_pid) == l.born)
                && (l.turn.is_some() || now - l.asked <= SILENT || l.win_pid == win_pid)
        });
        let i = match self.0.iter().position(|l| l.win_pid == win_pid) {
            Some(i) => i,
            None => {
                self.0.push(Landing {
                    pr,
                    repo: repo.to_ascii_lowercase(),
                    win_pid,
                    born: born(win_pid),
                    asked: now,
                    turn: None,
                });
                self.0.len() - 1
            }
        };
        self.0[i].asked = now;
        let (before, rest) = self.0.split_at_mut(i);
        let mine = &mut rest[0];
        let mut ahead = before.iter().filter(|l| same(&l.repo, &mine.repo));
        if let Some(first) = ahead.next() {
            return Answer::Waiting {
                position: 1 + ahead.count(),
                holder: first.pr,
            };
        }
        Answer::Yours(mine.turn.get_or_insert((now, number)).1)
    }

    fn done(&mut self, win_pid: u32) {
        self.0.retain(|l| l.win_pid != win_pid);
    }

    /// The landings that have the turn: (repository, PR).
    fn holders(&self) -> Vec<(String, u32)> {
        let has = self.0.iter().filter(|l| l.turn.is_some());
        has.map(|l| (l.repo.clone(), l.pr)).collect()
    }

    /// One line per turn; the repository is named only when more than one is landing.
    fn text(&self, now: Secs) -> String {
        let repos = self.0.iter().filter(|l| !l.repo.is_empty());
        let several = repos.map(|l| &l.repo).collect::<HashSet<_>>().len() > 1;
        let mut out = String::new();
        for l in self.0.iter().filter(|l| l.turn.is_some()) {
            let waiting = |w: &&Landing| w.turn.is_none() && same(&w.repo, &l.repo);
            let repo = match several && !l.repo.is_empty() {
                true => format!("{} ", l.repo),
                false => String::new(),
            };
            out += &format!(
                "Landing: {repo}#{} for {}, {} waiting\n",
                l.pr,
                fmt_dur(now - l.turn.map_or(l.asked, |t| t.0)),
                self.0.iter().filter(waiting).count()
            );
        }
        out
    }
}

/// The landings that have the turn, for the Jobs page: (repository, PR).
pub fn holders() -> Vec<(String, u32)> {
    line().holders()
}

/// The line for `slipway status`; nothing when no landing has the turn.
pub fn text(now: Secs) -> String {
    line().text(now)
}

#[derive(Deserialize)]
pub struct Body {
    pr: u32,
    win_pid: u32,
    #[serde(default)]
    repo: String,
    /// The landing gives the turn, or its place, back.
    #[serde(default)]
    done: bool,
    /// It has waited before: hold the answer until it is its turn, at most `LONG_POLL`.
    #[serde(default)]
    wait: bool,
}

pub async fn post(State(s): State<Shared>, Json(b): Json<Body>) -> Json<Value> {
    if b.done {
        line().done(b.win_pid);
        return Json(json!({"status": "ok"}));
    }
    let until = tokio::time::Instant::now() + crate::broker::LONG_POLL;
    loop {
        let number = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_micros() as u64);
        let ctl = &s.proc_ctl;
        let answer = line().ask(
            (b.pr, &b.repo),
            b.win_pid,
            s.now(),
            number,
            &|p| ctl.start_of(p),
            &|p| ctl.is_alive(p),
        );
        match answer {
            Answer::Yours(turn) => return Json(json!({"status": "yours", "turn": turn})),
            // A landing that dies tells nobody, so look again every second.
            Answer::Waiting { .. } if b.wait && tokio::time::Instant::now() < until => {
                tokio::time::sleep(Duration::from_secs(1)).await
            }
            Answer::Waiting { position, holder } => {
                return Json(json!({"status": "waiting", "position": position, "holder": holder}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// The living processes and when each started.
    #[derive(Default)]
    struct World(RefCell<HashMap<u32, u64>>);

    impl World {
        fn start(&self, pid: u32, at: u64) {
            self.0.borrow_mut().insert(pid, at);
        }
        fn end(&self, pid: u32) {
            self.0.borrow_mut().remove(&pid);
        }
        /// PR number and turn number follow from the pid and the time.
        fn ask(&self, l: &mut Line, pid: u32, now: Secs) -> Answer {
            l.ask(
                (pid * 10, ""),
                pid,
                now,
                now as u64,
                &|p| self.0.borrow().get(&p).copied(),
                &|p| self.0.borrow().contains_key(&p),
            )
        }
    }

    fn three() -> (World, Line) {
        let w = World::default();
        for pid in 1..=3 {
            w.start(pid, 100);
        }
        (w, Line::default())
    }

    fn waits(position: usize, pid: u32) -> Answer {
        Answer::Waiting {
            position,
            holder: pid * 10,
        }
    }

    #[test]
    fn one_has_the_turn_and_the_others_follow_in_order() {
        let (w, mut l) = three();
        assert_eq!(w.ask(&mut l, 1, 5.0), Answer::Yours(5));
        assert_eq!(w.ask(&mut l, 2, 6.0), waits(1, 1));
        assert_eq!(w.ask(&mut l, 3, 7.0), waits(2, 1));
        assert_eq!(
            w.ask(&mut l, 1, 8.0),
            Answer::Yours(5),
            "asking again is the same turn"
        );
        assert_eq!(l.text(65.0), "Landing: #10 for 1m 00s, 2 waiting\n");
        l.done(1);
        assert_eq!(w.ask(&mut l, 3, 9.0), waits(1, 2));
        assert_eq!(w.ask(&mut l, 2, 9.0), Answer::Yours(9));
        l.done(2);
        l.done(3);
        assert_eq!(l.text(10.0), "");
    }

    #[test]
    fn a_killed_landing_gives_its_turn_back() {
        let (w, mut l) = three();
        w.ask(&mut l, 1, 0.0);
        assert_eq!(w.ask(&mut l, 2, 1.0), waits(1, 1));
        w.end(1);
        assert_eq!(w.ask(&mut l, 2, 2.0), Answer::Yours(2));
    }

    #[test]
    fn another_process_with_the_same_id_does_not_hold_the_turn() {
        let (w, mut l) = three();
        w.ask(&mut l, 1, 0.0);
        w.ask(&mut l, 2, 1.0);
        w.start(1, 200);
        assert_eq!(w.ask(&mut l, 2, 2.0), Answer::Yours(2));
        assert_eq!(
            w.ask(&mut l, 1, 3.0),
            waits(1, 2),
            "the new process lines up behind"
        );
    }

    #[test]
    fn silence_costs_the_place_but_never_the_turn() {
        let (w, mut l) = three();
        w.ask(&mut l, 1, 0.0);
        w.ask(&mut l, 2, 0.0);
        let late = SILENT + 1.0;
        assert_eq!(
            w.ask(&mut l, 3, late),
            waits(1, 1),
            "2 was silent, 1 has it"
        );
        assert_eq!(w.ask(&mut l, 2, late), waits(2, 1));
    }

    #[test]
    fn after_a_restart_the_turn_has_another_number() {
        let (w, mut l) = three();
        let first = w.ask(&mut l, 1, 1.0);
        let mut l = Line::default();
        assert_ne!(w.ask(&mut l, 1, 50.0), first);
    }

    #[test]
    fn each_repository_has_its_own_line_and_a_script_without_one_stands_in_all() {
        let (w, mut l) = three();
        w.start(4, 100);
        let ask = |l: &mut Line, pid: u32, repo: &str| {
            let born = |p| w.0.borrow().get(&p).copied();
            l.ask((pid * 10, repo), pid, 0.0, u64::from(pid), &born, &|_| true)
        };
        assert_eq!(ask(&mut l, 1, "o/one"), Answer::Yours(1));
        assert_eq!(ask(&mut l, 2, "o/two"), Answer::Yours(2));
        assert_eq!(ask(&mut l, 3, ""), waits(2, 1), "it may be either");
        assert_eq!(ask(&mut l, 4, "O/Two"), waits(2, 2));
        let turns = [("o/one".to_string(), 10), ("o/two".to_string(), 20)];
        assert_eq!(l.holders(), turns);
        let said = "Landing: o/one #10 for 5s, 1 waiting\nLanding: o/two #20 for 5s, 2 waiting\n";
        assert_eq!(l.text(5.0), said);
    }
}
