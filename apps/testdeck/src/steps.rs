//! `POST /landing/step`: where each landing is, for the Jobs page only; `changes.rs` has the steps before it. Nothing
//! here gives, takes or holds the turn to merge (`landing.rs` does that). `core/gate/land.sh` reports at each step; the
//! list lives in memory and is bounded.
use crate::scheduler::Secs;
use crate::state::Shared;
use axum::extract::State;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

/// A stopped landing stays so long, or until the same PR starts again.
const STOPPED_STAYS: Secs = 2.0 * 3600.0;
const MOST_STOPPED: usize = 3;
/// Far more landings than a PC runs at once: a bound against a broken sender.
const MOST_OPEN: usize = 20;
const ENDED: &str = "its process ended";

/// The steps the page shows, in their order. A landing begins at Check.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Step {
    Start,
    Build,
    Test,
    Review,
    #[default]
    Check,
    Turn,
    Merge,
    Live,
}

impl Step {
    pub const ALL: [Step; 8] = [
        Step::Start,
        Step::Build,
        Step::Test,
        Step::Review,
        Step::Check,
        Step::Turn,
        Step::Merge,
        Step::Live,
    ];

    pub fn word(self) -> &'static str {
        match self {
            Step::Start => "Start",
            Step::Build => "Build",
            Step::Test => "Test",
            Step::Review => "Review",
            Step::Check => "Check",
            Step::Turn => "Turn",
            Step::Merge => "Merge",
            Step::Live => "Live",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Said {
    Check,
    Turn,
    Merge,
    Live,
    Done,
    Stopped,
}

#[derive(Deserialize)]
pub struct Body {
    pr: u32,
    win_pid: u32,
    step: Said,
    #[serde(default)]
    title: String,
    #[serde(default)]
    team: String,
    /// The folder name of the worktree; empty before the script found it.
    #[serde(default)]
    folder: String,
    /// Where a stopped one stopped, and what the script said.
    #[serde(default)]
    place: String,
    #[serde(default)]
    message: String,
}

#[derive(Clone, Debug)]
pub struct Stop {
    pub at: Secs,
    /// The place of the script's `stop`, "live" for merged and not live, "process" for one that ended without a word.
    pub place: String,
    pub message: String,
}

#[derive(Clone, Debug)]
pub struct Landing {
    pub pr: u32,
    pub title: String,
    /// The team as the page names it: its batch, else the worktree folder.
    pub team: String,
    pub folder: String,
    win_pid: u32,
    /// When that process started, so another process with the same id is not taken for it. None = unreadable.
    born: Option<u64>,
    /// When it first reported.
    pub since: Secs,
    pub step: Step,
    pub stop: Option<Stop>,
}

#[derive(Default)]
pub struct Landings(Vec<Landing>);

impl Landings {
    pub(crate) fn report(
        &mut self,
        b: Body,
        now: Secs,
        born: &dyn Fn(u32) -> Option<u64>,
        alive: &dyn Fn(u32) -> bool,
    ) {
        let at = self.0.iter().position(|l| l.pr == b.pr);
        if matches!(b.step, Said::Done) {
            if let Some(i) = at {
                self.0.remove(i);
            }
            return;
        }
        let born_now = born(b.win_pid);
        // The same landing goes on only in the same process; a stopped one has ended.
        let same = |l: &Landing| l.win_pid == b.win_pid && l.born == born_now && l.stop.is_none();
        let i = match at {
            Some(i) if same(&self.0[i]) => i,
            _ => {
                if let Some(i) = at {
                    self.0.remove(i);
                }
                self.0.push(Landing {
                    pr: b.pr,
                    title: String::new(),
                    team: String::new(),
                    folder: String::new(),
                    win_pid: b.win_pid,
                    born: born_now,
                    since: now,
                    step: Step::Check,
                    stop: None,
                });
                self.0.len() - 1
            }
        };
        let l = &mut self.0[i];
        if !b.title.is_empty() {
            l.title = short(b.title, 200);
        }
        if !b.folder.is_empty() {
            l.folder = short(b.folder, 200);
        }
        // The batch of the folder, else of the team the script names, else the folder, as a job is named.
        l.team =
            crate::naming::batch_name(&[&l.folder, &b.team]).unwrap_or_else(|| l.folder.clone());
        match b.step {
            Said::Check => l.step = Step::Check,
            Said::Turn => l.step = Step::Turn,
            Said::Merge => l.step = Step::Merge,
            Said::Live => l.step = Step::Live,
            Said::Stopped => {
                l.stop = Some(Stop {
                    at: now,
                    place: short(b.place, 40),
                    message: short(b.message, 1000),
                })
            }
            Said::Done => {}
        }
        self.sweep(now, born, alive);
    }

    /// A landing whose process ended without a word is stopped; old stopped ones leave.
    pub fn sweep(
        &mut self,
        now: Secs,
        born: &dyn Fn(u32) -> Option<u64>,
        alive: &dyn Fn(u32) -> bool,
    ) {
        for l in self.0.iter_mut().filter(|l| l.stop.is_none()) {
            if !alive(l.win_pid) || (l.born.is_some() && born(l.win_pid) != l.born) {
                l.stop = Some(Stop {
                    at: now,
                    place: "process".into(),
                    message: ENDED.into(),
                });
            }
        }
        // Of the stopped ones the last few stay, of the others the newest.
        let mut stopped: Vec<Secs> = self
            .0
            .iter()
            .filter_map(|l| l.stop.as_ref().map(|s| s.at))
            .collect();
        stopped.sort_by(|a, b| b.total_cmp(a));
        let oldest_stop = stopped.get(MOST_STOPPED - 1).copied().unwrap_or(0.0);
        self.0.retain(|l| {
            l.stop
                .as_ref()
                .is_none_or(|s| now - s.at <= STOPPED_STAYS && s.at >= oldest_stop)
        });
        let mut open = self.0.iter().filter(|l| l.stop.is_none()).count();
        self.0.retain(|l| {
            let drop = l.stop.is_none() && open > MOST_OPEN;
            open -= usize::from(drop);
            !drop
        });
    }

    /// The order of the page: stopped first, then the others, each oldest first.
    pub fn list(&self) -> Vec<Landing> {
        let mut list = self.0.clone();
        list.sort_by(|a, b| {
            (a.stop.is_none().cmp(&b.stop.is_none())).then(a.since.total_cmp(&b.since))
        });
        list
    }
}

fn short(mut text: String, most: usize) -> String {
    if let Some((end, _)) = text.char_indices().nth(most) {
        text.truncate(end);
    }
    text
}

pub async fn post(State(s): State<Shared>, Json(b): Json<Body>) -> Json<Value> {
    let ctl = &s.proc_ctl;
    let now = s.now();
    let now_unix = s.to_unix(now);
    let mut c = s.lock();
    let was = c.landings.list().into_iter().find(|l| l.pr == b.pr);
    if let (Said::Done, Some(l)) = (b.step, was) {
        c.changes.landed(&l.folder, now_unix);
    }
    c.landings
        .report(b, now, &|p| ctl.start_of(p), &|p| ctl.is_alive(p));
    drop(c);
    s.repaint();
    Json(json!({"status": "ok"}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// The list, and the living processes with when each started.
    #[derive(Default)]
    struct World {
        list: Landings,
        processes: RefCell<HashMap<u32, u64>>,
    }

    impl World {
        fn start(&self, pid: u32, at: u64) {
            self.processes.borrow_mut().insert(pid, at);
        }

        fn end(&self, pid: u32) {
            self.processes.borrow_mut().remove(&pid);
        }

        fn say(&mut self, now: Secs, pr: u32, pid: u32, more: Value) {
            let mut body = json!({"pr": pr, "win_pid": pid, "title": format!("Change {pr}"),
                "team": "", "folder": format!("wb{pr}-x")});
            body.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            let body = serde_json::from_value(body).unwrap();
            let p = &self.processes;
            self.list
                .report(body, now, &|pid| p.borrow().get(&pid).copied(), &|pid| {
                    p.borrow().contains_key(&pid)
                });
        }

        /// The landing of `pr` runs in the process with the number `pr`, which is alive.
        fn step(&mut self, now: Secs, pr: u32, step: &str) {
            self.processes.borrow_mut().entry(pr).or_insert(1);
            self.say(now, pr, pr, json!({"step": step}));
        }

        fn stop(&mut self, now: Secs, pr: u32, place: &str) {
            self.processes.borrow_mut().entry(pr).or_insert(1);
            let message = format!("LAND: STOPPED at {place}");
            let more = json!({"step": "stopped", "place": place, "message": message});
            self.say(now, pr, pr, more);
        }

        fn sweep(&mut self, now: Secs) {
            let p = &self.processes;
            self.list
                .sweep(now, &|pid| p.borrow().get(&pid).copied(), &|pid| {
                    p.borrow().contains_key(&pid)
                });
        }

        /// PR, step and the place of a stopped one, in the order of the page.
        fn shows(&self) -> Vec<(u32, Step, Option<String>)> {
            let rows = self.list.list().into_iter();
            rows.map(|l| (l.pr, l.step, l.stop.map(|s| s.place)))
                .collect()
        }
    }

    fn open(pr: u32, step: Step) -> (u32, Step, Option<String>) {
        (pr, step, None)
    }

    fn stopped(pr: u32, step: Step, place: &str) -> (u32, Step, Option<String>) {
        (pr, step, Some(place.to_string()))
    }

    #[test]
    fn a_landing_moves_through_its_steps_and_leaves_when_done() {
        let mut w = World::default();
        for (now, step, want) in [
            (1.0, "check", Step::Check),
            (2.0, "turn", Step::Turn),
            (3.0, "merge", Step::Merge),
            (4.0, "live", Step::Live),
        ] {
            w.step(now, 70, step);
            assert_eq!(w.shows(), [open(70, want)]);
            assert_eq!(w.list.list()[0].since, 1.0, "since its first report");
        }
        let l = &w.list.list()[0];
        assert_eq!(
            (&*l.title, &*l.team, &*l.folder),
            ("Change 70", "B70", "wb70-x")
        );
        w.step(5.0, 70, "done");
        assert_eq!(w.shows(), []);
    }

    #[test]
    fn stopped_ones_come_first_then_the_others_by_age() {
        let mut w = World::default();
        w.step(1.0, 10, "live");
        w.step(2.0, 11, "check");
        w.step(3.0, 12, "check");
        w.stop(4.0, 12, "check");
        assert_eq!(
            w.shows(),
            [
                stopped(12, Step::Check, "check"),
                open(10, Step::Live),
                open(11, Step::Check),
            ]
        );
        let stop = w.list.list()[0].stop.clone().unwrap();
        assert_eq!((stop.at, &*stop.message), (4.0, "LAND: STOPPED at check"));
    }

    #[test]
    fn a_stop_before_the_first_step_is_listed_too() {
        let mut w = World::default();
        w.stop(1.0, 7, "merge guard");
        assert_eq!(w.shows(), [stopped(7, Step::Check, "merge guard")]);
    }

    #[test]
    fn a_new_start_of_the_same_pr_replaces_the_old_one() {
        let mut w = World::default();
        w.step(1.0, 7, "merge");
        w.stop(2.0, 7, "merge");
        w.start(99, 5);
        w.say(50.0, 7, 99, json!({"step": "check"}));
        assert_eq!(w.shows(), [open(7, Step::Check)]);
        assert_eq!(w.list.list()[0].since, 50.0, "its time starts again");
    }

    #[test]
    fn a_report_without_folder_or_title_keeps_what_is_known() {
        let mut w = World::default();
        w.step(1.0, 70, "check");
        w.say(
            2.0,
            70,
            70,
            json!({"step": "turn", "title": "", "folder": ""}),
        );
        let l = &w.list.list()[0];
        assert_eq!(
            (&*l.title, &*l.folder, &*l.team),
            ("Change 70", "wb70-x", "B70")
        );
    }

    #[test]
    fn a_landing_whose_process_ended_without_a_word_is_stopped() {
        let mut w = World::default();
        w.step(1.0, 7, "turn");
        w.step(1.0, 8, "check");
        w.sweep(2.0);
        assert_eq!(w.shows(), [open(7, Step::Turn), open(8, Step::Check)]);
        w.end(7);
        // Another process with the same id is not the landing.
        w.start(8, 900);
        w.sweep(3.0);
        assert_eq!(
            w.shows(),
            [
                stopped(7, Step::Turn, "process"),
                stopped(8, Step::Check, "process"),
            ]
        );
        assert_eq!(w.list.list()[0].stop.clone().unwrap().message, ENDED);
        w.sweep(100.0);
        assert_eq!(w.list.list()[0].stop.clone().unwrap().at, 3.0);
    }

    #[test]
    fn a_stopped_one_stays_two_hours() {
        let mut w = World::default();
        w.stop(10.0, 7, "check");
        w.sweep(10.0 + STOPPED_STAYS);
        assert_eq!(w.shows().len(), 1);
        w.sweep(10.0 + STOPPED_STAYS + 1.0);
        assert_eq!(w.shows(), []);
    }

    #[test]
    fn the_list_stays_short() {
        let mut w = World::default();
        for pr in 1..=5 {
            w.stop(f64::from(pr), pr, "check");
        }
        let prs: Vec<u32> = w.shows().iter().map(|r| r.0).collect();
        assert_eq!(prs, [3, 4, 5], "the three that stopped last");
        for pr in 100..130 {
            w.step(f64::from(pr), pr, "check");
        }
        let prs: Vec<u32> = w.shows().iter().map(|r| r.0).collect();
        assert_eq!(prs.len(), MOST_STOPPED + MOST_OPEN);
        assert_eq!((prs[3], prs[22]), (110, 129), "the oldest went");
    }
}
