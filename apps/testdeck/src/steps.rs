//! What scripts say about where they are, for the Jobs page and `slipway status` only. `POST /landing/step`: where each
//! landing is (`core/gate/land.sh`; `changes.rs` has the steps before it). `POST /plan`: the list of steps of one
//! command (the release gate, `slipway chain`). Nothing here gives, takes or holds a turn, cores or memory, and nothing
//! here changes the queue (`landing.rs` and `scheduler.rs` do that). Both lists live in memory and are bounded.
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
    /// "owner/name" on GitHub; empty from a script that does not say.
    #[serde(default)]
    repo: String,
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
    /// "owner/name"; empty when the script did not say.
    pub repo: String,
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

impl Landing {
    /// Two repositories count their pull requests each on their own.
    fn is(&self, pr: u32, repo: &str) -> bool {
        let either = self.repo.is_empty() || repo.is_empty();
        self.pr == pr && (either || self.repo.eq_ignore_ascii_case(repo))
    }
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
        let at = self.0.iter().position(|l| l.is(b.pr, &b.repo));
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
                    repo: String::new(),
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
        if !b.repo.is_empty() {
            l.repo = short(b.repo, 200);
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

/// Far more lists than a PC runs at once, and more steps than a command has: bounds against a broken sender.
const MOST_PLANS: usize = 12;
const MOST_STEPS: usize = 30;

/// How a step of a command is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Is {
    #[default]
    Waiting,
    Run,
    Passed,
    Failed,
}

#[derive(Deserialize)]
struct Planned {
    #[serde(default)]
    name: String,
    /// Names the step when `name` is empty.
    #[serde(default)]
    command: String,
    /// It runs beside the step before it.
    #[serde(default)]
    with: bool,
}

/// The whole list at the start (`steps`), or one step of it, counted from 0, and how it is now (`step`, `state`).
#[derive(Deserialize)]
pub struct PlanBody {
    win_pid: u32,
    #[serde(default)]
    title: String,
    #[serde(default)]
    team: String,
    /// The folder the command was started in.
    #[serde(default)]
    folder: String,
    #[serde(default)]
    steps: Vec<Planned>,
    step: Option<usize>,
    state: Option<Is>,
}

#[derive(Clone, Debug)]
pub struct PlanStep {
    pub name: String,
    pub is: Is,
    pub with: bool,
    /// When it started to run.
    since: Option<Secs>,
    /// How long it ran, once it has ended.
    took: Option<Secs>,
}

/// The steps of one command, as long as its process lives.
#[derive(Clone, Debug)]
pub struct Plan {
    pub title: String,
    pub team: String,
    pub steps: Vec<PlanStep>,
    win_pid: u32,
    born: Option<u64>,
    /// When it sent its list.
    pub since: Secs,
}

impl Plan {
    /// Each step with the words after its name: "passed 3:12", "running 0:40", "next" for what starts next (more
    /// than one when they run side by side), "later" for the rest.
    pub fn rows(&self, now: Secs) -> Vec<(&PlanStep, String)> {
        let after = |word: &str, secs: Option<Secs>| match secs {
            Some(s) => format!("{word} {}", crate::ui::clock(s)),
            None => word.to_string(),
        };
        let next = self.steps.iter().position(|s| s.is == Is::Waiting);
        let mut starts_next = false;
        let rows = self.steps.iter().enumerate();
        rows.map(|(i, step)| {
            let words = match step.is {
                Is::Passed => after("passed", step.took),
                Is::Failed => after("failed", step.took),
                Is::Run => after("running", step.since.map(|t| now - t)),
                Is::Waiting => {
                    starts_next = Some(i) == next || (starts_next && step.with);
                    if starts_next { "next" } else { "later" }.to_string()
                }
            };
            (step, words)
        })
        .collect()
    }
}

#[derive(Default)]
pub struct Plans(Vec<Plan>);

impl Plans {
    pub(crate) fn report(
        &mut self,
        b: PlanBody,
        now: Secs,
        born: &dyn Fn(u32) -> Option<u64>,
        alive: &dyn Fn(u32) -> bool,
    ) {
        if !b.steps.is_empty() {
            // One list per process: a new one takes the place of the old.
            self.0.retain(|p| p.win_pid != b.win_pid);
            let folder = short(b.folder, 200);
            let team =
                crate::naming::batch_name(&[&folder, &b.team]).unwrap_or_else(|| folder.clone());
            let steps = b.steps.into_iter().take(MOST_STEPS).map(|s| {
                let name = match s.name.trim() {
                    "" => crate::naming::step_name(&s.command, &folder),
                    name => name.to_string(),
                };
                PlanStep {
                    name: short(name, 60),
                    is: Is::Waiting,
                    with: s.with,
                    since: None,
                    took: None,
                }
            });
            self.0.push(Plan {
                title: short(b.title, 80),
                team,
                steps: steps.collect(),
                win_pid: b.win_pid,
                born: born(b.win_pid),
                since: now,
            });
        } else if let (Some(i), Some(is)) = (b.step, b.state) {
            let plan = self.0.iter_mut().find(|p| p.win_pid == b.win_pid);
            if let Some(step) = plan.and_then(|p| p.steps.get_mut(i)) {
                step.is = is;
                match is {
                    Is::Run => (step.since, step.took) = (Some(now), None),
                    Is::Passed | Is::Failed => step.took = step.since.map(|t| now - t),
                    Is::Waiting => (step.since, step.took) = (None, None),
                }
            }
        }
        self.sweep(born, alive);
    }

