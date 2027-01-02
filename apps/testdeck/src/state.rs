//! Shared broker state: the scheduler plus what surrounds it (config, load, mirror), and the operations that the
//! HTTP API, the tick loop and the UI call. Every operation locks `core` briefly and wakes the long-polls.
use crate::config::Config;
use crate::lanes;
use crate::mirror::{CardMark, Mirror, MirrorJob};
use crate::progress::JobProgress;
use crate::scheduler::{
    flat_ram, owner_cores, Capacity, EndReason, Env, Finished, Kind, Poll, Request, Scheduler,
    Secs, Ticket,
};
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

/// What a ticket's job object reports.
#[derive(Clone, Copy, Debug, Default)]
pub struct Usage {
    /// User and kernel time of every process that was ever in the job.
    pub cpu_secs: f64,
    /// Working sets of the members.
    pub ram_bytes: u64,
    /// Members alive now.
    pub processes: u32,
    /// A member is something other than a Git Bash process: the job does work, it is not just waiting in its shells.
    pub native: bool,
}

/// Process control: liveness by Windows pid, everything else by the ticket's job object (`winproc.rs`).
pub trait ProcCtl: Send + Sync {
    fn is_alive(&self, win_pid: u32) -> bool;
    /// When the process under `win_pid` started (opaque; equal values mean the same process); None = unreadable.
    fn start_of(&self, _win_pid: u32) -> Option<u64> {
        None
    }
    /// Puts the ticket's client into its job object, at the grant, before the client replies to anything the grant
    /// tells it and so before it starts any work: whatever it spawns later belongs to the ticket even when its
    /// parent exits.
    fn track(&self, _t: Ticket, _win_pid: u32) {}
    /// A new ticket of the same, still running client shell takes over the job of its ended ticket `from`.
    fn hand_over(&self, _from: Ticket, _to: Ticket, _win_pid: u32) -> bool {
        false
    }
    /// Sets the job's limits: the CPU cores in `affinity` (0 = every core) and BELOW_NORMAL or NORMAL priority.
    /// False when it could not, so the caller tries again.
    fn limit(&self, _t: Ticket, _affinity: u64, _below_normal: bool) -> bool {
        true
    }
    fn usage(&self, _t: Ticket) -> Option<Usage> {
        None
    }
    /// Pids of the job's members.
    fn members(&self, _t: Ticket) -> Vec<u32> {
        Vec::new()
    }
    /// The client shell named for the ticket is still the same running process.
    fn client_alive(&self, _t: Ticket) -> bool {
        false
    }
    /// Kill of a running ticket: its job, and the client's process tree when the client could not be put in it.
    fn kill(&self, _t: Ticket) {}
    /// Terminates the members of the ticket's job and nothing else.
    fn end_job(&self, _t: Ticket) {}
    /// Gives the job the same share of the CPU as every other job when they want more than there is: a weight, not a
    /// limit. False when Windows refuses; the job then runs without.
    fn share_cpu(&self, _t: Ticket) -> bool {
        false
    }
    /// Kills the job's native processes but neither the client shell nor any other Git Bash process (RAM requeue).
    /// Returns how many it killed (0 = nothing was stopped, so no RAM was freed).
    fn kill_descendants(&self, _t: Ticket) -> usize {
        0
    }
    /// Stops tracking the ticket. Its processes keep running.
    fn forget(&self, _t: Ticket) {}
    /// Kills a process tree that belongs to no ticket (an orphan).
    fn kill_pid_tree(&self, _win_pid: u32) {}
}

/// Treats every process as alive and does nothing; staleness then comes from missed heartbeats only.
pub struct NoProcCtl;
impl ProcCtl for NoProcCtl {
    fn is_alive(&self, _win_pid: u32) -> bool {
        true
    }
}

/// Processes still in a job's job object this long after the ticket ended are leftovers.
pub const LEFTOVER_GRACE_SECS: Secs = 30.0;

