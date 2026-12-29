//! The changes on the way, from the work folder to live, for the Jobs page only. A landing says itself where it is
//! (`steps.rs`). What comes before it is read here: git and the files of each worktree say Start and Build, its jobs say
//! Test, and `POST /change` tells of a passed quick check (Review) and of a team that starts or is done. Nothing here
//! decides anything, so a wrong guess costs nothing.
use crate::naming::batch_name;
use crate::scheduler::Secs;
use crate::state::{Core, Outcome, Shared};
use crate::steps::{Landing, Step, Stop};
use crate::worktrees::{git, Repo};
use axum::extract::State;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// A worktree in which nothing happened for so long is not shown, also when its team never said that it is done.
const IDLE: f64 = 45.0 * 60.0;
/// A worktree without a commit or a job for so long is not even looked at.
const QUIET: f64 = 3.0 * 3600.0;
/// The teams that are done, in Slipway's data folder: a restart does not bring their worktrees back.
const DONE_FILE: &str = "done-teams.json";
/// So long a team is shown as reading, unless its first change comes before.
const READING: Secs = 3600.0;
/// Between two looks at the worktrees, and how long after the page was drawn they go on.
const EVERY: Secs = 15.0;
const VIEWED: Secs = 8.0;
/// The most a sender can put in the lists.
const MOST: usize = 40;
/// The most files of one change whose time is read.
const FILES: usize = 300;
/// Worktrees for a look at the running app, no change of their own (`orchestrate/ui.md`).
const LIVE_CHECK: &str = "live/";

/// A worktree as the last look found it. Times are unix seconds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tree {
    pub folder: String,
    pub branch: String,
    pub made: f64,
    /// Files it changes, committed or not.
    pub files: usize,
    /// The last write to one of them; 0 without any.
    pub edited: f64,
    /// Somebody worked in it, and nothing is left that is not in the integration branch.
    pub finished: bool,
    /// The main checkout of its project.
    pub project: Option<PathBuf>,
    /// "owner/name" of its project; empty when not said.
    pub repo: String,
}

/// A passed quick check: the step before the review.
#[derive(Clone, Debug)]
struct Review {
    pr: u32,
    title: String,
    at: f64,
}

#[derive(Default)]
pub struct Changes {
    trees: Vec<Tree>,
    reviews: HashMap<String, Review>,
    /// When the change of a folder went live, by repository and folder: git may not have fetched that yet.
    landed: HashMap<(String, String), f64>,
    /// A team that was started, and when.
    reading: Vec<(String, Secs)>,
    /// When a team reported that it is done. It can leave worktrees whose work landed from another branch, and git cannot
    /// tell: what did not move since then is over.
    done: HashMap<String, f64>,
    viewed: Option<Secs>,
    looked: Option<Secs>,
}

/// What the jobs of one worktree say. The text is the name of the job.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Job {
    #[default]
    Nothing,
    Runs(String),
    Waits(String),
    /// The last one passed or not; started then, in unix seconds.
    Passed(f64),
    Failed(f64),
}

/// One row of the page.
#[derive(Clone, Debug)]
pub struct Change {
    /// None before its pull request is known.
    pub pr: Option<u32>,
    pub title: String,
    pub team: String,
    pub folder: String,
    /// The main checkout of its project, when a worktree of it was seen.
    pub project: Option<PathBuf>,
    /// "owner/name" its landing named; empty before that.
    pub repo: String,
    /// When its worktree was made or its change before this one went live, else when its landing began.
    pub since: Secs,
    pub step: Step,
    pub stop: Option<Stop>,
    /// What is going on, for the steps before the landing.
    pub note: String,
}

impl Change {
    pub fn landing(&self) -> bool {
        self.step >= Step::Check
    }
}

impl Changes {
    /// The page is drawn: the looks go on.
    pub fn viewed(&mut self, now: Secs) {
        self.viewed = Some(now);
    }