    /// The list of a command that ended, or was ended, is gone, with the steps it never ran.
    pub fn sweep(&mut self, born: &dyn Fn(u32) -> Option<u64>, alive: &dyn Fn(u32) -> bool) {
        self.0
            .retain(|p| alive(p.win_pid) && (p.born.is_none() || born(p.win_pid) == p.born));
        let over = self.0.len().saturating_sub(MOST_PLANS);
        self.0.drain(..over);
    }

    /// By team, so that the lists of one team stand together, each oldest first.
    pub fn list(&self) -> Vec<Plan> {
        let mut list = self.0.clone();
        list.sort_by(|a, b| a.team.cmp(&b.team).then(a.since.total_cmp(&b.since)));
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
    let was = c.landings.list().into_iter().find(|l| l.is(b.pr, &b.repo));
    if let (Said::Done, Some(l)) = (b.step, was) {
        c.changes.landed(&l.folder, &l.repo, now_unix);
    }
    c.landings
        .report(b, now, &|p| ctl.start_of(p), &|p| ctl.is_alive(p));
    drop(c);
    s.repaint();
    Json(json!({"status": "ok"}))
}

pub async fn plan(State(s): State<Shared>, Json(b): Json<PlanBody>) -> Json<Value> {
    let ctl = &s.proc_ctl;
    let now = s.now();
    s.lock()
        .plans
        .report(b, now, &|p| ctl.start_of(p), &|p| ctl.is_alive(p));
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

        /// A step of PR 7 in one repository, from the process `pid`.
        fn in_repo(&mut self, pid: u32, repo: &str, step: &str) {
            self.processes.borrow_mut().entry(pid).or_insert(1);
            self.say(0.0, 7, pid, json!({"step": step, "repo": repo}));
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

    /// The lists as the page shows them, after `bodies` said at the seconds given. Process 1 lives.
    fn plans(bodies: &[(Secs, Value)]) -> Plans {
        let mut list = Plans::default();
        for (now, body) in bodies {
            let body = serde_json::from_value(body.clone()).unwrap();
            list.report(body, *now, &|_| Some(5), &|pid| pid == 1);
        }
        list
    }

    fn words(list: &Plans, now: Secs) -> Vec<String> {
        let plan = &list.list()[0];
        let rows = plan.rows(now).into_iter();
        rows.map(|(step, words)| format!("{}: {words}", step.name))
            .collect()
    }

    #[test]
    fn a_command_says_its_steps_and_how_each_one_is() {
        let start = json!({"win_pid": 1, "title": "Release gate", "folder": "wb70-x", "steps": [
            {"name": "Build"}, {"name": "Tests", "with": true},
            {"command": "slipway test a.test.ts"}, {"command": "node scripts/core-set.mjs"}]});
        let set = |step: usize, state: &str| json!({"win_pid": 1, "step": step, "state": state});
        let mut said = vec![(0.0, start)];
        assert_eq!(
            words(&plans(&said), 1.0),
            [
                "Build: next",
                "Tests: next",
                "Tests, a: later",
                "node scripts/core-set.mjs: later"
            ]
        );
        assert_eq!(plans(&said).list()[0].team, "B70");
        said.extend([(10.0, set(0, "run")), (10.0, set(1, "run"))]);
        said.push((100.0, set(0, "passed")));
        assert_eq!(
            words(&plans(&said), 130.0),
            [
                "Build: passed 1:30",
                "Tests: running 2:00",
                "Tests, a: next",
                "node scripts/core-set.mjs: later"
            ]
        );
        // A step that never was said to run has no time; a step or a process nobody listed changes nothing.
        said.push((200.0, set(2, "failed")));
        said.push((201.0, set(9, "run")));
        said.push((202.0, json!({"win_pid": 2, "step": 0, "state": "failed"})));
        assert_eq!(words(&plans(&said), 203.0)[2], "Tests, a: failed");
        assert_eq!(words(&plans(&said), 203.0)[0], "Build: passed 1:30");
    }

    #[test]
    fn the_steps_of_a_command_go_with_its_process() {
        let start = |pid: u32| json!({"win_pid": pid, "title": "x", "steps": [{"name": "a"}]});
        assert_eq!(plans(&[(0.0, start(2))]).list().len(), 0, "no such process");
        let mut list = plans(&[(0.0, start(1)), (1.0, start(1))]);
        assert_eq!(list.list().len(), 1, "one list per process");
        list.sweep(&|_| Some(5), &|_| true);
        assert_eq!(list.list().len(), 1);
        list.sweep(&|_| Some(6), &|_| true);
        assert_eq!(list.list().len(), 0, "another process with the same id");
        let mut list = plans(&[(0.0, start(1))]);
        list.sweep(&|_| Some(5), &|_| false);
        assert_eq!(list.list().len(), 0);
    }

    #[test]
    fn the_steps_of_a_command_stay_few() {
        let steps: Vec<Value> = (0..40).map(|i| json!({"name": format!("{i}")})).collect();
        let mut list = Plans::default();
        for pid in 1..=20 {
            let body = json!({"win_pid": pid, "steps": steps});
            let body = serde_json::from_value(body).unwrap();
            list.report(body, f64::from(pid), &|_| None, &|_| true);
        }
        let all = list.list();
        assert_eq!((all.len(), all[0].steps.len()), (MOST_PLANS, MOST_STEPS));
        assert_eq!(all[0].since, 9.0, "the oldest went");
    }

    #[test]
    fn the_same_number_in_two_repositories_is_two_landings() {
        let mut w = World::default();
        w.in_repo(1, "o/one", "check");
        w.in_repo(2, "o/two", "turn");
        let repos = |w: &World| {
            w.list
                .list()
                .into_iter()
                .map(|l| l.repo)
                .collect::<Vec<_>>()
        };
        assert_eq!(repos(&w).len(), 2);
        w.in_repo(2, "o/two", "done");
        assert_eq!(repos(&w), ["o/one"]);
    }
}