/// A job that ended while its job object may still hold processes.
#[derive(Clone, Debug, Serialize)]
pub struct Leftover {
    pub ticket: Ticket,
    pub requester: String,
    pub command: String,
    #[serde(skip)]
    pub win_pid: Option<u32>,
    #[serde(skip)]
    pub ended_at: Secs,
    pub reason: EndReason,
    /// Past the grace with processes of its own: shown, with Kill and Ignore.
    #[serde(skip)]
    pub listed: bool,
    /// The user chose Ignore: never listed or ended again, only kept while its processes run, so that the orphan
    /// finder knows them.
    #[serde(skip)]
    pub ignored: bool,
    pub processes: u32,
    pub ram_mb: f32,
    /// The shell that held the ticket still runs, so Kill ends it too.
    pub client_alive: bool,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct LoadPoint {
    pub t: Secs,
    pub cpu: f32,
    pub ram_free_gb: f32,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct JobLoad {
    /// Cores in use since the last tick: 1.0 is one fully busy core.
    pub cpu: f32,
    pub ram_mb: f32,
    /// CPU time of the whole job so far.
    pub cpu_secs: f64,
    /// See `Usage::native`.
    pub native: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Load {
    /// Rolling 10 s CPU average in percent (0-100).
    pub cpu_avg: f32,
    pub ram_free_gb: f32,
    pub ram_total_gb: f32,
    /// Memory Windows has promised to programs, and the most it can promise (RAM and page file); 0 = not known.
    pub commit_gb: f32,
    pub commit_limit_gb: f32,
    /// One point per tick for the last `LOAD_HISTORY_SECS`.
    pub history: VecDeque<LoadPoint>,
    /// CPU and RAM per running ticket, from its job object.
    pub per_ticket: HashMap<Ticket, JobLoad>,
    /// Who uses the PC outside the jobs, and the databases that work for them (`others.rs`); read every 5 s.
    pub others: crate::others::Sample,
    /// See `Env::jobs_avg`.
    pub jobs_avg: f32,
    /// The graphics card (`gpu.rs`); None where none can be read.
    pub card: Option<crate::gpu::Card>,
    /// See `Env::card_asking`.
    pub card_asking: bool,
}

pub const LOAD_HISTORY_SECS: Secs = RIBBON_SECS;

/// How far back the graph of the Jobs page (load, job starts and ends) goes.
pub const RIBBON_SECS: Secs = 1800.0;
/// Most ended jobs the ribbon keeps, however fast they end.
const RIBBON_JOBS: usize = 200;

/// A job that usually takes at most this long may pass a big one that waits (`Core::is_quick`).
const QUICK_SECS: Secs = 30.0;
/// A test run of at most this many files is small, and from this many waiting ones on a team is told to join them.
const SMALL_RUN: u32 = 2;
const SMALL_RUNS: usize = 3;
/// Guard messages the Jobs page keeps.
const GUARD_LOG: usize = 5;
/// So long without a key or the mouse: nobody is at the PC, so a gate does not ask.
const IDLE_PC_SECS: Secs = 15.0 * 60.0;

/// Text of a script as one short line of a log.
fn one_line(text: &str) -> String {
    let words: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect();
    words.join(" ").chars().take(300).collect()
}

/// How an entry of the ribbon ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Passed,
    Failed,
    /// Released without an exit code.
    Ended,
    Requeued,
    Killed,
    /// No heartbeat any more.
    Lost,
    /// Answered by the result cache; never a job.
    Cached,
}

impl Outcome {
    fn of(reason: EndReason, exit_code: Option<i32>) -> Self {
        match (reason, exit_code) {
            (EndReason::Requeued, _) => Self::Requeued,
            (EndReason::Killed, _) => Self::Killed,
            (EndReason::Stale, _) => Self::Lost,
            (EndReason::Released, Some(0)) => Self::Passed,
            (EndReason::Released, Some(_)) => Self::Failed,
            (EndReason::Released, None) => Self::Ended,
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            Self::Passed => "passed",
            Self::Failed => "failed",
            Self::Ended => "ended",
            Self::Requeued => "requeued",
            Self::Killed => "killed",
            Self::Lost => "lost",
            Self::Cached => "from cache",
        }
    }
}

/// One ended job (or cache answer) of the last `RIBBON_SECS`.
#[derive(Clone, Debug)]
pub struct Done {
    pub start: Secs,
    pub end: Secs,
    pub outcome: Outcome,
    /// None for a cache answer, which never was a job.
    pub job: Option<Arc<FinishedJob>>,
}

impl Done {
    /// `epoch_unix` is the unix time of the broker clock's zero; a job from before this start ends below zero.
    pub fn of(job: Arc<FinishedJob>, epoch_unix: f64) -> Self {
        Self {
            start: job.started_unix - epoch_unix,
            end: job.ended_unix - epoch_unix,
            outcome: Outcome::of(job.end_reason, job.exit_code),
            job: Some(job),
        }
    }
}

/// Result cache answers since Slipway started.
#[derive(Clone, Copy, Debug, Default)]
pub struct CacheStats {
    /// Answered from a stored result.
    pub hits: u32,
    /// Answered by joining an identical run that was in progress.
    pub joined: u32,
    /// Had to run.
    pub misses: u32,
}

impl Load {
    /// Appends a point and drops the ones older than `LOAD_HISTORY_SECS`.
    pub fn push(&mut self, p: LoadPoint) {
        self.history.push_back(p);
        while self
            .history
            .front()
            .is_some_and(|f| p.t - f.t > LOAD_HISTORY_SECS)
        {
            self.history.pop_front();
        }
    }
}

/// Samples the machine once per tick. Phase 2 implements it in `sysmon.rs`.
pub trait LoadSource: Send {
    /// Updates the machine figures of `load` in place.
    fn refresh(&mut self, now: Secs, load: &mut Load);
}

/// A constant load, for tests and until the real sampler exists.
pub struct FixedLoad {
    pub cpu: f32,
    pub ram_free_gb: f32,
}
impl LoadSource for FixedLoad {
    fn refresh(&mut self, now: Secs, load: &mut Load) {
        load.cpu_avg = self.cpu;
        load.ram_free_gb = self.ram_free_gb;
        load.push(LoadPoint {
            t: now,
            cpu: self.cpu,
            ram_free_gb: self.ram_free_gb,
        });
    }
}

/// One ended job, handed to the `JobSink` (history) when it is released, killed or reaped.
#[derive(Clone, Debug, Serialize)]
pub struct FinishedJob {
    pub ticket: Ticket,
    pub kind: Kind,
    pub requester: String,
    pub command: String,
    pub cwd: String,
    pub workers: u32,
    pub started_unix: f64,
    pub ended_unix: f64,
    pub duration_secs: f64,
    pub exit_code: Option<i32>,
    pub end_reason: EndReason,
    /// From jest's `result.json` next to the job's log, when the log glob resolves.
    pub passed: Option<u32>,
    pub failed: Option<u32>,
    pub suites_total: Option<u32>,
    pub failing_suites: Vec<String>,
    pub label: Option<String>,
    pub rdb: bool,
    /// The most RAM its processes held at one time; None = never measured.
    pub peak_gb: Option<f32>,
}

pub trait JobSink: Send + Sync {
    fn record(&self, job: &FinishedJob);
    /// The suite total of the last recorded run of `command`.
    fn last_suite_total(&self, _command: &str) -> Option<u32> {
        None
    }
    /// Where the recorded jobs ran.
    fn job_paths(&self) -> Vec<crate::folders::JobPath> {
        Vec::new()
    }
}
pub struct NullSink;
impl JobSink for NullSink {
    fn record(&self, _job: &FinishedJob) {}
}

pub struct Deps {
    pub proc_ctl: Arc<dyn ProcCtl>,
    pub sink: Arc<dyn JobSink>,
    pub load: Box<dyn LoadSource>,
    pub lanes: Arc<dyn lanes::Host>,
    pub procs: crate::others::ProcSampler,
}

impl Deps {
    /// No process control, no history, no idle detection, no lanes and a quiet fixed load.
    pub fn fake() -> Self {
        Self {
            proc_ctl: Arc::new(NoProcCtl),
            sink: Arc::new(NullSink),
            load: Box::new(FixedLoad {
                cpu: 10.0,
                ram_free_gb: 16.0,
            }),
            lanes: Arc::new(lanes::NoLanes),
            procs: crate::others::ProcSampler::fake(),
        }
    }
}

pub struct Core {
    pub sched: Scheduler,
    pub config: Config,
    /// Where `set_config` saves; None in tests.
    pub config_path: Option<PathBuf>,
    pub load: Load,
    /// Jest suite progress per running ticket, read from the logs by the tick (`guard.rs`).
    pub progress: HashMap<Ticket, JobProgress>,
    /// Ended jobs whose job object is still held; the listed ones are leftovers.
    pub ended: Vec<Leftover>,
    meter: Meter,
    /// (time, cores of all jobs and the test databases) per tick over `CPU_WINDOW_SECS`.
    job_cores: VecDeque<(Secs, f32)>,
    /// (seconds, runs) by `naming::usual_key`: loaded from history once at start, then added to as jobs end. Their
    /// average is the expected time of a job.
    pub job_stats: HashMap<String, (f64, f64)>,
    /// The last RAM peaks (GB) of lint, type check and build jobs by the same key, loaded and added to the same way.
    pub job_peaks: HashMap<String, Vec<f32>>,
    /// Ended jobs of the last `RIBBON_SECS`, oldest first.
    pub ribbon: VecDeque<Done>,
    /// What the guard did, newest first: (local minutes of the day, message).
    pub guard_log: VecDeque<(u32, String)>,
    pub cache_stats: CacheStats,
    /// Local minutes of the day of the last request a script sent.
    pub script_seen: Option<u32>,
    /// The last automatic `jt-*` cleanup: (local minutes of the day, folders removed, bytes freed).
    pub jt_cleaned: Option<(u32, usize, u64)>,
    /// The automatic removal of worktrees and leftovers.
    pub removals: crate::removal::Removals,
    /// The last look at the worktrees and leftovers.
    pub look: crate::clean::Look,
    /// What the staging watch found wrong; None while it is good or off.
    pub staging: Option<String>,
    /// What is wrong with the planned work now, by key (`routine.rs`).
    pub routine: Vec<(String, String)>,
    /// Where each landing is, as `land.sh` reports it (`steps.rs`).
    pub landings: crate::steps::Landings,
    /// The steps the running commands said they have (`steps.rs`). For show only.
    pub plans: crate::steps::Plans,
    /// The changes before their landing (`changes.rs`).
    pub changes: crate::changes::Changes,
    /// The projects jobs ran in; names them on the page and in `slipway status` when there is more than one.
    pub projects: Arc<crate::projects::Projects>,
    /// The tray toggle.
    pub user_mode_manual: bool,
    pub foreign_busy: u32,
    /// The marks of the card jobs (`Mirror::card_marks`); `cards_outside` leaves out those of our jobs.
    pub card_marks: Vec<CardMark>,
    /// See `Env::stale_jobs`; counted by `sweep_leftovers`.
    pub stale_jobs: u32,
    /// Logical CPU cores of this PC.
    pub cores: u32,
    /// Slipway is shutting down: no job gets limits any more.
    pub closing: bool,
    /// The port the listener is bound to (differs from `config.port` when that is 0).
    pub bound_port: Option<u16>,
}

/// The CPU time of all jobs, read from their job objects: from the grant until the object is let go, so the work of a
/// job after the last tick it was running counts too.
#[derive(Default)]
struct Meter {
    /// (time, CPU seconds) of the last reading per job object, the ones of ended jobs included.
    last: HashMap<Ticket, (Secs, f64)>,
    /// CPU seconds of all jobs since `cores` took them, and when that was.
    secs: f64,
    since: Secs,
}

impl Meter {
    /// Counts what job `t` used since its last reading, and gives that reading; the first one is the baseline.
    fn read(&mut self, t: Ticket, now: Secs, cpu_secs: f64) -> (Secs, f64) {
        let before = self.last.insert(t, (now, cpu_secs));
        let before = before.unwrap_or((now, cpu_secs));
        self.secs += (cpu_secs - before.1).max(0.0);
        before
    }

    /// The cores all jobs used since the last call; None when no time passed.
    fn cores(&mut self, now: Secs) -> Option<f32> {
        let secs = now - self.since;
        if secs <= 0.0 {
            return None;
        }
        self.since = now;
        Some((std::mem::take(&mut self.secs) / secs) as f32)
    }
}

impl Core {
    /// "I am using this PC" is on. Slipway never switches it by itself (owner 2026-12-22: always full speed).
    pub fn user_mode(&self) -> bool {
        self.user_mode_manual
    }

    /// The usual duration of this command in this package; None when it never ended by itself before.
    pub fn expected_secs(&self, req: &Request) -> Option<Secs> {
        let key = crate::naming::usual_key(&req.into());
        self.job_stats.get(&key).map(|(secs, runs)| secs / runs)
    }

    /// The RAM to reserve for this lint, type check or build: its highest peak of the last runs. For a script the median
    /// of them (of the two middle ones the upper), since one script may do light and heavy work; for a script that never
    /// ran, from the runs of `naming::script_family`.
    fn expected_ram(&self, req: &Request) -> Option<f32> {
        if !flat_ram(req.kind) {
            return None;
        }
        let keys = crate::naming::peak_keys(&req.into());
        let peaks = keys.iter().find_map(|key| self.job_peaks.get(key))?;
        if req.kind != Kind::Script {
            return peaks.iter().copied().reduce(f32::max);
        }
        let mut sorted = peaks.clone();
        sorted.sort_by(f32::total_cmp);
        sorted.get(sorted.len() / 2).copied()
    }

    /// Usually done within half a minute with at most 1 GB, or a test run of one or two files without a database.
    fn is_quick(&self, req: &Request) -> bool {
        let short = self.expected_secs(req).map(|s| s <= QUICK_SECS);
        if flat_ram(req.kind) {
            return short == Some(true) && self.expected_ram(req).is_some_and(|gb| gb <= 1.0);
        }
        req.kind == Kind::Jest
            && !req.rdb
            && req.suites.is_some_and(|n| n <= 2)
            && short != Some(false)
    }

    /// Completes a new request with what the broker knows: its true kind, its team, the RAM it needs, whether it is quick.
    pub fn prepare(&self, req: &mut Request) {
        req.kind = crate::history::true_kind(req.kind, &req.command);
        req.team = crate::naming::team(&req.team, &req.requester, &req.cwd, &req.command);
        req.ram_gb = self.expected_ram(req);
        req.quick = self.is_quick(req);
    }

    /// Notes the RAM peak of a released lint, type check, build or script, for the same work that waits and comes later.
    pub fn learn_peak(&mut self, f: &Finished) {
        let run = &f.run;
        if f.reason != EndReason::Released || !flat_ram(run.req.kind) || run.peak_gb <= 0.0 {
            return;
        }
        for key in crate::naming::peak_keys(&(&run.req).into()) {
            crate::history::add_peak(self.job_peaks.entry(key).or_default(), run.peak_gb);
        }
        for i in 0..self.sched.queue.len() {
            let ram = self.expected_ram(&self.sched.queue[i].req);
            self.sched.queue[i].req.ram_gb = ram;
        }
    }

    /// Adds to the ribbon and drops what is too old or too much.
    pub fn push_done(&mut self, done: Done) {
        let now = done.end;
        self.ribbon.push_back(done);
        while self.ribbon.len() > RIBBON_JOBS
            || self
                .ribbon
                .front()
                .is_some_and(|d| now - d.end > RIBBON_SECS)
        {
            self.ribbon.pop_front();
        }
    }

    /// One line per gate that has waited for Allow for at least `least` seconds.
    pub fn gate_lines(&self, now: Secs, least: Secs) -> Vec<String> {
        let waits = self.sched.queue.iter().filter_map(|q| {
            let since = *self.sched.gate_waits.get(&q.ticket)?;
            (now - since >= least).then(|| {
                format!(
                    "Gate waits for Allow: {}, ticket {}, for {}. On the owner's word only: slipway allow {} --said \"<their words>\"\n",
                    self.projects.label(&q.req.cwd, &crate::naming::who(&q.req)),
                    q.ticket,
                    crate::ui::fmt_dur(now - since),
                    q.ticket
                )
            })
        });
        waits.collect()
    }

    pub fn log_guard(&mut self, message: String) {
        self.guard_log
            .push_front((crate::winproc::local_minutes(), message));
        self.guard_log.truncate(GUARD_LOG);
    }

    pub fn env(&self, now: Secs) -> Env {
        Env {
            now,
            cpu_avg: self.load.cpu_avg,
            ram_free_gb: self.load.ram_free_gb,
            user_mode: self.user_mode(),
            foreign_busy: self.foreign_busy,
            stale_jobs: self.stale_jobs,
            gates_held: self.config.night_window_enabled
                && !crate::scheduler::in_window(
                    crate::winproc::local_minutes(),
                    &self.config.night_start,
                    &self.config.night_end,
                ),
            // Nobody at the keyboard: there is nobody to ask, and nobody a gate would disturb.
            gate_ask: self.config.gate_ask_in_user_mode
                && self.user_mode()
                && crate::winproc::idle_secs() < IDLE_PC_SECS,
            cores: self.cores,
            jobs_avg: self.load.jobs_avg,
            db_cores: self.load.others.databases.cores,
            named_cores: self.load.others.named_cores(),
            card: self.load.card,
            card_asking: self.load.card_asking,
            cards_outside: self.cards_outside().count() as u32,
        }
    }

    /// The card jobs this broker does not know. One that waits here with a mark of the file queue is not one of them:
    /// its turn comes from here now.
    pub fn cards_outside(&self) -> impl Iterator<Item = &CardMark> {
        let ours = |m: &&CardMark| m.win_pid.is_some_and(|p| self.sched.knows(p));
        self.card_marks.iter().filter(move |m| !ours(m))
    }

    /// What is free right now.
    pub fn capacity(&self, now: Secs) -> Capacity {
        self.sched.capacity(&self.config, &self.env(now))
    }

    /// The leftovers to show.
    pub fn leftovers(&self) -> impl Iterator<Item = &Leftover> {
        self.ended.iter().filter(|e| e.listed)
    }

    /// Keeps an ended job's object: after the grace, whatever still runs in it is a leftover.
    fn end(&mut self, f: &Finished) {
        self.learn_peak(f);
        self.ended.push(Leftover {
            ticket: f.run.ticket,
            requester: f.run.req.requester.clone(),
            command: f.run.req.command.clone(),
            win_pid: f.run.req.win_pid,
            ended_at: f.ended_at,
            reason: f.reason,
            listed: false,
            ignored: false,
            processes: 0,
            ram_mb: 0.0,
            client_alive: false,
        });
    }

    /// Client pids of the running (except `but`) and queued jobs, and the members of those running ones.
    fn live_pids(&self, ctl: &dyn ProcCtl, but: Ticket) -> HashSet<u32> {
        let mut pids: HashSet<u32> = self
            .sched
            .queue
            .iter()
            .filter_map(|q| q.req.win_pid)
            .collect();
        for r in self.sched.running.iter().filter(|r| r.ticket != but) {
            pids.extend(r.req.win_pid);
            pids.extend(ctl.members(r.ticket));
        }
        pids
    }

    /// Tracks the client of running ticket `t` and sets its job's limits.
    fn track(&mut self, ctl: &dyn ProcCtl, t: Ticket, pid: u32, now: Secs) {
        // The same shell asking again (a RAM requeue, or a second run) is still inside its ended job.
        let before = self
            .ended
            .iter()
            .position(|e| !e.ignored && e.win_pid == Some(pid));
        let handed = before.filter(|&i| {
            let old = self.ended[i].ticket;
            let live = self.live_pids(ctl, t);
            // Not while that job also holds another ticket's client.
            let shared = ctl
                .members(old)
                .iter()
                .any(|p| *p != pid && live.contains(p));
            !shared && ctl.hand_over(old, t, pid)
        });
        match handed {
            Some(i) => {
                let old = self.ended.remove(i).ticket;
                if let Some(u) = ctl.usage(t) {
                    self.meter.read(old, now, u.cpu_secs);
                }
                self.meter.last.remove(&old);
            }
            None => {
                let named = self.sched.running.iter().find(|r| r.ticket == t);
                // A client that died in the queue may have left its pid to another process: that one gets no job.
                // (Unreadable both times compares equal, so such a client is tracked as before.)
                if ctl.start_of(pid) == named.and_then(|r| r.req.pid_start) {
                    ctl.track(t, pid);
                }
            }
        }
        // The baseline of the first interval.
        if let Some(u) = ctl.usage(t) {
            self.meter.read(t, now, u.cpu_secs);
        }
        // Every job but the gate gets the same share of a CPU that more than one of them wants.
        let gate = self
            .sched
            .running
            .iter()
            .any(|r| r.ticket == t && r.req.kind == Kind::Gate);
        if !gate {
            ctl.share_cpu(t);
        }
        self.apply_limits(ctl, t, true);
    }

    /// Job limits of ticket `t`: one shared core mask for every job but the gate, low priority in user mode and when no core is set aside. Set when
    /// they change (`force`: whatever was set before).
    fn apply_limits(&mut self, ctl: &dyn ProcCtl, t: Ticket, force: bool) {
        if self.closing {
            return;
        }
        // With no core set aside, the programs in use come before the jobs by priority.
        let below = self.user_mode() || self.config.cores_reserved == 0;
        let shared = shared_mask(
            self.cores,
            owner_cores(&self.config, self.user_mode(), self.cores),
        );
        let Some(r) = self.sched.running.iter_mut().find(|r| r.ticket == t) else {
            return;
        };
        let mask = if r.req.kind == Kind::Gate { 0 } else { shared };
        if r.req.win_pid.is_some()
            && (force || (mask, below) != (r.cpu_mask, r.below_normal))
            && ctl.limit(t, mask, below)
        {
            (r.cpu_mask, r.below_normal) = (mask, below);
        }
    }

    /// The cores of all jobs and the test databases over the same seconds as `Load::cpu_avg`.
    fn average_jobs(&mut self, now: Secs) {
        let Some(cores) = self.meter.cores(now) else {
            return;
        };
        let q = &mut self.job_cores;
        q.push_back((now, cores + self.load.others.databases.cores));
        while q
            .front()
            .is_some_and(|&(t, _)| now - t > crate::sysmon::CPU_WINDOW_SECS)
        {
            q.pop_front();
        }
        self.load.jobs_avg = q.iter().map(|&(_, x)| x).sum::<f32>() / q.len() as f32;
    }

    /// Drops the ended jobs whose object is empty, and after the grace lists the others as leftovers (or ends them,
    /// when the setting says so).
    fn sweep_leftovers(&mut self, ctl: &dyn ProcCtl, now: Secs) {
        if self.ended.is_empty() {
            self.stale_jobs = 0;
            return;
        }
        let live = self.live_pids(ctl, 0);
        let auto = self.config.kill_leftovers;
        let mut stale = 0;
        self.ended.retain_mut(|e| {
            let usage = ctl.usage(e.ticket);
            if let Some(u) = &usage {
                self.meter.read(e.ticket, now, u.cpu_secs);
            }
            let Some(u) = usage.filter(|u| u.processes > 0) else {
                ctl.forget(e.ticket);
                self.meter.last.remove(&e.ticket);
                return false;
            };
            if e.ignored {
                return true;
            }
            stale += u32::from(e.reason == EndReason::Stale);
            // A job that holds a running or waiting client is not left over: killing it would kill that client.
            e.listed = now - e.ended_at >= LEFTOVER_GRACE_SECS
                && !ctl.members(e.ticket).iter().any(|p| live.contains(p));
            if !e.listed {
                return true;
            }
            e.processes = u.processes;
            e.ram_mb = u.ram_bytes as f32 / MIB;
            e.client_alive = ctl.client_alive(e.ticket);
            // Automatically only after the client released the ticket and left: a stale or requeued client may still
            // be at work.
            if auto && e.reason == EndReason::Released && !e.client_alive {
                eprintln!(
                    "slipway: ending {} leftover processes of ticket {} ({})",
                    e.processes, e.ticket, e.requester
                );
                ctl.end_job(e.ticket);
                ctl.forget(e.ticket);
                self.meter.last.remove(&e.ticket);
                return false;
            }
            true
        });
        self.stale_jobs = stale;
    }
}

const MIB: f32 = 1024.0 * 1024.0;

/// A short plain word from a client (a phase or a lane name), else None.
fn word(v: Option<&str>) -> Option<String> {
    v.filter(|v| (1..=16).contains(&v.len()))
        .filter(|v| v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .map(str::to_string)
}

/// Every logical core but the lowest `keep`, which stay free for the owner; 0 = no lock.
fn shared_mask(cores: u32, keep: u32) -> u64 {
    let n = cores.min(64);
    if keep == 0 || keep >= n {
        0
    } else {
        (u64::MAX >> (64 - n)) & (u64::MAX << keep)
    }
}

/// Time constant of the smoothing of a job's measured cores.
const SMOOTH_SECS: Secs = 5.0;

pub struct AppState {
    pub core: Mutex<Core>,
    /// Woken on every state change; long-polls wait on it.
    pub notify: Notify,
    /// The context the pages draw on, so a state change can ask for a frame.
    pub ui_ctx: Mutex<Option<egui::Context>>,
    pub proc_ctl: Arc<dyn ProcCtl>,
    pub sink: Arc<dyn JobSink>,
    load_source: Mutex<Box<dyn LoadSource>>,
    procs: Mutex<crate::others::ProcSampler>,
    /// Stall and RAM guard state (`guard.rs`).
    pub guard: Mutex<crate::guard::Guard>,
    pub lanes: Arc<lanes::Lanes>,
    /// Taken before `core`, never while it is held: the slot dirs are written outside the core lock.
    pub mirror: Mutex<Mirror>,
    epoch: Instant,
    epoch_unix: f64,
}

pub type Shared = Arc<AppState>;

pub const CANCEL_REASON: &str = "cancelled in the Slipway queue";

impl AppState {
    pub fn new(config: Config, config_path: Option<PathBuf>, deps: Deps) -> Shared {
        let mut load = Load::default();
        let mut source = deps.load;
        source.refresh(0.0, &mut load);
        let mirror = Mirror::new(config.mirror_path());
        let core = Core {
            sched: Scheduler::new(),
            config,
            config_path,
            load,
            progress: HashMap::new(),
            ended: Vec::new(),
            meter: Meter::default(),
            job_cores: VecDeque::new(),
            job_stats: HashMap::new(),
            job_peaks: HashMap::new(),
            ribbon: VecDeque::new(),
            guard_log: VecDeque::new(),
            cache_stats: CacheStats::default(),
            script_seen: None,
            jt_cleaned: None,
            removals: Default::default(),
            look: Default::default(),
            staging: None,
            routine: Vec::new(),
            landings: Default::default(),
            plans: Default::default(),
            changes: Default::default(),
            projects: Default::default(),
            user_mode_manual: false,
            foreign_busy: mirror.foreign_busy(),
            card_marks: mirror.card_marks(),
            stale_jobs: 0,
            cores: crate::config::threads(),
            closing: false,
            bound_port: None,
        };
        Arc::new(Self {
            core: Mutex::new(core),
            notify: Notify::new(),
            ui_ctx: Mutex::new(None),
            proc_ctl: deps.proc_ctl,
            sink: deps.sink,
            load_source: Mutex::new(source),
            procs: Mutex::new(deps.procs),
            guard: Mutex::new(crate::guard::Guard::default()),
            lanes: lanes::Lanes::new(deps.lanes),
            mirror: Mutex::new(mirror),
            epoch: Instant::now(),
            epoch_unix: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0),
        })
    }

    pub fn lock(&self) -> MutexGuard<'_, Core> {
        self.core.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Seconds on the scheduler clock.
    pub fn now(&self) -> Secs {
        self.epoch.elapsed().as_secs_f64()
    }

    pub fn to_unix(&self, t: Secs) -> f64 {
        self.epoch_unix + t
    }

    /// Asks the host for a new frame; nothing happens before a page was drawn.
    pub fn repaint(&self) {
        let ctx = self
            .ui_ctx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(ctx) = ctx {
            ctx.request_repaint();
        }
    }

    fn changed(&self) {
        self.repaint();
        self.notify.notify_waiters();
    }

    fn lock_mirror(&self) -> MutexGuard<'_, Mirror> {
        self.mirror.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes the mirrored slot dirs match the running jobs. The mirror lock is taken first, so two syncs cannot
    /// apply their lists out of order; the core lock is held only to copy the list.
    fn sync_mirror(&self) {
        let mut mirror = self.lock_mirror();
        let jobs: Vec<MirrorJob> = {
            let c = self.lock();
            c.sched
                .running
                .iter()
                .map(|r| MirrorJob {
                    ticket: r.ticket,
                    gate: r.req.kind == Kind::Gate && c.config.gate_exclusive,
                    shell_pid: r.req.shell_pid,
                    win_pid: r.req.win_pid,
                })
                .collect()
        };
        mirror.sync(&jobs);
    }

    /// Runs admission; returns how many jobs it granted.
    fn admit_locked(c: &mut Core, now: Secs, proc_ctl: &dyn ProcCtl) -> usize {
        let env = c.env(now);
        if let Some(config) = &c.config_path {
            let list = crate::priority::read(&config.with_file_name(crate::priority::FILE));
            for q in c.sched.queue.iter_mut() {
                q.req.priority = crate::priority::of(&list, &q.req);
            }
        }
        let grants = c.sched.admit(&c.config, &env);
        for &(t, _) in &grants {
            let pid = c.sched.running.iter().find(|r| r.ticket == t);
            // Under the core lock, so a client polling for its grant cannot see it before its job is set up.
            if let Some(pid) = pid.and_then(|r| r.req.win_pid) {
                c.track(proc_ctl, t, pid, now);
            }
        }
        grants.len()
    }

    /// Runs `f` on the core, then admission, then wakes the long-polls.
    fn with_admit<T>(&self, f: impl FnOnce(&mut Core, Secs) -> T) -> T {
        let now = self.now();
        let out = {
            let mut g = self.lock();
            let out = f(&mut g, now);
            Self::admit_locked(&mut g, now, &*self.proc_ctl);
            out
        };
        self.sync_mirror();
        self.changed();
        out
    }

    pub fn acquire(&self, req: Request) -> Ticket {
        self.acquire_again(req, 0)
    }

    /// `waited`: the seconds a client says it waited in the Slipway that ran before this one. It counts for no longer than
    /// the asking process lives, and for nothing when that is not known.
    pub fn acquire_again(&self, mut req: Request, waited: u64) -> Ticket {
        // A client that does not count its test files: the last run of the same command did.
        if req.kind == Kind::Jest && req.suites.is_none() {
            req.suites = self.sink.last_suite_total(&req.command);
        }
        // Read now, while the client waits for the answer: at the grant the pid may be another process's.
        req.pid_start = req.win_pid.and_then(|p| self.proc_ctl.start_of(p));
        // Read from the disk before the lock is taken.
        let projects = self.lock().projects.clone();
        let new = !projects.knows(&req.cwd);
        let found = new.then(|| projects.find(&req.cwd)).flatten();
        // Before `store`: with a second holder it would copy the whole list.
        drop(projects);
        self.with_admit(|c, now| {
            if let Some(found) = found {
                Arc::make_mut(&mut c.projects).store(&req.cwd, found);
            }
            c.prepare(&mut req);
            let gate_first = c.config.gate_first;
            let waited = waited.min(req.pid_start.map_or(0, age_secs));
            let t = c.sched.enqueue(req, now, gate_first);
            c.sched.waited_before(t, waited as Secs);
            t
        })
    }

    /// The ticket's state.
    pub fn poll(&self, t: Ticket) -> Poll {
        let now = self.now();
        self.lock().sched.poll(t, now)
    }

    /// `phase` and `lane` are what the client says it is doing; absent or unusable ones keep the last value.
    pub fn started(
        &self,
        t: Ticket,
        win_pid: Option<u32>,
        log_glob: Option<String>,
        phase: Option<&str>,
        lane: Option<&str>,
    ) -> bool {
        let now = self.now();
        let born = win_pid.and_then(|p| self.proc_ctl.start_of(p));
        let mut c = self.lock();
        if let Some(r) = c.sched.running.iter_mut().find(|r| r.ticket == t) {
            // A new pid brings its own start time; the one already named keeps the first reading.
            if win_pid.is_some() && win_pid != r.req.win_pid {
                r.req.pid_start = born;
            }
        }
        let ok = c.sched.started(t, win_pid, log_glob, now);
        if let Some(r) = c.sched.running.iter_mut().find(|r| r.ticket == t) {
            let phase = word(phase);
            if phase.as_deref() == Some("run") && r.phase.as_deref() != Some("run") {
                r.run_since = Some(now);
            }
            r.phase = phase.or(r.phase.take());
            r.lane = word(lane).or(r.lane.take());
        }
        // A client that names its runner here (not at the grant) gets that process into its job from now on.
        if let Some(pid) = win_pid.filter(|_| ok) {
            c.track(&*self.proc_ctl, t, pid, now);
        }
        ok
    }

    /// See `Scheduler::workers`.
    pub fn workers(&self, t: Ticket, files_left: u32, busy: u32) -> Option<u32> {
        self.lock().sched.workers(t, files_left, busy)
    }

    pub fn heartbeat(&self, t: Ticket) -> bool {
        let now = self.now();
        self.lock().sched.heartbeat(t, now)
    }

    pub fn release(&self, t: Ticket, exit_code: Option<i32>) -> bool {
        let f = self.with_admit(|c, now| {
            // The RAM guard marked it and is stopping its work, and the client's release came first.
            let f = if c.sched.is_requeued(t) {
                let f = c.sched.requeue(t, now);
                if f.is_some() {
                    c.sched.forget_requeued(t);
                }
                f
            } else {
                c.sched.release(t, exit_code, now)
            };
            if let Some(f) = &f {
                c.end(f);
            }
            f
        });
        let Some(f) = f else {
            return self.lock().sched.forget_requeued(t);
        };
        self.finish(f);
        true
    }

    /// The client gives its grant back before it started anything (another cargo run has its target folder): the job
    /// ends as requeued, which counts in no usual time, and asks again with `requeue_of`.
    pub fn give_back(&self, t: Ticket) -> bool {
        let now = self.now();
        self.lock().sched.mark_requeue_pending(t, now);
        self.release(t, None)
    }

    /// What to tell the client of a waiting job: its team queues many small test runs that one run could do. Only from
    /// the third such run on; None for every other job. Plain text without quotes: the client reads it with a pattern.
    pub fn tip(&self, t: Ticket) -> Option<String> {
        let c = self.lock();
        let small = |r: &Request| r.kind == Kind::Jest && r.suites.is_some_and(|n| n <= SMALL_RUN);
        let me = &c.sched.queue.iter().find(|q| q.ticket == t)?.req;
        // One run takes one folder, and files with or without a database.
        let same: Vec<_> = c
            .sched
            .queue
            .iter()
            .filter(|q| {
                let r = &q.req;
                small(r) && (r.team(), r.rdb, &r.cwd) == (me.team(), me.rdb, &me.cwd)
            })
            .collect();
        let before = same.iter().filter(|q| q.ticket < t).count();
        if !small(me) || before + 1 < SMALL_RUNS {
            return None;
        }
        let files: Vec<&str> = same.iter().filter_map(|q| q.req.label.as_deref()).collect();
        let mut files = files.join(" ").replace(['"', '\\'], "");
        if files.chars().count() > 400 {
            files = files.chars().take(400).collect::<String>() + " ...";
        }
        let rdb = if me.rdb { "--rdb " } else { "" };
        Some(format!(
            "{} test runs of 1 or 2 files of yours wait here. Next time send them as one run, it is done sooner: \
             jt.sh {rdb}{files}",
            same.len()
        ))
    }

    /// Cancels a queued request; its client gets a "cancelled" answer.
    pub fn cancel(&self, t: Ticket) -> bool {
        self.with_admit(|c, now| c.sched.cancel(t, CANCEL_REASON, now))
    }

    /// Moves a queued request one place up or down.
    pub fn move_ticket(&self, t: Ticket, up: bool) -> bool {
        self.with_admit(|c, _| c.sched.move_ticket(t, up))
    }

    pub fn set_paused(&self, paused: bool) {
        self.with_admit(|c, _| c.sched.paused = paused)
    }

    /// Kills a running job's processes, or cancels a queued request.
    pub fn kill(&self, t: Ticket) -> bool {
        let f = self.with_admit(|c, now| c.sched.kill(t, now));
        let Some(f) = f else { return self.cancel(t) };
        self.proc_ctl.kill(t);
        // Kept as ended: whatever survived a failed termination is listed as a leftover; an empty job is dropped.
        self.lock().end(&f);
        self.finish(f);
        true
    }

    /// The Kill button of a leftover: ends the processes still in that job's object.
    pub fn kill_leftover(&self, t: Ticket) -> bool {
        let now = self.now();
        let mut c = self.lock();
        // Checked again now: a client in that job may have asked for a turn since the row was drawn.
        c.sweep_leftovers(&*self.proc_ctl, now);
        let Some(i) = c.ended.iter().position(|e| e.listed && e.ticket == t) else {
            return false;
        };
        c.ended.remove(i);
        c.meter.last.remove(&t);
        self.proc_ctl.end_job(t);
        self.proc_ctl.forget(t);
        true
    }

    /// The Ignore button of a leftover: its processes keep running, without limits, and are not listed again.
    pub fn ignore_leftover(&self, t: Ticket) -> bool {
        let mut c = self.lock();
        let Some(e) = c.ended.iter_mut().find(|e| e.listed && e.ticket == t) else {
            return false;
        };
        (e.listed, e.ignored) = (false, true);
        self.proc_ctl.limit(t, 0, false);
        true
    }

    /// Slipway shuts down: every tracked job gets every core and normal priority back. Nothing is ended.
    pub fn lift_limits(&self) {
        let mut c = self.lock();
        c.closing = true;
        let running = c.sched.running.iter().map(|r| r.ticket);
        for t in running.chain(c.ended.iter().map(|e| e.ticket)) {
            self.proc_ctl.limit(t, 0, false);
        }
    }

    /// The tray toggle; the next tick applies the job priorities.
    pub fn set_user_mode(&self, on: bool) {
        self.with_admit(|c, _| c.user_mode_manual = on)
    }

    /// Applies a new config live and saves it; a port change rebinds on the next tick.
    pub fn set_config(&self, cfg: Config) -> anyhow::Result<()> {
        let path = self.with_admit(|c, _| {
            c.config = cfg.clone();
            c.config_path.clone()
        });
        if let Some(p) = path {
            cfg.save(&p)?;
        }
        Ok(())
    }

    /// Once a second: sample load, idle and the jobs, reap stale tickets, admit, keep the job limits and leftovers.
    pub fn tick(&self) {
        let now = self.now();
        let ctl = &self.proc_ctl;
        {
            let mut c = self.lock();
            let born = |p: u32| ctl.start_of(p);
            let alive = |p: u32| ctl.is_alive(p);
            c.landings.sweep(now, &born, &alive);
            c.plans.sweep(&born, &alive);
        }
        let (mut load, jobs, ended) = {
            let c = self.lock();
            let jobs: Vec<(Ticket, Option<u32>)> = c
                .sched
                .running
                .iter()
                .map(|r| (r.ticket, r.req.win_pid))
                .collect();
            // Ended jobs still holding processes (leftovers) are theirs too, not other programs. Not their client
            // shell: it exits at release, so its pid may already belong to another program.
            let ended: Vec<(Ticket, Option<u32>)> =
                c.ended.iter().map(|e| (e.ticket, None)).collect();
            (c.load.clone(), jobs, ended)
        };
        self.load_source
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .refresh(now, &mut load);
        // Every 5 s: the programs outside the jobs, the lanes and Slipway.
        let others = self.procs.lock().unwrap_or_else(|e| e.into_inner()).sample(
            now,
            std::process::id(),
            || {
                let jobs: HashSet<u32> = jobs
                    .iter()
                    .chain(&ended)
                    .flat_map(|&(t, win_pid)| {
                        let mut pids = self.proc_ctl.members(t);
                        pids.extend(win_pid);
                        pids
                    })
                    .collect();
                let lanes = self.lanes.snapshot().lanes;
                let databases = lanes
                    .iter()
                    .flat_map(|l| [l.mysqld.as_ref().map(|m| m.pid), l.redis])
                    .flatten()
                    .collect();
                crate::others::Known { jobs, databases }
            },
        );
        if let Some(sample) = others {
            load.others = sample;
        }
        let usage: Vec<(Ticket, Usage)> = jobs
            .iter()
            .filter_map(|&(t, _)| Some((t, self.proc_ctl.usage(t)?)))
            .collect();
        let (foreign, marks) = {
            let mirror = self.lock_mirror();
            (mirror.foreign_busy(), mirror.card_marks())
        };
        let dead: Vec<u32> = jobs
            .iter()
            .filter_map(|&(_, p)| p)
            .filter(|&p| !self.proc_ctl.is_alive(p))
            .collect();
        let (finished, changed) = {
            let mut g = self.lock();
            let c = &mut *g;
            let (user_before, queued_before) = (c.user_mode(), c.sched.queue.len());
            load.per_ticket.clear();
            for (t, u) in usage {
                let Some(r) = c.sched.running.iter_mut().find(|r| r.ticket == t) else {
                    continue;
                };
                r.ram_gb = u.ram_bytes as f32 / MIB / 1024.0;
                r.peak_gb = r.peak_gb.max(r.ram_gb);
                let (at, cpu_secs) = c.meter.read(t, now, u.cpu_secs);
                // A baseline taken after this tick read its clock gives no interval yet.
                let cores = if now > at {
                    let cores = ((u.cpu_secs - cpu_secs) / (now - at)).max(0.0);
                    let weight = ((now - at) / (now - at + SMOOTH_SECS)) as f32;
                    let before = r.used_cores.unwrap_or(cores as f32);
                    r.used_cores = Some(before + (cores as f32 - before) * weight);
                    cores
                } else {
                    0.0
                };
                let job = JobLoad {
                    cpu: cores as f32,
                    ram_mb: u.ram_bytes as f32 / MIB,
                    cpu_secs: u.cpu_secs,
                    native: u.native,
                };
                load.per_ticket.insert(t, job);
            }
            // Set below, once the jobs that end in this tick are read too.
            load.jobs_avg = c.load.jobs_avg;
            c.load = load;
            c.foreign_busy = foreign;
            c.card_marks = marks;
            let timeout = c.config.heartbeat_timeout_secs as Secs;
            let finished = c.sched.reap(now, timeout, &|p| !dead.contains(&p));
            for f in &finished {
                c.end(f);
            }
            // Only a change a long-poll can see wakes the waiting requests: a grant, an ended job, a dropped queue
            // entry (the positions behind it move) or user mode flipping.
            let mut changed = !finished.is_empty() || c.sched.queue.len() != queued_before;
            // Before admission, which counts the stale jobs the sweep finds.
            c.sweep_leftovers(&*self.proc_ctl, now);
            c.average_jobs(now);
            changed |= Self::admit_locked(c, now, &*self.proc_ctl) > 0;
            let env = c.env(now);
            c.sched.rebalance(&c.config, &env);
            changed |= c.user_mode() != user_before;
            let running: Vec<Ticket> = c.sched.running.iter().map(|r| r.ticket).collect();
            for t in running {
                c.apply_limits(&*self.proc_ctl, t, false);
            }
            (finished, changed)
        };
        self.sync_mirror();
        if changed {
            self.changed();
        }
        for f in finished {
            self.finish(f);
        }
        crate::guard::tick(self, now);
    }

    /// RAM guard: ends a `requeue_ok` job as requeued and kills only its descendants; the client shell survives,
    /// sees "requeue" on its next heartbeat and asks again with `requeue_of`.
    /// Returns false, and leaves the ticket running, when it has no native work to stop (e.g. a `--rdb` run still
    /// waiting for a lane): requeueing it would free no RAM and leave its client running without a turn.
    pub fn requeue(&self, t: Ticket) -> bool {
        let now = self.now();
        // Mark first, kill second: the client sees jest die and asks at once, and that heartbeat must already
        // answer "requeue" (an "ok" there reports the stopped run as finished).
        if !self.lock().sched.mark_requeue_pending(t, now) {
            return false;
        }
        if self.proc_ctl.kill_descendants(t) == 0 {
            self.lock().sched.forget_requeued(t);
            return false;
        }
        let f = self.with_admit(|c, now| {
            let f = c.sched.requeue(t, now);
            if let Some(f) = &f {
                c.end(f);
            }
            f
        });
        // None: the run ended on its own meanwhile; its work was still stopped.
        if let Some(f) = f {
            self.finish(f);
        }
        true
    }

    /// Gate ask "Allow": the waiting gate may start.
    pub fn allow_gate(&self, t: Ticket) -> bool {
        self.with_admit(|c, _| c.sched.allow_gate(t))
    }

    /// Gate ask "Later": the gate waits 30 minutes, like outside the night window.
    pub fn snooze_gate(&self, t: Ticket) -> bool {
        self.with_admit(|c, now| c.sched.snooze_gate(t, now))
    }

    /// One line per gate that waits for Allow.
    pub fn waiting_gates(&self) -> Vec<String> {
        let now = self.now();
        self.lock().gate_lines(now, 0.0)
    }

    /// `slipway allow`: lets through one gate that waits for Allow now, and writes down who said so. Nothing is
    /// allowed ahead of time. Ok is the gate's requester.
    pub fn allow_waiting_gate(&self, t: Ticket, by: &str, said: &str) -> Result<String, String> {
        let said = one_line(said);
        if said.is_empty() {
            return Err("The owner's words are missing. Nothing was allowed.".into());
        }
        self.with_admit(|c, _| {
            let gate = c.sched.queue.iter().find(|q| q.ticket == t);
            let Some(who) = gate
                .filter(|_| c.sched.gate_waits.contains_key(&t))
                .map(|q| q.req.requester.clone())
            else {
                return Err(format!(
                    "No gate with ticket {t} waits for Allow now. Nothing was allowed."
                ));
            };
            let by = one_line(by);
            if let Some(config) = &c.config_path {
                let line = format!(
                    "{}\tticket {t}\t{who}\tby {by}\tthe owner said: {said}\n",
                    crate::winproc::local_time()
                );
                // The record comes first: an Allow that cannot be written down is not given.
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(config.with_file_name("allow.log"))
                    .and_then(|mut f| std::io::Write::write_all(&mut f, line.as_bytes()))
                    .map_err(|e| {
                        format!("allow.log cannot be written ({e}). Nothing was allowed.")
                    })?;
            }
            c.log_guard(format!(
                "Gate of {who} allowed by {by}: the owner said \"{said}\""
            ));
            c.sched.allow_gate(t);
            Ok(who)
        })
    }

    /// The gate waiting for Allow / Later and its requester.
    pub fn gate_asking(&self) -> Option<(Ticket, String)> {
        let c = self.lock();
        let t = c.sched.gate_asking?;
        c.sched
            .queue
            .iter()
            .find(|q| q.ticket == t)
            .map(|q| (t, c.projects.label(&q.req.cwd, &q.req.requester)))
    }

    /// Toast when a gate, or any job that ran at least `toast_min_minutes`, ends by itself. Kills are a click
    /// and the RAM guard toasts its own stops.
    fn toast_end(&self, job: &FinishedJob) {
        let min_secs = f64::from(self.lock().config.toast_min_minutes) * 60.0;
        let ended_itself = matches!(job.end_reason, EndReason::Released | EndReason::Stale);
        if !ended_itself || (job.kind != Kind::Gate && job.duration_secs < min_secs) {
            return;
        }
        let outcome = match (job.end_reason, job.exit_code) {
            (EndReason::Stale, _) => "lost (no heartbeat)".to_string(),
            (_, Some(0)) => "passed".to_string(),
            (_, Some(code)) => format!("failed (exit {code})"),
            (_, None) => "ended (exit code unknown)".to_string(),
        };
        let mut body = format!(
            "{}, {}",
            job.requester,
            crate::ui::fmt_dur(job.duration_secs)
        );
        if let (Some(p), Some(f)) = (job.passed, job.failed) {
            body.push_str(&format!(", {p} tests passed, {f} failed"));
        }
        crate::notify::toast(
            &format!("Slipway: {} {outcome}", crate::history::kind_str(job.kind)),
            &body,
        );
    }

    /// Builds the history record (with jest counts when the log glob resolves) and hands it to the sink.
    fn finish(&self, f: Finished) {
        let r = &f.run;
        let mut job = FinishedJob {
            ticket: r.ticket,
            kind: r.req.kind,
            requester: r.req.requester.clone(),
            command: r.req.command.clone(),
            cwd: r.req.cwd.clone(),
            workers: r.workers,
            started_unix: self.to_unix(r.granted_at),
            ended_unix: self.to_unix(f.ended_at),
            duration_secs: f.ended_at - r.granted_at,
            exit_code: f.exit_code,
            end_reason: f.reason,
            passed: None,
            failed: None,
            suites_total: None,
            failing_suites: Vec::new(),
            label: r.req.label.clone(),
            rdb: r.req.rdb,
            peak_gb: (r.peak_gb > 0.0).then_some(r.peak_gb),
        };
        if let Some(res) = r
            .req
            .log_glob
            .as_deref()
            .and_then(crate::broker::jest_result)
        {
            job.passed = Some(res.passed);
            job.failed = Some(res.failed);
            job.suites_total = Some(res.suites_total);
            job.failing_suites = res.failing_suites;
        }
        let job = Arc::new(job);
        self.sink.record(&job);
        {
            let mut c = self.lock();
            if f.reason == EndReason::Released {
                // The key `History::job_averages` builds from the same row.
                let key = crate::naming::usual_key(&(&*job).into());
                crate::history::add_run(c.job_stats.entry(key).or_default(), job.duration_secs);
            }
            c.push_done(Done::of(job.clone(), self.epoch_unix));
        }
        // The release already asked for a frame, before the ribbon had this job.
        self.repaint();
        self.toast_end(&job);
    }

    /// `GET /status`: running jobs, queue with position and wait reason, paused, user mode, load, the other programs
    /// by group, what is free and a one-line summary.
    pub fn status_json(&self) -> serde_json::Value {
        let now = self.now();
        let c = self.lock();
        let running: Vec<_> = c
            .sched
            .running
            .iter()
            .map(|r| {
                json!({
                    "ticket": r.ticket, "kind": r.req.kind, "requester": r.req.requester, "command": r.req.command,
                    "workers": r.workers, "elapsed_secs": (now - r.granted_at).round() as u64,
                    "win_pid": r.req.win_pid, "below_normal": r.below_normal,
                    "stalled": r.stalled, "idle": r.idle, "team": crate::naming::who(&r.req),
                    "cores": c.load.per_ticket.get(&r.ticket).map(|l| l.cpu),
                    "ram_mb": c.load.per_ticket.get(&r.ticket).map(|l| l.ram_mb),
                    "progress": c.progress.get(&r.ticket), "label": r.req.label, "rdb": r.req.rdb,
                    "phase": r.phase, "lane": r.lane, "gpu": r.req.gpu,
                })
            })
            .collect();
        let queue: Vec<_> = c
            .sched
            .queue
            .iter()
            .enumerate()
            .map(|(i, q)| {
                json!({
                    "ticket": q.ticket, "kind": q.req.kind, "requester": q.req.requester, "command": q.req.command,
                    "priority": q.req.priority, "position": i + 1, "team": crate::naming::who(&q.req),
                    "why": q.why, "label": q.req.label, "rdb": q.req.rdb, "gpu": q.req.gpu,
                })
            })
            .collect();
        let user_mode = c.user_mode();
        let line = format!(
            "slipway: {} running, {} queued{}{}, cpu {:.0}%, free RAM {:.1} GB",
            running.len(),
            queue.len(),
            if c.sched.paused { ", paused" } else { "" },
            if user_mode { ", user mode" } else { "" },
            c.load.cpu_avg,
            c.load.ram_free_gb
        );
        let capacity = c.capacity(now);
        let room = crate::hold::room(&c);
        json!({
            // What holds the queue back, in one or two plain sentences, and whether another agent team fits on the PC.
            "hold": crate::hold::sentence(&c),
            "room_for_team": room.is_ok(), "room_why": room.err(),
            "line": line, "paused": c.sched.paused, "user_mode": user_mode, "foreign_busy": c.foreign_busy,
            "free_cores": capacity.free_cores, "capacity": capacity,
            "load": { "cpu_avg": c.load.cpu_avg, "ram_free_gb": c.load.ram_free_gb,
                "commit_gb": c.load.commit_gb, "commit_limit_gb": c.load.commit_limit_gb, "card": c.load.card },
            // One line per `others::Part`; names and figures only. The cores add up to `capacity.cores_other`.
            "others": c.load.others.lines(capacity.cores_other),
            "databases": c.load.others.databases,
            "running": running, "queue": queue,
            "leftovers": c.leftovers().collect::<Vec<_>>(),
            "gate_asking": c.sched.gate_asking, "gates_held": c.env(now).gates_held,
        })
    }
}

/// The age in seconds of a process that began at `start` (FILETIME: 100 ns units since 1601).
fn age_secs(start: u64) -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    (now + 11_644_473_600).saturating_sub(start / 10_000_000)
}

impl AppState {
    /// Slipway's data folder (`docs/PHASE2.md`): the folder of the active config file, else Slipway's data folder.
    pub fn data_dir(&self) -> PathBuf {
        let config = self
            .lock()
            .config_path
            .clone()
            .unwrap_or_else(Config::default_path);
        config.parent().map(PathBuf::from).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// A fake process model: records the calls, and answers from what the test sets.
    #[derive(Default)]
    struct Recorder {
        calls: Mutex<Vec<String>>,
        /// Job object per ticket: (cpu seconds, member pids).
        jobs: Mutex<HashMap<Ticket, (f64, Vec<u32>)>>,
        client_alive: std::sync::atomic::AtomicBool,
        /// Start time per pid; a pid without one is unreadable.
        starts: Mutex<HashMap<u32, u64>>,
        usages: std::sync::atomic::AtomicUsize,
        /// Working set every job reports, in MB; 0 = 3 MB.
        ram_mb: std::sync::atomic::AtomicU64,
    }
    impl Recorder {
        fn log(&self, call: String) {
            self.calls.lock().unwrap().push(call);
        }
        fn took(&self) -> Vec<String> {
            std::mem::take(&mut self.calls.lock().unwrap())
        }
        fn job(&self, t: Ticket, cpu_secs: f64, pids: &[u32]) {
            self.jobs
                .lock()
                .unwrap()
                .insert(t, (cpu_secs, pids.to_vec()));
        }
        fn set_client_alive(&self, alive: bool) {
            self.client_alive
                .store(alive, std::sync::atomic::Ordering::Relaxed);
        }
    }
    impl ProcCtl for Recorder {
        fn is_alive(&self, _win_pid: u32) -> bool {
            true
        }
        fn start_of(&self, win_pid: u32) -> Option<u64> {
            self.starts.lock().unwrap().get(&win_pid).copied()
        }
        fn track(&self, t: Ticket, win_pid: u32) {
            self.log(format!("track {t} {win_pid}"));
            self.jobs
                .lock()
                .unwrap()
                .entry(t)
                .or_insert((0.0, vec![win_pid]));
        }
        fn hand_over(&self, from: Ticket, to: Ticket, _win_pid: u32) -> bool {
            self.log(format!("hand_over {from} {to}"));
            let mut jobs = self.jobs.lock().unwrap();
            let job = jobs.remove(&from);
            job.map(|j| jobs.insert(to, j)).is_some()
        }
        fn limit(&self, t: Ticket, affinity: u64, below_normal: bool) -> bool {
            self.log(format!("limit {t} {affinity:x} {below_normal}"));
            true
        }
        fn usage(&self, t: Ticket) -> Option<Usage> {
            self.usages
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            self.jobs.lock().unwrap().get(&t).map(|(cpu, pids)| Usage {
                cpu_secs: *cpu,
                ram_bytes: match self.ram_mb.load(std::sync::atomic::Ordering::Relaxed) {
                    0 => 3 << 20,
                    mb => mb << 20,
                },
                processes: pids.len() as u32,
                native: true,
            })
        }
        fn share_cpu(&self, t: Ticket) -> bool {
            self.log(format!("share {t}"));
            true
        }
        fn members(&self, t: Ticket) -> Vec<u32> {
            self.jobs
                .lock()
                .unwrap()
                .get(&t)
                .map(|j| j.1.clone())
                .unwrap_or_default()
        }
        fn client_alive(&self, _t: Ticket) -> bool {
            self.client_alive.load(std::sync::atomic::Ordering::Relaxed)
        }
        fn kill(&self, t: Ticket) {
            self.log(format!("kill {t}"));
        }
        fn end_job(&self, t: Ticket) {
            self.log(format!("end_job {t}"));
        }
        fn forget(&self, t: Ticket) {
            self.log(format!("forget {t}"));
            self.jobs.lock().unwrap().remove(&t);
        }
    }

    /// `acquire` that must be granted at once.
    fn grant(s: &Shared, req: Request) -> Ticket {
        let t = s.acquire(req);
        assert_eq!(s.poll(t), Poll::Granted { workers: 1 });
        t
    }

    /// Releases the ticket, moves every ended job past the leftover grace and ticks.
    fn release_and_age(s: &Shared, t: Ticket) {
        assert!(s.release(t, Some(0)));
        for e in s.lock().ended.iter_mut() {
            e.ended_at -= LEFTOVER_GRACE_SECS;
        }
        s.tick();
    }

    fn listed(s: &Shared) -> Vec<Ticket> {
        s.lock().leftovers().map(|e| e.ticket).collect()
    }

    #[test]
    fn the_job_mask_follows_the_reserved_cores_and_user_mode_lowers_all() {
        assert_eq!(shared_mask(32, 2), 0xffff_fffc);
        assert_eq!(shared_mask(64, 4), !0b1111);
        assert_eq!(shared_mask(32, 0), 0);
        assert_eq!(shared_mask(2, 2), 0);
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let a = grant(&s, request(Some(11)));
        let b = grant(&s, request(Some(12)));
        let calls = rec.took();
        for t in [a, b] {
            assert!(
                calls.contains(&format!("limit {t} fffffffc false")),
                "{calls:?}"
            );
        }
        s.tick();
        let calls = rec.took();
        assert!(
            !calls.iter().any(|c| c.starts_with("limit")),
            "limits are set on a change, not every tick: {calls:?}"
        );
        s.set_user_mode(true);
        s.tick();
        assert!(rec.took().contains(&format!("limit {a} fffffff0 true")));
        {
            let mut c = s.lock();
            (c.config.cores_reserved, c.config.cores_reserved_user) = (0, 0);
        }
        s.tick();
        assert!(rec.took().contains(&format!("limit {b} 0 true")));
        s.release(a, None);
        s.release(b, None);
        {
            let mut c = s.lock();
            c.config.cores_reserved = 2;
            c.config.gate_ask_in_user_mode = false;
        }
        let mut gate = request(Some(13));
        gate.kind = Kind::Gate;
        // A gate gets the usable cores, not the one worker of `grant`'s jobs.
        let g = s.acquire(gate);
        assert!(matches!(s.poll(g), Poll::Granted { .. }));
        assert!(rec.took().contains(&format!("limit {g} 0 true")));
    }

    #[test]
    fn the_tick_measures_cores_and_ram_and_a_stale_job_still_counts() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        s.acquire(request(Some(22)));
        let t = s.lock().sched.running[0].ticket;
        std::thread::sleep(std::time::Duration::from_millis(20));
        rec.job(t, 0.01, &[22]);
        s.tick();
        {
            let c = s.lock();
            let r = &c.sched.running[0];
            assert!(r.used_cores.is_some_and(|u| u > 0.0), "{r:?}");
            assert_eq!(r.ram_gb, 3.0 / 1024.0);
        }
        let timeout = s.lock().config.heartbeat_timeout_secs as Secs;
        s.lock().sched.running[0].last_heartbeat -= timeout + 1.0;
        s.tick();
        let now = s.now();
        let c = s.lock();
        assert!(c.sched.running.is_empty());
        let free = c.capacity(now);
        assert_eq!((c.stale_jobs, free.jobs, free.cores_jobs), (1, 1, 0.5));
    }