    fn due(&self, now: Secs) -> bool {
        self.viewed.is_some_and(|v| now - v < VIEWED)
            && self.looked.is_none_or(|l| now - l >= EVERY)
    }

    /// The landing of this folder is done.
    pub fn landed(&mut self, folder: &str, repo: &str, now_unix: f64) {
        if self.landed.len() >= MOST {
            self.landed.clear();
        }
        let at = (repo.to_string(), folder.to_string());
        self.landed.insert(at, now_unix);
        self.reviews.remove(folder);
    }

    pub(crate) fn report(&mut self, b: Body, now: Secs, now_unix: f64) {
        match b.step {
            Said::Reading if !b.team.is_empty() => {
                self.reading.retain(|(team, _)| *team != b.team);
                self.reading.push((b.team, now));
                let much = self.reading.len().saturating_sub(MOST);
                self.reading.drain(..much);
            }
            Said::Done if !b.team.is_empty() => {
                self.reading.retain(|(team, _)| *team != b.team);
                self.done.retain(|_, at| now_unix - *at < QUIET);
                self.done.insert(b.team, now_unix);
            }
            Said::Review if !b.folder.is_empty() => {
                if self.reviews.len() >= MOST {
                    self.reviews.retain(|_, r| now_unix - r.at < QUIET);
                }
                let review = Review {
                    pr: b.pr,
                    title: b.title,
                    at: now_unix,
                };
                self.reviews.insert(b.folder, review);
            }
            _ => {}
        }
    }

    /// The rows: stopped ones first, then the ones that are furthest, each oldest first. `zero` is the unix time of the
    /// zero of the clock `now` is read from.
    pub fn list(
        &self,
        landings: &[Landing],
        job: &dyn Fn(Option<&Path>, &str) -> Job,
        now: Secs,
        zero: f64,
    ) -> Vec<Change> {
        let landed = |t: &Tree| {
            let its = self.landed.iter();
            let its = its.filter(|((repo, f), _)| *f == t.folder && same(repo, &t.repo));
            its.map(|(_, at)| *at).reduce(f64::max)
        };
        let since = |t: &Tree| {
            let before = landed(t);
            t.made.max(before.unwrap_or(0.0)) - zero
        };
        // Two projects may name a worktree alike.
        let tree = |l: &Landing| {
            let its = |t: &&Tree| t.folder == l.folder && same(&l.repo, &t.repo);
            self.trees.iter().find(its)
        };
        let over = |team: &str, last: f64| self.done.get(team).is_some_and(|at| last <= *at);
        let mut list: Vec<Change> = landings
            .iter()
            .filter(|l| !(l.stop.as_ref()).is_some_and(|s| over(&l.team, s.at + zero)))
            .map(|l| Change {
                pr: Some(l.pr),
                title: l.title.clone(),
                team: l.team.clone(),
                folder: l.folder.clone(),
                project: tree(l).and_then(|t| t.project.clone()),
                repo: l.repo.clone(),
                since: tree(l).map_or(l.since, since),
                step: l.step,
                stop: l.stop.clone(),
                note: String::new(),
            })
            .collect();
        for t in &self.trees {
            let its = |l: &Landing| l.folder == t.folder && same(&l.repo, &t.repo);
            let known = landings.iter().any(its);
            let gone = landed(t).is_some_and(|at| t.edited <= at);
            if known || gone || t.finished {
                continue;
            }
            let job = job(t.project.as_deref(), &t.folder);
            let review = self.reviews.get(&t.folder);
            let ran = match job {
                Job::Runs(_) | Job::Waits(_) => f64::INFINITY,
                Job::Passed(at) | Job::Failed(at) => at,
                Job::Nothing => 0.0,
            };
            let last = [t.made, t.edited, ran, review.map_or(0.0, |r| r.at)];
            let last = last.into_iter().fold(0.0, f64::max);
            let team = batch_name(&[&t.folder, &t.branch]).unwrap_or_else(|| t.folder.clone());
            if now + zero - last > IDLE || over(&team, last) {
                continue;
            }
            let (step, note) = stage(t, review, &job);
            list.push(Change {
                pr: review.map(|r| r.pr),
                title: review.map_or_else(|| t.folder.clone(), |r| r.title.clone()),
                team,
                folder: t.folder.clone(),
                project: t.project.clone(),
                repo: String::new(),
                since: since(t),
                step,
                stop: None,
                note,
            });
        }
        list.sort_by(|a, b| {
            (a.stop.is_none().cmp(&b.stop.is_none()))
                .then(b.step.cmp(&a.step))
                .then(a.since.total_cmp(&b.since))
        });
        list
    }

    /// The teams that were started and show nothing else yet, and since when.
    pub fn reading(&self, now: Secs) -> Vec<(String, Secs)> {
        let mut list = self.reading.clone();
        list.retain(|(_, since)| now - since <= READING);
        list
    }

    /// A team that has a change or a job has read: it does not read again when that is gone.
    pub fn forget(&mut self, at_work: &dyn Fn(&str) -> bool) {
        self.reading.retain(|(team, _)| !at_work(team));
    }
}

/// Where a change is that does not land yet, and what is going on.
fn stage(t: &Tree, review: Option<&Review>, job: &Job) -> (Step, String) {
    if review.is_some_and(|r| r.at >= t.edited) {
        return (Step::Review, "quick checks passed, now the review".into());
    }
    let files = match t.files {
        1 => "1 file changed".to_string(),
        n => format!("{n} files changed"),
    };
    match job {
        Job::Runs(name) => (Step::Test, running(name)),
        Job::Waits(name) => (Step::Test, waiting(name)),
        _ if t.files == 0 => (Step::Start, "its work folder is ready".into()),
        Job::Passed(at) if *at >= t.edited => (Step::Test, "the last run passed".into()),
        Job::Failed(at) if *at >= t.edited => {
            (Step::Build, format!("{files}, the last run failed"))
        }
        _ => (Step::Build, files),
    }
}

pub fn running(job: &str) -> String {
    format!("running {}", kind(job))
}

pub fn waiting(job: &str) -> String {
    format!("waiting to run {}", kind(job))
}

/// Whether two names of a repository can be the same one: an unsaid one can be any.
fn same(a: &str, b: &str) -> bool {
    a.is_empty() || b.is_empty() || a.eq_ignore_ascii_case(b)
}

/// What the jobs of a folder of this project say now.
pub fn job_of(c: &Core, project: Option<&Path>, folder: &str) -> Job {
    let name = |req| crate::naming::name(&req).name;
    // Two projects may name a worktree alike; a job from a folder of no known project counts for both.
    let ours = |cwd: &str| {
        let of = c.projects.of(cwd);
        of.is_none_or(|p| project.is_none_or(|root| p.root == root))
    };
    let of = |requester: &str, cwd: &str| requester == folder && ours(cwd);
    let mut running = c.sched.running.iter();
    if let Some(r) = running.find(|r| of(&r.req.requester, &r.req.cwd)) {
        return Job::Runs(name((&r.req).into()));
    }
    let mut queue = c.sched.queue.iter();
    if let Some(q) = queue.find(|q| of(&q.req.requester, &q.req.cwd)) {
        return Job::Waits(name((&q.req).into()));
    }
    let ended = c.ribbon.iter().filter_map(|d| {
        let job = d.job.as_ref().filter(|j| of(&j.requester, &j.cwd))?;
        let at = job.started_unix;
        match d.outcome {
            Outcome::Passed => Some((job.ended_unix, Job::Passed(at))),
            Outcome::Failed => Some((job.ended_unix, Job::Failed(at))),
            _ => None,
        }
    });
    let last = ended.max_by(|a, b| a.0.total_cmp(&b.0));
    last.map_or(Job::Nothing, |(_, job)| job)
}