    struct Suites;
    impl JobSink for Suites {
        fn record(&self, _job: &FinishedJob) {}
        fn last_suite_total(&self, _command: &str) -> Option<u32> {
            Some(3)
        }
    }

    #[test]
    fn a_client_without_a_suite_count_gets_the_one_of_the_last_run() {
        let mut deps = Deps::fake();
        deps.sink = Arc::new(Suites);
        let s = state_from(deps);
        let t = s.acquire(Request {
            max_workers: None,
            ..request(None)
        });
        assert_eq!(s.poll(t), Poll::Granted { workers: 3 });
    }

    #[test]
    fn cores_per_job_are_exact_from_the_first_interval() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(21)));
        let since = s.lock().meter.last[&t].0;
        std::thread::sleep(std::time::Duration::from_millis(100));
        rec.job(t, 0.5, &[21]);
        s.tick();
        let c = s.lock();
        let now = c.load.history.back().unwrap().t;
        let l = c.load.per_ticket[&t];
        assert!(
            (f64::from(l.cpu) - 0.5 / (now - since)).abs() < 1e-3,
            "{l:?}"
        );
        assert_eq!((l.ram_mb, l.cpu_secs), (3.0, 0.5));
    }

    #[test]
    fn e10_the_processor_time_of_ended_programs_counts_in_their_job() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(21)));
        std::thread::sleep(std::time::Duration::from_millis(100));
        // Only the shell lives at both readings; the job's processor time holds the programs it ran in between.
        rec.job(t, 5.0, &[21]);
        s.tick();
        let status = s.status_json();
        let job = status["running"][0]["cores"].as_f64().unwrap();
        // The fixed load is 10 % of 32 cores, all of which the job explains: nothing is left for the other line.
        assert!(job > 3.2, "{status}");
        assert_eq!(status["capacity"]["cores_other"], 0.0, "{status}");
    }

    #[test]
    fn a_kill_goes_through_the_job_and_leaves_no_leftover() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(31)));
        rec.took();
        assert!(s.kill(t));
        assert_eq!(rec.took(), vec![format!("kill {t}")]);
        // The job emptied: the next tick drops it.
        rec.job(t, 0.0, &[]);
        s.tick();
        assert_eq!(rec.took(), vec![format!("forget {t}")]);
        assert!(s.lock().ended.is_empty());
    }

    #[test]
    fn a_kill_that_leaves_processes_lists_them_as_a_leftover() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(32)));
        assert!(s.kill(t));
        for e in s.lock().ended.iter_mut() {
            e.ended_at -= LEFTOVER_GRACE_SECS;
        }
        s.tick();
        assert_eq!(listed(&s), vec![t]);
    }

    #[test]
    fn a_job_that_lines_up_again_counts_only_the_time_its_process_lives() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        s.set_paused(true);
        let unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let born = |ago: u64| (unix - ago + 11_644_473_600) * 10_000_000;
        rec.starts.lock().unwrap().extend([
            (81, born(600)),
            (82, born(50)),
            (84, born(400)),
            (85, u64::MAX),
        ]);
        let first = s.acquire(request(Some(84)));
        // Waited 500 s of its 600; says a day and lives 50 s; not known when it began; began later than now.
        let real = s.acquire_again(request(Some(81)), 500);
        let liar = s.acquire_again(request(Some(82)), u64::MAX);
        let unknown = s.acquire_again(request(Some(83)), 86_400);
        let odd = s.acquire_again(request(Some(85)), 86_400);
        s.tick();
        let order: Vec<_> = s.lock().sched.queue.iter().map(|q| q.ticket).collect();
        assert_eq!(order, [real, liar, first, unknown, odd]);
        let waited = |t| {
            let now = s.now();
            let c = s.lock();
            let q = c.sched.queue.iter().find(|q| q.ticket == t).unwrap();
            (now - q.enqueued_at).round() as i64
        };
        assert!((499..=502).contains(&waited(real)), "{}", waited(real));
        assert!((49..=53).contains(&waited(liar)), "{}", waited(liar));
        assert!(waited(unknown) <= 2 && waited(odd) <= 2);
    }

    #[test]
    fn a_pid_that_changed_hands_in_the_queue_gets_no_job() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        // (pid, start at the request, start at the grant, tracked)
        for (pid, queued, granted, tracked) in [
            (71, Some(100), Some(100), true),
            (72, Some(100), Some(200), false),
            (73, Some(100), None, false),
            (74, None, Some(200), false),
            (75, None, None, true),
        ] {
            let set = |v: Option<u64>| {
                let mut starts = rec.starts.lock().unwrap();
                match v {
                    Some(v) => starts.insert(pid, v),
                    None => starts.remove(&pid),
                };
            };
            set(queued);
            s.set_paused(true);
            let t = s.acquire(request(Some(pid)));
            set(granted);
            rec.took();
            s.set_paused(false);
            assert!(matches!(s.poll(t), Poll::Granted { .. }), "{pid}");
            let calls = rec.took();
            assert_eq!(
                calls.contains(&format!("track {t} {pid}")),
                tracked,
                "{pid}: {calls:?}"
            );
            s.release(t, Some(0));
            s.lock().ended.clear();
        }
        // A runner named at `/started` is read then, so it is tracked.
        let t = s.acquire(request(None));
        rec.starts.lock().unwrap().insert(76, 300);
        rec.took();
        assert!(s.started(t, Some(76), None, None, None));
        assert!(rec.took().contains(&format!("track {t} 76")));
    }

    #[test]
    fn the_run_phase_starts_the_core_reservation_once() {
        let s = state_with(Arc::new(Recorder::default()));
        let t = s.acquire(request(None));
        let since = || s.lock().sched.running[0].run_since;
        s.started(t, None, None, Some("lane-wait"), None);
        assert_eq!(since(), None);
        s.started(t, None, None, Some("run"), None);
        let first = since();
        assert!(first.is_some());
        std::thread::sleep(std::time::Duration::from_millis(5));
        s.started(t, None, None, Some("run"), None);
        s.started(t, None, None, None, None);
        assert_eq!(since(), first);
    }

    #[test]
    fn stale_jobs_are_counted_by_the_tick_not_by_every_admission() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(33)));
        s.release(t, Some(0));
        s.lock().ended[0].reason = EndReason::Stale;
        let usages = || rec.usages.load(std::sync::atomic::Ordering::Relaxed);
        let before = usages();
        s.set_paused(true);
        s.set_paused(false);
        assert_eq!(usages(), before);
        s.tick();
        assert_eq!(s.lock().stale_jobs, 1);
        s.lock().ended.clear();
        s.tick();
        assert_eq!(s.lock().stale_jobs, 0);
    }

    #[test]
    fn shutting_down_lifts_the_limits_of_every_job_for_good() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let a = grant(&s, request(Some(34)));
        s.release(a, Some(0));
        let b = grant(&s, request(Some(35)));
        rec.took();
        s.lift_limits();
        assert_eq!(
            rec.took(),
            vec![format!("limit {b} 0 false"), format!("limit {a} 0 false")]
        );
        s.set_user_mode(true);
        s.tick();
        s.acquire(request(Some(36)));
        let calls = rec.took();
        assert!(!calls.iter().any(|c| c.starts_with("limit")), "{calls:?}");
    }

    #[test]
    fn leftovers_are_listed_after_the_grace_and_only_a_click_ends_them() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        assert!(!s.lock().config.kill_leftovers, "off by default");
        let a = grant(&s, request(Some(41)));
        let b = grant(&s, request(Some(51)));
        rec.job(a, 0.0, &[42]);
        rec.job(b, 0.0, &[52]);
        s.release(a, Some(0));
        s.tick();
        assert!(listed(&s).is_empty(), "inside the grace");
        assert!(!s.kill_leftover(a), "not listed yet");
        release_and_age(&s, b);
        assert_eq!(listed(&s), vec![a, b]);
        assert_eq!(s.status_json()["leftovers"][0]["ticket"], a);
        assert!(!rec.took().iter().any(|c| c.starts_with("end_job")));
        assert!(s.kill_leftover(a));
        assert_eq!(
            rec.took(),
            vec![format!("end_job {a}"), format!("forget {a}")]
        );
        assert!(s.ignore_leftover(b));
        assert_eq!(rec.took(), vec![format!("limit {b} 0 false")]);
        assert!(listed(&s).is_empty() && !s.kill_leftover(b));
        // Kept while it runs (the orphan finder reads it), never handed to the same shell's next ticket.
        s.tick();
        assert!(listed(&s).is_empty());
        let next = grant(&s, request(Some(51)));
        assert!(!rec.took().iter().any(|c| c.starts_with("hand_over")));
        assert!(s.lock().ended.iter().any(|e| e.ticket == b));
        s.release(next, Some(0));
        rec.job(b, 0.0, &[]);
        s.tick();
        assert!(!s.lock().ended.iter().any(|e| e.ticket == b));
    }

    #[test]
    fn an_empty_job_is_dropped_at_once() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(61)));
        rec.job(t, 1.0, &[]);
        s.release(t, Some(0));
        s.tick();
        assert!(s.lock().ended.is_empty());
        assert!(rec.took().contains(&format!("forget {t}")));
    }

    #[test]
    fn the_opt_in_ends_leftovers_only_of_a_released_job_whose_client_left() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        s.lock().config.kill_leftovers = true;
        rec.set_client_alive(true);
        let t = s.acquire(request(Some(71)));
        release_and_age(&s, t);
        assert_eq!(listed(&s), vec![t], "the client shell still runs");
        rec.set_client_alive(false);
        // A lost heartbeat is no release: the work may go on.
        s.lock().ended[0].reason = EndReason::Stale;
        s.tick();
        assert_eq!(listed(&s), vec![t]);
        assert!(!rec.took().iter().any(|c| c.starts_with("end_job")));
        s.lock().ended[0].reason = EndReason::Released;
        s.tick();
        assert!(rec.took().contains(&format!("end_job {t}")));
        assert!(s.lock().ended.is_empty());
    }

    #[test]
    fn a_job_that_holds_a_waiting_client_is_not_a_leftover() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        s.lock().config.kill_leftovers = true;
        let t = s.acquire(request(Some(81)));
        rec.job(t, 0.0, &[82]);
        s.set_paused(true);
        // A child of that job asks for its own turn.
        s.acquire(request(Some(82)));
        release_and_age(&s, t);
        assert!(listed(&s).is_empty() && !s.kill_leftover(t));
        assert!(!rec.took().iter().any(|c| c.starts_with("end_job")));
    }

    #[test]
    fn the_same_shell_asking_again_takes_over_its_ended_job() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let a = s.acquire(request(Some(91)));
        s.release(a, Some(0));
        rec.took();
        let b = grant(&s, request(Some(91)));
        let calls = rec.took();
        assert!(calls.contains(&format!("hand_over {a} {b}")), "{calls:?}");
        assert!(!calls.iter().any(|c| c.starts_with("track")), "{calls:?}");
        assert!(s.lock().ended.is_empty());
    }

    #[test]
    fn a_job_that_holds_another_clients_process_is_not_handed_over() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let a = s.acquire(request(Some(91)));
        // A child of that job holds its own ticket.
        grant(&s, request(Some(92)));
        rec.job(a, 0.0, &[91, 92]);
        s.release(a, Some(0));
        rec.took();
        let b = grant(&s, request(Some(91)));
        let calls = rec.took();
        assert!(
            !calls.iter().any(|c| c.starts_with("hand_over")),
            "{calls:?}"
        );
        assert!(calls.contains(&format!("track {b} 91")), "{calls:?}");
        assert_eq!(s.lock().ended[0].ticket, a);
    }

    fn state_with(ctl: Arc<dyn ProcCtl>) -> Shared {
        let mut deps = Deps::fake();
        deps.proc_ctl = ctl;
        state_from(deps)
    }

    /// A broker on a 32 core PC.
    fn state_from(deps: Deps) -> Shared {
        // A scratch mirror dir: the default one is the real machine-wide slot dir, whose busy slots would block a grant.
        let config = Config {
            mirror_dir: crate::mirror::scratch_dir("state"),
            ..Config::round_limits()
        };
        let s = AppState::new(config, None, deps);
        s.lock().cores = 32;
        s
    }

    fn request(win_pid: Option<u32>) -> Request {
        Request {
            kind: Kind::Jest,
            cwd: String::new(),
            command: "jest".into(),
            requester: "test".into(),
            team: String::new(),
            priority: 0,
            first: false,
            log_glob: None,
            shell_pid: None,
            win_pid,
            requeue_ok: false,
            requeue_of: None,
            suites: None,
            max_workers: Some(1),
            label: None,
            rdb: false,
            elastic: false,
            gpu: false,
            pid_start: None,
            ram_gb: None,
            quick: false,
        }
    }

    #[test]
    fn e11_the_slot_dirs_are_written_while_the_core_stays_free() {
        let s = state_from(Deps::fake());
        // A slow disk: the mirror is busy.
        let busy = s.lock_mirror();
        let dir = busy.dir().to_path_buf();
        let worker = {
            let s = s.clone();
            std::thread::spawn(move || s.acquire(request(None)))
        };
        let deadline = Instant::now() + std::time::Duration::from_secs(5);
        // The grant is visible, and the core lock free, before any dir exists.
        while s.core.try_lock().map_or(0, |c| c.sched.running.len()) != 1 {
            assert!(Instant::now() < deadline, "the grant waits for the mirror");
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert!(!dir.join("1").exists());
        drop(busy);
        let t = worker.join().unwrap();
        assert!(dir.join("1").is_dir());
        // Every running job has its dir, also beyond the old slot count, and loses it at its end.
        let more: Vec<_> = (0..5).map(|_| s.acquire(request(None))).collect();
        assert_eq!(s.lock().sched.running.len(), 6);
        assert!((1..=6).all(|n| dir.join(n.to_string()).is_dir()));
        s.release(t, None);
        assert!(!dir.join("1").exists());
        for t in more {
            s.kill(t);
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }

    #[test]
    fn a_card_mark_of_a_job_it_does_not_know_holds_the_graphics_card() {
        let s = state_from(Deps::fake());
        let dir = s.lock_mirror().dir().join("gpu");
        let mark = |name: &str, win_pid: u32| {
            let d = dir.join(name);
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join("winpid"), format!("{win_pid}\n")).unwrap();
            std::fs::write(d.join("job"), format!("proj: render {name}\n")).unwrap();
        };
        // This process stands in for a live holder; no process has the other pid.
        mark("t1", std::process::id());
        mark("dead", u32::MAX - 2);
        s.tick();
        let card_job = |win_pid| Request {
            gpu: true,
            ..request(win_pid)
        };
        // Just started: no reading yet says nothing, and the job must not start beside the one with the mark.
        s.lock().load.card_asking = true;
        let early = s.acquire(card_job(None));
        assert!(matches!(s.poll(early), Poll::Waiting { .. }));
        s.cancel(early);
        {
            let mut c = s.lock();
            c.load.card_asking = false;
            c.load.card = Some(crate::gpu::Card {
                load: 3.0,
                used_gb: 1.0,
                total_gb: 10.0,
            });
        }
        let t = s.acquire(card_job(None));
        assert!(matches!(s.poll(t), Poll::Waiting { .. }));
        let line = crate::hold::card_line(&s.lock()).unwrap();
        assert!(line.ends_with("Held by: proj: render t1."), "{line}");
        s.cancel(t);
        // The holder itself asks: it had its turn from the file queue and gets it here now.
        let own = s.acquire(card_job(Some(std::process::id())));
        assert!(matches!(s.poll(own), Poll::Granted { .. }));
    }

    #[test]
    fn a_grant_given_back_counts_as_requeued_and_not_as_a_run() {
        let s = state_from(Deps::fake());
        let t = s.acquire(request(None));
        assert!(s.give_back(t));
        let c = s.lock();
        assert!(c.sched.running.is_empty() && !c.sched.is_requeued(t));
        assert_eq!(c.ended.last().map(|e| e.reason), Some(EndReason::Requeued));
    }

    #[test]
    fn e11_the_tick_counts_the_dirs_of_old_scripts() {
        let s = state_from(Deps::fake());
        let dir = s.lock_mirror().dir().to_path_buf();
        std::fs::create_dir(dir.join("excl")).unwrap();
        // A broker that starts while the dir is there counts it before its first tick.
        let config = s.lock().config.clone();
        let started = AppState::new(config, None, Deps::fake());
        assert_eq!(
            started.lock().foreign_busy,
            crate::mirror::FOREIGN_EXCL_WEIGHT
        );
        s.tick();
        assert_eq!(s.lock().foreign_busy, crate::mirror::FOREIGN_EXCL_WEIGHT);
        assert!(matches!(
            s.poll(s.acquire(request(None))),
            Poll::Waiting { .. }
        ));
        std::fs::remove_dir(dir.join("excl")).unwrap();
        s.tick();
        assert_eq!(s.lock().sched.running.len(), 1);
        assert!(dir.join("1").is_dir());
    }

    #[test]
    fn allow_takes_only_the_gate_that_waits_now_and_writes_it_down() {
        let dir = std::path::PathBuf::from(crate::mirror::scratch_dir("allow"));
        std::fs::create_dir_all(&dir).unwrap();
        let config = Config {
            mirror_dir: dir.join("mirror").to_string_lossy().into_owned(),
            ..Default::default()
        };
        let s = AppState::new(config, Some(dir.join("config.toml")), Deps::fake());
        s.set_user_mode(true);
        let gate = Request {
            kind: Kind::Gate,
            ..request(Some(13))
        };
        // Ahead of time: the gate is not there yet, so nothing is kept for it.
        assert!(s.allow_waiting_gate(1, "master", "yes").is_err());
        let g = s.acquire(gate);
        assert!(!matches!(s.poll(g), Poll::Granted { .. }));
        assert!(s.waiting_gates()[0].contains(&format!("slipway allow {g} --said")));
        assert!(s.allow_waiting_gate(g, "master", " \n ").is_err());
        assert!(s.allow_waiting_gate(g + 1, "master", "yes").is_err());
        assert!(!dir.join("allow.log").exists());
        assert!(s.allow_waiting_gate(g, "master", "let it\nrun").is_ok());
        assert!(matches!(s.poll(g), Poll::Granted { .. }));
        let log = std::fs::read_to_string(dir.join("allow.log")).unwrap();
        assert!(
            log.contains("by master\tthe owner said: let it run\n"),
            "{log}"
        );
        assert!(s.allow_waiting_gate(g, "master", "yes").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn e7_every_job_but_a_gate_gets_a_share_of_the_cpu() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = grant(&s, request(Some(11)));
        assert!(rec.took().contains(&format!("share {t}")));
        s.release(t, None);
        s.lock().config.gate_ask_in_user_mode = false;
        let gate = Request {
            kind: Kind::Gate,
            ..request(Some(13))
        };
        let g = s.acquire(gate);
        assert!(matches!(s.poll(g), Poll::Granted { .. }));
        let calls = rec.took();
        assert!(calls.iter().all(|c| !c.starts_with("share")), "{calls:?}");
    }

    #[test]
    fn e8_the_peak_of_a_lint_is_what_the_next_one_of_any_checkout_reserves() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let lint = |checkout: &str, pid| Request {
            kind: Kind::Lint,
            cwd: format!("D:/w/{checkout}/client"),
            command: format!("bash /{checkout}/heavy.sh npm run lint"),
            requester: checkout.into(),
            max_workers: None,
            ..request(Some(pid))
        };
        let reserved = |s: &Shared, t: Ticket| {
            let c = s.lock();
            let running = c.sched.running.iter().map(|r| (r.ticket, &r.req));
            let mut all = running.chain(c.sched.queue.iter().map(|q| (q.ticket, &q.req)));
            all.find(|r| r.0 == t).unwrap().1.ram_gb
        };
        let first = s.acquire(lint("wB1", 21));
        assert_eq!(reserved(&s, first), None);
        // Another one that already waits learns it too.
        s.set_paused(true);
        let waits = s.acquire(lint("wB2", 22));
        for mb in [11 * 1024, 1024] {
            rec.ram_mb.store(mb, std::sync::atomic::Ordering::Relaxed);
            s.tick();
        }
        assert!(s.release(first, Some(0)));
        assert_eq!(reserved(&s, waits), Some(11.0));
        let later = s.acquire(lint("wB3", 23));
        assert_eq!(reserved(&s, later), Some(11.0));
        let other = s.acquire(Request {
            cwd: "D:/w/wB3/server".into(),
            ..lint("wB3", 24)
        });
        assert_eq!(reserved(&s, other), None, "another package");
    }

    /// The next `cargo build` after one that ran on `workers` threads and peaked at `peak_gb`, as the broker knows it.
    fn cargo_build_after(workers: u32, peak_gb: f32) -> Request {
        let s = state_with(Arc::new(Recorder::default()));
        let mut req = Request {
            kind: Kind::Build,
            command: "heavy.sh cargo build".into(),
            max_workers: None,
            ..request(None)
        };
        s.acquire(req.clone());
        let mut c = s.lock();
        let mut run = c.sched.running[0].clone();
        (run.workers, run.peak_gb) = (workers, peak_gb);
        c.learn_peak(&Finished {
            run,
            ended_at: 40.0,
            exit_code: Some(0),
            reason: EndReason::Released,
        });
        c.prepare(&mut req);
        req
    }

    #[test]
    fn a_cargo_run_with_extra_threads_teaches_its_peak_as_measured() {
        assert_eq!(cargo_build_after(15, 15.0).ram_gb, Some(15.0));
    }

    #[test]
    fn two_of_three_builds_of_11_gb_start_on_26_gb_after_a_run_with_12_threads() {
        let build = cargo_build_after(12, 11.0);
        let mut sched = crate::scheduler::Scheduler::new();
        for _ in 0..3 {
            sched.enqueue(build.clone(), 1000.0, true);
        }
        let env = crate::scheduler::Env {
            now: 1000.0,
            ram_free_gb: 26.0,
            cores: 32,
            ..Default::default()
        };
        assert_eq!(sched.admit(&Config::default(), &env).len(), 2);
    }

    #[test]
    fn a_script_reserves_the_median_of_its_peaks_and_a_build_the_highest() {
        let s = state_with(Arc::new(Recorder::default()));
        let mut c = s.lock();
        for (kind, peaks, gb) in [
            (Kind::Script, vec![0.4, 5.0, 0.6, 0.5, 4.0], 0.6),
            (Kind::Script, vec![4.0, 0.5, 2.0, 1.0], 2.0),
            (Kind::Script, vec![3.0], 3.0),
            (Kind::Build, vec![0.4, 5.0, 0.6], 5.0),
            (Kind::Lint, vec![0.4, 5.0, 0.6], 5.0),
        ] {
            let mut req = Request {
                kind,
                command: match kind {
                    Kind::Script => "heavy.sh bash warm.sh",
                    Kind::Lint => "heavy.sh npx oxlint .",
                    _ => "heavy.sh cargo build",
                }
                .into(),
                ..request(None)
            };
            c.job_peaks.clear();
            c.job_peaks
                .insert(crate::naming::usual_key(&(&req).into()), peaks.clone());
            c.prepare(&mut req);
            assert_eq!(req.ram_gb, Some(gb), "{kind:?} {peaks:?}");
        }
    }

    /// Before #44 a PC of 31 GB kept 1 GB free and a script reserved its highest peak. Beside one script whose peaks are
    /// all equal, a new job that needs the same as before does not start now if it did not start then.
    #[test]
    fn a_pc_short_of_memory_starts_no_job_that_it_held_before() {
        let s = state_with(Arc::new(Recorder::default()));
        let mut c = s.lock();
        let script = |command: &str| Request {
            kind: Kind::Script,
            command: command.into(),
            ..request(None)
        };
        let mut running = script("heavy.sh bash warm.sh");
        c.job_peaks
            .insert(crate::naming::usual_key(&(&running).into()), vec![4.0; 5]);
        c.prepare(&mut running);
        let mut now_cfg = Config::default();
        now_cfg.set_limits(32, 31.0);
        let before_cfg = Config {
            ram_free_min_gb: 1.0,
            ..now_cfg.clone()
        };
        let starts = |cfg: &Config, running: &Request, job: &Request, free: f32| {
            let env = |ram_free_gb| crate::scheduler::Env {
                ram_free_gb,
                cores: 32,
                ..Default::default()
            };
            let mut sched = crate::scheduler::Scheduler::new();
            sched.enqueue(running.clone(), 0.0, true);
            assert_eq!(sched.admit(cfg, &env(31.0)).len(), 1);
            sched.enqueue(job.clone(), 0.0, true);
            !sched.admit(cfg, &env(free)).is_empty()
        };
        let before = Request {
            ram_gb: Some(4.0),
            ..running.clone()
        };
        for kind in [Kind::Script, Kind::Lint, Kind::Build, Kind::Jest] {
            let job = Request {
                kind,
                ram_gb: flat_ram(kind).then_some(2.0),
                max_workers: None,
                ..request(None)
            };
            let mut held_now_only = 0;
            for tenth in 0..=310 {
                let free = tenth as f32 / 10.0;
                let old = starts(&before_cfg, &before, &job, free);
                let new = starts(&now_cfg, &running, &job, free);
                assert!(old || !new, "{kind:?} at {free} GB");
                held_now_only += u32::from(old && !new);
            }
            assert!(
                held_now_only > 0,
                "{kind:?}: the reserve makes no difference"
            );
        }
    }

    /// Half a minute and 1 GB for a check; one or two files without a database for a test run.
    #[test]
    fn a_job_is_quick_by_its_last_runs_or_its_few_test_files() {
        let s = state_with(Arc::new(Recorder::default()));
        let mut c = s.lock();
        let check = Request {
            kind: Kind::Build,
            command: "heavy.sh node check.mjs".into(),
            suites: None,
            ..request(None)
        };
        let key = crate::naming::usual_key(&(&check).into());
        assert!(!c.is_quick(&check), "never measured");
        for (secs, gb, quick) in [(20.0, 0.4, true), (20.0, 2.5, false), (90.0, 0.4, false)] {
            c.job_stats.insert(key.clone(), (secs, 1.0));
            c.job_peaks.insert(key.clone(), vec![gb]);
            assert_eq!(c.is_quick(&check), quick, "{secs} s, {gb} GB");
        }
        for (suites, rdb, quick) in [(2, false, true), (3, false, false), (1, true, false)] {
            let run = Request {
                command: format!("jt.sh {suites} {rdb}"),
                suites: Some(suites),
                rdb,
                ..request(None)
            };
            assert_eq!(c.is_quick(&run), quick, "{suites} files, database {rdb}");
        }
    }

    #[test]
    fn a_grant_tracks_the_client_tree_before_the_client_can_see_it() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(Some(4242)));
        assert!(matches!(s.poll(t), Poll::Granted { .. }));
        assert_eq!(rec.took()[0], format!("track {t} 4242"));
        // No Windows pid (old client or non-Windows shell): nothing to track.
        s.acquire(request(None));
        assert!(rec.took().is_empty());
    }

    #[test]
    fn started_with_a_runner_pid_tracks_it() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        let t = s.acquire(request(None));
        assert!(s.started(t, Some(777), None, None, None));
        assert!(
            !s.started(t + 99, Some(888), None, None, None),
            "an unknown ticket tracks nothing"
        );
        let calls = rec.took();
        assert_eq!(calls[0], format!("track {t} 777"));
        assert!(calls.iter().all(|c| !c.contains("888")), "{calls:?}");
    }

    /// `kill_descendants` stops `native` process trees; it notes whether the ticket was already marked as requeued
    /// when the kill ran.
    struct Probe {
        native: usize,
        /// The client releases while its work is being stopped.
        releases: std::sync::atomic::AtomicBool,
        state: Mutex<Option<(Shared, Ticket)>>,
        marked_at_kill: Mutex<Option<bool>>,
    }
    impl ProcCtl for Probe {
        fn is_alive(&self, _win_pid: u32) -> bool {
            true
        }
        fn kill_descendants(&self, _t: Ticket) -> usize {
            // Taken, not cloned: the broker holds this probe, so a kept handle would never drop it or its mirror dir.
            let (s, t) = self.state.lock().unwrap().take().unwrap();
            *self.marked_at_kill.lock().unwrap() = Some(s.lock().sched.is_requeued(t));
            if self.releases.load(std::sync::atomic::Ordering::Relaxed) {
                assert!(s.release(t, Some(1)));
            }
            self.native
        }
    }

    fn probed(native: usize) -> (Arc<Probe>, Shared, Ticket) {
        let p = Arc::new(Probe {
            native,
            releases: Default::default(),
            state: Mutex::new(None),
            marked_at_kill: Mutex::new(None),
        });
        let s = state_with(p.clone());
        let t = s.acquire(request(Some(5000)));
        assert!(matches!(s.poll(t), Poll::Granted { .. }));
        *p.state.lock().unwrap() = Some((s.clone(), t));
        (p, s, t)
    }

    #[test]
    fn a_release_during_the_ram_stop_is_recorded_as_requeued() {
        let (p, s, t) = probed(1);
        p.releases.store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(s.requeue(t));
        let c = s.lock();
        assert_eq!(c.ended[0].reason, EndReason::Requeued);
        assert!(!c.sched.is_requeued(t), "the heartbeat loop ends");
    }

    #[test]
    fn requeue_marks_the_ticket_before_it_kills() {
        let (p, s, t) = probed(1);
        assert!(s.requeue(t));
        assert_eq!(
            *p.marked_at_kill.lock().unwrap(),
            Some(true),
            "a heartbeat between the kill and the mark would answer ok"
        );
        let c = s.lock();
        assert!(c.sched.is_requeued(t));
        assert!(c.sched.running.is_empty());
    }

    #[test]
    fn requeue_with_nothing_to_stop_leaves_the_ticket_running_and_unmarked() {
        let (p, s, t) = probed(0);
        assert!(!s.requeue(t));
        assert_eq!(*p.marked_at_kill.lock().unwrap(), Some(true));
        let c = s.lock();
        assert!(!c.sched.is_requeued(t), "the mark is cleared again");
        assert_eq!(c.sched.running.len(), 1);
        drop(c);
        assert!(!s.requeue(t + 99), "an unknown ticket is not requeued");
        assert!(!s.lock().sched.is_requeued(t + 99));
    }

    #[test]
    fn the_tick_wakes_the_long_polls_only_when_something_changed() {
        let s = state_with(Arc::new(NoProcCtl));
        s.set_paused(true);
        s.acquire(request(None));
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let woken = |s: &Shared| {
            rt.block_on(async {
                let n = s.notify.notified();
                tokio::pin!(n);
                n.as_mut().enable();
                s.tick();
                tokio::time::timeout(std::time::Duration::from_millis(50), n)
                    .await
                    .is_ok()
            })
        };
        assert!(!woken(&s), "paused, nothing changed");
        s.lock().sched.paused = false;
        assert!(woken(&s), "the tick granted the waiting job");
        assert!(!woken(&s), "nothing changed again");
    }

    #[test]
    fn an_ended_job_goes_on_the_ribbon_and_into_the_usual_time() {
        let s = AppState::new(Config::round_limits(), None, Deps::fake());
        let request: Request = serde_json::from_value(serde_json::json!({
            "kind": "jest", "cwd": "", "command": "jt.sh meta/", "requester": "wB1", "priority": 0
        }))
        .unwrap();
        for (granted_at, exit_code) in [(0.0, 0), (10.0, 1)] {
            s.finish(Finished {
                run: crate::scheduler::Running {
                    ticket: 1,
                    req: request.clone(),
                    workers: 1,
                    granted_at,
                    last_heartbeat: granted_at,
                    below_normal: false,
                    stalled: false,
                    idle: false,
                    cpu_mask: 0,
                    used_cores: None,
                    ram_gb: 0.0,
                    phase: None,
                    lane: None,
                    run_since: None,
                    files_left: None,
                    busy: 0,
                    peak_gb: 0.0,
                },
                exit_code: Some(exit_code),
                reason: EndReason::Released,
                ended_at: 40.0,
            });
        }
        let c = s.lock();
        let ended: Vec<_> = c.ribbon.iter().map(|d| d.outcome).collect();
        assert_eq!(ended, [Outcome::Passed, Outcome::Failed]);
        assert_eq!(c.expected_secs(&request), Some(35.0));
        drop(c);
        for (reason, outcome) in [
            (EndReason::Released, Outcome::Ended),
            (EndReason::Requeued, Outcome::Requeued),
            (EndReason::Killed, Outcome::Killed),
            (EndReason::Stale, Outcome::Lost),
        ] {
            assert_eq!(Outcome::of(reason, None), outcome);
        }
        // Entries older than the ribbon reaches are dropped.
        s.lock().push_done(Done {
            start: 0.0,
            end: 41.0 + RIBBON_SECS,
            outcome: Outcome::Passed,
            job: None,
        });
        assert_eq!(s.lock().ribbon.len(), 1);
    }

    /// A broker whose process list is `procs`; the counter says how often the list was read.
    fn state_with_procs(
        ctl: Arc<dyn ProcCtl>,
        procs: Vec<crate::others::Proc>,
    ) -> (Shared, Arc<std::sync::atomic::AtomicUsize>) {
        let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = reads.clone();
        let mut deps = Deps::fake();
        deps.proc_ctl = ctl;
        deps.procs = crate::others::ProcSampler::new(move || {
            seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            procs.clone()
        });
        (state_from(deps), reads)
    }

    fn proc(pid: u32, parent: Option<u32>, name: &str, cmd: &str, mb: f32) -> crate::others::Proc {
        crate::others::Proc {
            pid,
            parent,
            name: name.into(),
            cmd: cmd.into(),
            cores: 1.0,
            ram_mb: mb,
            ..Default::default()
        }
    }

    fn lane_with_mysqld(pid: u32) -> lanes::Lane {
        lanes::Lane {
            name: "A",
            mysql_port: 3308,
            redis_port: 6380,
            status: lanes::Status::Idle,
            holder: None,
            mysqld: Some(lanes::Server {
                pid,
                cores: None,
                ram_mb: 1.0,
                up_secs: 1,
            }),
            redis: Some(78),
            cpu_history: Vec::new(),
            used_unix: None,
            stops_in_secs: None,
            starting_secs: None,
            started_for: None,
            usual_start_secs: None,
            failure: None,
            log: None,
            can_start: false,
            stop_refused: None,
        }
    }

    #[test]
    fn e6_status_lists_the_other_programs_by_group_and_leaks_no_command_line() {
        let secret = "sk-ant-SECRET123";
        let procs = vec![
            proc(
                1,
                None,
                "claude.exe",
                &format!("claude --key {secret}"),
                2048.0,
            ),
            proc(
                2,
                Some(1),
                "node.exe",
                &format!("node x.js --token {secret}"),
                1024.0,
            ),
            proc(
                3,
                None,
                "notepad.exe",
                r"notepad C:\secret-dir\a.txt",
                512.0,
            ),
        ];
        let (s, _) = state_with_procs(Arc::new(NoProcCtl), procs);
        assert_eq!(s.status_json()["others"], json!([]), "nothing read yet");
        s.lock().cores = 32;
        s.tick();
        let status = s.status_json();
        let others = status["others"].as_array().unwrap();
        assert_eq!(
            others[..2],
            [
                json!({"part": "agent", "name": "Claude", "cores": 2.0, "ram_gb": 3.0}),
                json!({"part": "program", "name": "notepad", "cores": 1.0, "ram_gb": 0.5}),
            ]
        );
        // 10 % of 32 cores are busy: the last line is what no program accounts for, and the lines add up.
        assert_eq!(others[2]["part"], "windows");
        let sum: f64 = others.iter().map(|g| g["cores"].as_f64().unwrap()).sum();
        let shown = status["capacity"]["cores_other"].as_f64().unwrap();
        assert!((sum - shown).abs() < 1e-4 && (shown - 3.2).abs() < 1e-4);
        let text = status.to_string();
        assert!(
            !text.contains(secret) && !text.contains("secret-dir"),
            "{text}"
        );
    }

    #[test]
    fn e5_the_others_leave_out_job_members_the_client_shell_the_lane_servers_and_testdeck() {
        let rec = Arc::new(Recorder::default());
        let procs = vec![
            proc(42, Some(41), "node.exe", "", 1024.0),
            proc(43, Some(42), "node.exe", "", 1024.0),
            proc(41, None, "bash.exe", "", 1024.0),
            proc(77, None, "mysqld.exe", "", 1024.0),
            proc(78, None, "redis-server.exe", "", 1024.0),
            proc(std::process::id(), None, "testdeck.exe", "", 1024.0),
            proc(9, None, "notepad.exe", "", 1024.0),
        ];
        let (s, _) = state_with_procs(rec.clone(), procs);
        let t = grant(&s, request(Some(41)));
        rec.job(t, 0.0, &[42]);
        s.lanes.set_snapshot(lanes::Snapshot {
            lanes: vec![lane_with_mysqld(77)],
            ..Default::default()
        });
        s.tick();
        let status = s.status_json();
        assert_eq!(
            status["others"][0],
            json!({"part": "program", "name": "notepad", "cores": 1.0, "ram_gb": 1.0})
        );
        assert_eq!(status["others"][1]["part"], "windows");
        assert_eq!(status["databases"]["cores"], 2.0);
        // The job reserves its workers, and its databases' 2 cores on top.
        let workers = status["running"][0]["workers"].as_f64().unwrap();
        assert_eq!(status["capacity"]["cores_jobs"], workers + 2.0);
    }

    #[test]
    fn the_others_leave_out_the_processes_of_an_ended_job_that_still_run() {
        let rec = Arc::new(Recorder::default());
        let procs = vec![
            proc(42, Some(41), "node.exe", "", 1024.0),
            proc(43, Some(42), "node.exe", "", 1024.0),
            proc(9, None, "notepad.exe", "", 1024.0),
        ];
        let (s, _) = state_with_procs(rec.clone(), procs);
        let t = grant(&s, request(Some(41)));
        rec.job(t, 0.0, &[42]);
        assert!(s.release(t, Some(0)));
        assert_eq!(s.lock().ended.len(), 1, "the job object is still held");
        s.tick();
        let status = s.status_json();
        assert_eq!(
            status["others"][0],
            json!({"part": "program", "name": "notepad", "cores": 1.0, "ram_gb": 1.0})
        );
        assert_eq!(status["others"][1]["part"], "windows");
    }

    #[test]
    fn e6_the_work_of_a_job_that_just_ended_is_not_booked_as_other_programs() {
        let rec = Arc::new(Recorder::default());
        let (s, _) = state_with_procs(rec.clone(), Vec::new());
        let t = grant(&s, request(Some(41)));
        s.tick();
        std::thread::sleep(Duration::from_millis(20));
        // Busy on far more cores than the 10 % the fake machine reports.
        rec.job(t, 1000.0, &[41]);
        s.tick();
        let other = || s.status_json()["capacity"]["cores_other"].as_f64().unwrap();
        assert_eq!(other(), 0.0);
        // The CPU average still holds its work for 10 s; the next job must not pay for it.
        assert!(s.release(t, Some(0)));
        assert!(s.status_json()["running"].as_array().unwrap().is_empty());
        assert_eq!(other(), 0.0);
    }

    #[test]
    fn the_work_of_a_job_counts_from_its_grant_until_its_job_object_is_let_go() {
        let rec = Arc::new(Recorder::default());
        let s = state_with(rec.clone());
        // CPU seconds the meter has seen since `since`, from the average of one tick.
        let ticked = |s: &AppState| {
            let since = {
                let mut c = s.lock();
                c.job_cores.clear();
                c.meter.since
            };
            std::thread::sleep(Duration::from_millis(5));
            s.tick();
            let c = s.lock();
            (c.load.jobs_avg as f64 * (c.meter.since - since)).round()
        };
        ticked(&s);
        // It starts and ends between two ticks.
        let t = grant(&s, request(Some(41)));
        rec.job(t, 40.0, &[42]);
        assert!(s.release(t, Some(0)));
        assert_eq!(ticked(&s), 40.0);
        // What still runs in the ended job counts on, until the object is empty.
        rec.job(t, 70.0, &[42]);
        assert_eq!(ticked(&s), 30.0);
        rec.job(t, 75.0, &[]);
        assert_eq!(ticked(&s), 5.0);
        assert!(s.lock().ended.is_empty() && s.lock().meter.last.is_empty());
        assert_eq!(ticked(&s), 0.0);
    }

    #[test]
    fn e9_ticks_within_five_seconds_read_the_process_list_once() {
        let (s, reads) =
            state_with_procs(Arc::new(NoProcCtl), vec![proc(9, None, "a.exe", "", 1.0)]);
        for _ in 0..5 {
            s.tick();
        }
        assert_eq!(reads.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
}