/// The kind of a job inside a sentence: "Types, tests" reads "types".
fn kind(name: &str) -> String {
    let head = name.split(',').next().unwrap_or(name);
    let mut rest = head.chars();
    match (rest.next(), rest.clone().next()) {
        (Some(first), Some(second)) if second.is_lowercase() => {
            first.to_lowercase().chain(rest).collect()
        }
        _ => head.into(),
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Said {
    Reading,
    Review,
    Done,
}

#[derive(Deserialize)]
pub struct Body {
    step: Said,
    /// The batch, "B70".
    #[serde(default)]
    team: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    pr: u32,
    #[serde(default)]
    title: String,
}

/// `POST /change`: what the scripts know and no file says.
pub async fn post(State(s): State<Shared>, Json(mut b): Json<Body>) -> Json<Value> {
    for text in [&mut b.team, &mut b.folder, &mut b.title] {
        *text = text.chars().take(200).collect();
    }
    let now = s.now();
    let now_unix = s.to_unix(now);
    let file = matches!(b.step, Said::Done).then(|| done_file(&s));
    let mut c = s.lock();
    c.changes.report(b, now, now_unix);
    if let Some(file) = file {
        let text = json!(c.changes.done).to_string();
        if let Err(e) = std::fs::write(&file, text) {
            eprintln!("slipway: {}: {e}", file.display());
        }
    }
    drop(c);
    s.repaint();
    Json(json!({"status": "ok"}))
}

fn done_file(s: &Shared) -> PathBuf {
    s.data_dir().join(DONE_FILE)
}

/// Which teams are done, from before the start.
pub fn load(s: &Shared) {
    let text = std::fs::read_to_string(done_file(s)).unwrap_or_default();
    s.lock().changes.done = serde_json::from_str(&text).unwrap_or_default();
}

/// Looks at the worktrees while the Jobs page is on the screen.
pub fn watch(s: &Shared) {
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let now = s.now();
        if !s.lock().changes.due(now) {
            continue;
        }
        let trees = all(s, s.to_unix(now));
        let mut c = s.lock();
        // Counted from its end, so a slow PC gets its pause too.
        c.changes.looked = Some(s.now());
        c.changes.trees = trees;
        drop(c);
        s.repaint();
    }
}

/// The worktrees of every project that hold a change. A project whose look failed keeps its part of the list.
fn all(s: &Shared, now_unix: f64) -> Vec<Tree> {
    let busy = busy(s);
    let busy = |folder: &str| busy.iter().any(|b| b == folder);
    let projects = crate::projects::current(s);
    let before = s.lock().changes.trees.clone();
    let mut trees = Vec::new();
    for p in projects.list() {
        let found = crate::worktrees::repo_of(s, &p).and_then(|repo| look(&repo, now_unix, &busy));
        let (project, github) = (Some(p.root), p.github);
        match found {
            Ok(found) => trees.extend(found.into_iter().map(|t| Tree {
                project: project.clone(),
                repo: github.clone(),
                ..t
            })),
            Err(_) => trees.extend(before.iter().filter(|t| t.project == project).cloned()),
        }
    }
    trees
}

/// The folders whose jobs run, wait or ended lately.
fn busy(s: &Shared) -> Vec<String> {
    let c = s.lock();
    let running = c.sched.running.iter().map(|r| r.req.requester.clone());
    let queue = c.sched.queue.iter().map(|q| q.req.requester.clone());
    let ended = c.ribbon.iter().filter_map(|d| d.job.as_ref());
    let ended = ended.map(|j| j.requester.clone());
    running.chain(queue).chain(ended).collect()
}

/// The worktrees that hold a change. Which ones are worth asking git is read from its files, so old ones cost nothing.
pub fn look(repo: &Repo, now_unix: f64, busy: &dyn Fn(&str) -> bool) -> Result<Vec<Tree>, String> {
    let mut trees = Vec::new();
    for entry in repo.entries()? {
        let Some(branch) = entry.branch else { continue };
        let name = entry.path.file_name().unwrap_or_default();
        let folder = name.to_string_lossy().into_owned();
        let own = [&repo.shared, &repo.gate].contains(&&folder) || entry.path == repo.main;
        if own || branch == repo.base || branch.starts_with(LIVE_CHECK) {
            continue;
        }
        let made = made(&entry.path);
        let log = head_log(&entry.path);
        if now_unix - log.last.max(made) > QUIET && !busy(&folder) {
            continue;
        }
        let Ok((files, left)) = changed(&entry.path, &repo.base) else {
            continue;
        };
        let edited = files
            .iter()
            .take(FILES)
            .filter_map(|f| entry.path.join(f).metadata().ok()?.modified().ok())
            .map(unix)
            .fold(0.0, f64::max);
        trees.push(Tree {
            folder,
            branch,
            made,
            files: files.len(),
            edited,
            finished: log.worked && !left,
            project: None,
            repo: String::new(),
        });
    }
    Ok(trees)
}

/// The files a worktree changes against the integration branch, and whether one of them is more than a new file nobody added: those lie about in
/// finished worktrees too.
fn changed(path: &Path, base: &str) -> Result<(Vec<String>, bool), String> {
    let ask = |args: &[&str]| match git(path, args)? {
        (0, out) => Ok(out),
        (code, _) => Err(format!("git ended with {code}")),
    };
    let base = format!("origin/{base}");
    let range = format!("{base}...HEAD");
    let committed = ask(&["diff", "--name-only", "-z", &range])?;
    // A branch that took in another one, landed since, still names its files there: only what differs today counts.
    let differs = ask(&["diff", "--name-only", "-z", &base, "HEAD"])?;
    let differs: HashSet<&str> = differs.split('\0').collect();
    let open = ask(&["status", "--porcelain", "-z", "--no-renames"])?;
    let mut files: Vec<String> = committed.split('\0').map(String::from).collect();
    files.retain(|f| !f.is_empty() && differs.contains(&**f));
    let mut left = !files.is_empty();
    for line in open.split('\0').filter(|l| l.len() > 3) {
        left |= !line.starts_with("??");
        files.push(line[3..].to_string());
    }
    files.sort();
    files.dedup();
    Ok((files, left))
}

fn unix(t: SystemTime) -> f64 {
    t.duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64())
}

/// When the worktree was made: its `.git` file is written once.
fn made(path: &Path) -> f64 {
    let file = path.join(".git").metadata();
    file.and_then(|m| m.created()).map_or(0.0, unix)
}

#[derive(Debug, Default, PartialEq)]
struct HeadLog {
    /// The last entry, in unix seconds.
    last: f64,
    /// A commit, a merge or the like was made here.
    worked: bool,
}

fn head_log(path: &Path) -> HeadLog {
    let read = |p: &Path| std::fs::read_to_string(p).unwrap_or_default();
    let link = read(&path.join(".git"));
    let dir = link.trim().strip_prefix("gitdir: ").unwrap_or_default();
    parse_log(&read(&Path::new(dir).join("logs").join("HEAD")))
}

/// Lines of `<old> <new> <name> <mail> <seconds> <zone>\t<what>`. Making a worktree writes an empty one and a reset.
fn parse_log(text: &str) -> HeadLog {
    let mut log = HeadLog::default();
    for line in text.lines() {
        let (who, what) = line.split_once('\t').unwrap_or((line, ""));
        let at = who.rsplit(' ').nth(1).and_then(|s| s.parse().ok());
        log.last = log.last.max(at.unwrap_or(0.0));
        log.worked |=
            !what.is_empty() && !what.starts_with("reset:") && !what.starts_with("checkout:");
    }
    log
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The clock starts at this unix time, so 0 on it is not 0 in unix seconds.
    const ZERO: f64 = 1000.0 * 3600.0;

    fn tree(folder: &str, files: usize, edited: f64) -> Tree {
        Tree {
            folder: folder.into(),
            branch: format!("batch/{folder}"),
            made: ZERO + 10.0,
            files,
            edited: if files == 0 { 0.0 } else { ZERO + edited },
            finished: false,
            project: None,
            repo: String::new(),
        }
    }

    fn with(trees: Vec<Tree>) -> Changes {
        Changes {
            trees,
            ..Default::default()
        }
    }

    fn say(c: &mut Changes, now: Secs, body: Value) {
        c.report(serde_json::from_value(body).unwrap(), now, ZERO + now);
    }

    fn landing(pr: u32, folder: &str, step: &str) -> Landing {
        let body = json!({"pr": pr, "win_pid": pr, "title": "A change", "folder": folder, "step": step, "place": "check"});
        let mut list = crate::steps::Landings::default();
        list.report(
            serde_json::from_value(body).unwrap(),
            50.0,
            &|_| None,
            &|_| true,
        );
        list.list().remove(0)
    }

    /// Step and words of the only row.
    fn row(c: &Changes, job: Job, now: Secs) -> (Step, String) {
        let list = c.list(&[], &|_, _| job.clone(), now, ZERO);
        assert_eq!(list.len(), 1, "{list:?}");
        (list[0].step, list[0].note.clone())
    }

    #[test]
    fn a_change_goes_from_its_folder_over_build_and_test_to_the_review() {
        let said = |step, words: &str| (step, words.to_string());
        let fresh = with(vec![tree("b70-x", 0, 0.0)]);
        assert_eq!(
            row(&fresh, Job::Nothing, 20.0),
            said(Step::Start, "its work folder is ready")
        );
        let mut c = with(vec![tree("b70-x", 4, 100.0)]);
        for (job, want) in [
            (Job::Nothing, said(Step::Build, "4 files changed")),
            (
                Job::Runs("Types, tests".into()),
                said(Step::Test, "running types"),
            ),
            (
                Job::Waits("Tests".into()),
                said(Step::Test, "waiting to run tests"),
            ),
            (
                Job::Passed(ZERO + 120.0),
                said(Step::Test, "the last run passed"),
            ),
            (
                Job::Failed(ZERO + 120.0),
                said(Step::Build, "4 files changed, the last run failed"),
            ),
            // It was edited after that run.
            (
                Job::Passed(ZERO + 90.0),
                said(Step::Build, "4 files changed"),
            ),
        ] {
            assert_eq!(row(&c, job.clone(), 130.0), want, "{job:?}");
        }
        let body = json!({"step": "review", "folder": "b70-x", "pr": 5, "title": "Scans"});
        say(&mut c, 200.0, body);
        let runs = Job::Runs("Tests".into());
        let review = said(Step::Review, "quick checks passed, now the review");
        assert_eq!(row(&c, runs, 210.0), review, "a reviewer may run tests");
        let list = c.list(&[], &|_, _| Job::Nothing, 210.0, ZERO);
        assert_eq!(
            (list[0].pr, &*list[0].title, &*list[0].team, list[0].since),
            (Some(5), "Scans", "B70", 10.0)
        );
        // The review asked for a repair: back to Build, and the number stays.
        c.trees[0].edited = ZERO + 300.0;
        let list = c.list(&[], &|_, _| Job::Nothing, 310.0, ZERO);
        assert_eq!((list[0].step, list[0].pr), (Step::Build, Some(5)));
    }

    #[test]
    fn a_landing_takes_the_place_of_its_worktree_and_the_furthest_comes_first() {
        let c = with(vec![
            tree("b1-new", 0, 0.0),
            tree("b2-lands", 3, 20.0),
            tree("b3-red", 3, 20.0),
            tree("b4-builds", 3, 20.0),
        ]);
        let landings = [
            landing(2, "b2-lands", "turn"),
            landing(3, "b3-red", "stopped"),
            landing(9, "elsewhere", "live"),
        ];
        let list = c.list(&landings, &|_, _| Job::Nothing, 60.0, ZERO);
        let rows: Vec<_> = list.iter().map(|c| (&*c.folder, c.step, c.since)).collect();
        assert_eq!(
            rows,
            [
                ("b3-red", Step::Check, 10.0),
                ("elsewhere", Step::Live, 50.0),
                ("b2-lands", Step::Turn, 10.0),
                ("b4-builds", Step::Build, 10.0),
                ("b1-new", Step::Start, 10.0),
            ]
        );
        assert!(list[0].landing() && !list[3].landing());
    }

    #[test]
    fn a_team_that_is_done_leaves_nothing_until_something_moves_again() {
        let mut c = with(vec![tree("b70-old", 5, 100.0), tree("b71-x", 1, 100.0)]);
        say(&mut c, 110.0, json!({"step": "reading", "team": "B70"}));
        let stopped = [landing(3, "b70-red", "stopped")];
        let shown = |c: &Changes, job: Job| {
            let list = c.list(&stopped, &|_, _| job.clone(), 200.0, ZERO);
            list.into_iter().map(|x| x.folder).collect::<Vec<_>>()
        };
        assert_eq!(shown(&c, Job::Nothing), ["b70-red", "b70-old", "b71-x"]);
        say(&mut c, 150.0, json!({"step": "done", "team": "B70"}));
        assert!(c.reading(150.0).is_empty());
        assert_eq!(shown(&c, Job::Nothing), ["b71-x"]);
        assert_eq!(shown(&c, Job::Passed(ZERO + 140.0)), ["b71-x"]);
        let runs = Job::Runs("Tests".into());
        assert_eq!(shown(&c, runs), ["b70-old", "b71-x"], "a job runs in it");
        c.trees[0].edited = ZERO + 160.0;
        assert_eq!(shown(&c, Job::Nothing), ["b70-old", "b71-x"], "a new write");
    }

    #[test]
    fn finished_landed_and_quiet_worktrees_are_not_shown() {
        let shown = |c: &Changes, job: Job, now| c.list(&[], &|_, _| job.clone(), now, ZERO).len();
        let mut c = with(vec![tree("b70-x", 2, 100.0)]);
        assert_eq!(shown(&c, Job::Nothing, 100.0 + IDLE), 1);
        assert_eq!(shown(&c, Job::Nothing, 101.0 + IDLE), 0);
        let runs = Job::Runs("Tests".into());
        assert_eq!(shown(&c, runs, 101.0 + IDLE), 1, "a job runs in it");
        c.landed("b70-x", "", ZERO + 150.0);
        assert_eq!(shown(&c, Job::Nothing, 160.0), 0, "git did not fetch yet");
        c.trees[0].edited = ZERO + 170.0;
        let next = c.list(&[], &|_, _| Job::Nothing, 180.0, ZERO);
        assert_eq!(next[0].since, 150.0, "the next change in it");
        c.trees[0].finished = true;
        assert_eq!(shown(&c, Job::Nothing, 180.0), 0);
    }

    #[test]
    fn a_worktree_of_one_project_is_not_hidden_by_its_namesakes_landing() {
        let of = |repo: &str| Tree {
            repo: repo.into(),
            ..tree("w1", 2, 100.0)
        };
        let mut c = with(vec![of("o/a"), of("o/b")]);
        let mut list = crate::steps::Landings::default();
        let body = json!({"pr": 1, "win_pid": 1, "folder": "w1", "step": "check", "repo": "O/A"});
        let body = serde_json::from_value(body).unwrap();
        list.report(body, 50.0, &|_| None, &|_| true);
        let rows = c.list(&list.list(), &|_, _| Job::Nothing, 110.0, ZERO);
        assert_eq!(rows.len(), 2, "one lands, the other is still at work");
        c.landed("w1", "o/a", ZERO + 150.0);
        assert_eq!(c.list(&[], &|_, _| Job::Nothing, 160.0, ZERO).len(), 1);
    }

    #[test]
    fn a_started_team_reads_until_it_does_something() {
        let mut c = Changes::default();
        say(&mut c, 5.0, json!({"step": "reading", "team": "B70"}));
        say(&mut c, 9.0, json!({"step": "reading", "team": ""}));
        assert_eq!(c.reading(20.0), [("B70".to_string(), 5.0)]);
        assert!(c.reading(6.0 + READING).is_empty());
        c.forget(&|t| t == "B70");
        assert!(c.reading(20.0).is_empty());
    }

    #[test]
    fn it_looks_only_while_the_page_is_drawn() {
        let mut c = Changes::default();
        assert!(!c.due(10.0));
        c.viewed(10.0);
        assert!(c.due(11.0));
        c.looked = Some(11.0);
        assert!(!c.due(12.0));
        c.viewed(26.0);
        assert!(c.due(26.0));
        assert!(!c.due(26.0 + VIEWED));
    }

    #[test]
    fn the_log_of_git_says_whether_somebody_worked_there() {
        let new = "000 abc A B <a@b> 1798026786 +0100\nabc abc A B <a@b> 1798026788 +0100\treset: moving to HEAD\n";
        let log = parse_log(new);
        assert_eq!((log.last, log.worked), (1798026788.0, false));
        let worked = format!("{new}abc def A B <a@b> 1798026799 +0100\tcommit: x\n");
        assert_eq!(
            parse_log(&worked),
            HeadLog {
                last: 1798026799.0,
                worked: true
            }
        );
        assert_eq!(parse_log(""), HeadLog::default());
    }

    #[test]
    fn a_look_reads_a_real_worktree() {
        let root = std::env::temp_dir().join(format!("td-changes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let _scratch = crate::mirror::Scratch(root.clone());
        let main = root.join("main");
        std::fs::create_dir_all(&main).unwrap();
        let run = |dir: &Path, args: &[&str]| {
            let id = ["-c", "user.name=t", "-c", "user.email=t@t"];
            let (code, out) = git(dir, &[&id[..], args].concat()).unwrap();
            assert_eq!(code, 0, "{args:?}: {out}");
        };
        run(&main, &["init", "-q", "-b", "staging"]);
        std::fs::write(main.join("a.txt"), "a").unwrap();
        run(&main, &["add", "."]);
        run(&main, &["commit", "-qm", "one"]);
        run(
            &main,
            &["update-ref", "refs/remotes/origin/staging", "HEAD"],
        );
        for (folder, branch) in [
            ("b70-x", "batch/b70"),
            ("b70-live", "live/b70"),
            ("shared", "s"),
        ] {
            run(
                &main,
                &[
                    "worktree",
                    "add",
                    "-q",
                    "-b",
                    branch,
                    &format!("../{folder}"),
                ],
            );
        }
        let git_dir = |p: &str| root.join(p);
        let repo = Repo {
            main: main.clone(),
            root: root.clone(),
            shared: "shared".into(),
            gate: String::new(),
            base: "staging".into(),
            github: String::new(),
        };
        let now = unix(SystemTime::now());
        let one = |now| {
            let mut found = look(&repo, now, &|_| false).unwrap();
            assert!(found.len() <= 1, "{found:?}");
            found.pop()
        };
        let t = one(now).unwrap();
        assert_eq!((&*t.folder, t.files, t.finished), ("b70-x", 0, false));
        assert!((now - t.made).abs() < 120.0, "{t:?}");
        assert_eq!(one(now + QUIET + 200.0), None, "nothing happened in it");
        let work = git_dir("b70-x");
        std::fs::write(work.join("a.txt"), "b").unwrap();
        std::fs::write(work.join("new å.txt"), "n").unwrap();
        let t = one(now).unwrap();
        assert_eq!((t.files, t.finished), (2, false));
        assert!((now - t.edited).abs() < 120.0, "{t:?}");
        run(&work, &["commit", "-qam", "two"]);
        assert_eq!(one(now).unwrap().files, 2);
        // Landed as another commit; the new file nobody added keeps no finished worktree on the page.
        std::fs::write(main.join("a.txt"), "b").unwrap();
        run(&main, &["commit", "-qam", "landed"]);
        run(
            &main,
            &["update-ref", "refs/remotes/origin/staging", "HEAD"],
        );
        assert!(one(now).unwrap().finished);
    }
}
