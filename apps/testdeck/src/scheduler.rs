//! Pure queue and admission logic. No IO and no clock: callers pass the time (`Secs` on their own monotonic
//! clock) and the machine load in, so every admission rule stays deterministic. A job starts when its cores fit in
//! the free cores and its RAM fits above the reserve; `Scheduler::capacity` answers every "what is free" question.
//! A jest run that can change its worker count is the exception: it never has fewer workers than its floor, so RAM
//! and the workers of all jobs decide when it starts, and Windows shares the cores between the jobs (`winproc.rs`).
use crate::config::Config;
use crate::gpu::Card;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

pub type Ticket = u64;
pub type Secs = f64;

/// A queued ticket that is not re-polled for this long is dropped (the client is gone).
pub const QUEUE_POLL_TIMEOUT: Secs = 30.0;
/// A head that waited this long is granted the fewest workers although other programs keep the CPU busy; with
/// nothing running, whatever the load.
pub const STARVATION_SECS: Secs = 120.0;
/// The longest a job waits for other programs to leave the graphics card; then it starts anyway.
pub const CARD_WAIT_SECS: Secs = 600.0;
/// A job reserves its granted workers' cores until it has run this long (counted again from the "run" phase, and
/// without limit while it waits for a lane), then what it is measured to use.
pub const CORE_RESERVE_SECS: Secs = 20.0;
/// A job's expected RAM that it does not use yet stays reserved this long; a measured peak of a lint, type check or
/// build as long as the job runs.
pub const RAM_PROMISE_SECS: Secs = 60.0;
/// Safety cap on jobs running at once, whatever is free.
pub const MAX_RUNNING: u32 = 12;
/// RAM one more worker of a run that can grow is counted with. Measured 2026-12-22 with 8 workers: 0.38 GB per worker
/// for 58 test files without a database (3.06 GB at the peak) and 0.46 GB for 42 real-database files (3.7 GB).
const GROW_WORKER_GB: f32 = 0.5;
/// RAM the running jobs leave free when they grow; below half of it the largest run gives a worker back.
const GROW_FREE_GB: f32 = 2.0;
/// Growth waits this long after the last one, so the new workers' RAM shows before more are added.
const GROW_SPACING_SECS: Secs = 4.0;
/// After a run gave workers back, the next round waits until the free cores show it.
const SHRINK_SPACING_SECS: Secs = 10.0;
/// Cores a running job reserves at least, also while it does next to nothing.
const MIN_JOB_CORES: f32 = 0.5;
/// The fewest workers a jest run that can change its count has (`FLOOR_WORKERS`; a real-database run, which shares one
/// lane, `RDB_FLOOR_WORKERS`), and the RAM each of those is counted with. Measured 2026-12-22 on a 32 thread PC: the
/// same 111 test files took 62 to 65 s started with 9, 15 or 25 workers and 100 to 222 s started with 1. RAM, measured
/// the same day after the test workers got lighter, with 8 workers: 58 files without a database peaked at 3.06 GB (4.7
/// before) and 42 real-database files at 3.7 GB (5.7 before), so 0.38 and 0.46 GB per worker.
const FLOOR_WORKERS: u32 = 12;
const RDB_FLOOR_WORKERS: u32 = 8;
const FLOOR_WORKER_GB: f32 = 0.4;
/// Such a run starts while the workers of all running jobs, its own floor included, are at most this many per usable
/// core: with 15 workers a run used 4 cores on average.
const WORKERS_PER_CORE: f32 = 1.5;
/// With no number of its own (`max_workers`), a real-database run, which shares one database lane between its workers,
/// and a build or another job that has no use for many cores get at most this many. A jest run has no cap but the
/// setting, its files, the free cores and the free RAM; a cargo job gets more when the RAM carries it (`cargo_threads`).
const OTHER_WORKER_CAP: u32 = 8;
/// The least RAM a cargo job is counted with when it is to get more than `OTHER_WORKER_CAP` threads; its expected peak
/// counts when that is more. The peaks measured here do not follow the thread count (history.db, 2027-01-02: the same kind of `cargo
/// test` run peaked at 8.4 to 8.9 GB with 3 to 8 threads), and the heaviest cargo run peaked at 20.9 GB
/// with 8 threads (id 91019).
const CARGO_WIDEN_GB: f32 = 16.0;
/// RAM each thread above `OTHER_WORKER_CAP` is counted with. A careful guess, not a measured cost of a thread: no run
/// with more threads was measured. It only sizes the grant: nothing is reserved with it.
const CARGO_THREAD_GB: f32 = 3.0;
/// A first job that does not fit lets a smaller one behind it start, but only this long, counted from when it was first
/// in line and did not fit (not from when it lined up: in a long queue every job has waited longer, and nothing would
/// pass). Replayed 2026-12-22: the median wait was 115 s with 120 s, 89 s with 300 s and 68 s with 600 s, but the longest grew with 600.
pub const BACKFILL_SECS: Secs = 300.0;

/// After that only quick jobs still pass (`Request::quick`), this many at a time, so the big one is not held for long.
const QUICK_AT_ONCE: usize = 3;
/// Each time a job waited this long its priority rises by `RISE_LEVELS`, so none waits for ever and work that is marked
/// as important keeps a lead.
pub const RISE_SECS: Secs = 900.0;
const RISE_LEVELS: i32 = 5;
/// A priority counts at most this much, up or down: a higher one would hold the others back for hours.
const TOP_PRIORITY: i32 = 20;
/// An idle job with more RAM than this still holds what the next one waits for.
const HOLDS_GB: f32 = 0.5;
/// Cores a young script reserves at most. Measured 2026-12-22: a script used 0.4 cores on average and 1.1 at its peak.
const SCRIPT_CORES: f32 = 2.0;
/// A running ticket whose Windows pid is dead is released once its heartbeats are this late (clients beat every
/// 5 s, so two beats may be lost or slow).
pub const DEAD_PID_GRACE_SECS: Secs = 12.0;
/// "Later" on the gate ask holds the gate this long.
pub const GATE_SNOOZE_SECS: Secs = 1800.0;
/// How long a cancelled ticket still answers "cancelled" to a re-poll.
const CANCEL_MEMORY_SECS: Secs = 120.0;

/// Whether `now_min` (local minutes after midnight) lies in the window `start`..`end` ("HH:MM"), which may cross
/// midnight. An unparsable or empty (start == end) window counts as open, so a typo never parks gates forever.
pub fn in_window(now_min: u32, start: &str, end: &str) -> bool {
    let parse = |s: &str| {
        let (h, m) = s.trim().split_once(':')?;
        let (h, m) = (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?);
        (h < 24 && m < 60).then_some(h * 60 + m)
    };
    match (parse(start), parse(end)) {
        (Some(s), Some(e)) if s < e => (s..e).contains(&now_min),
        (Some(s), Some(e)) if s > e => now_min >= s || now_min < e,
        _ => true,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Jest,
    Build,
    Tsc,
    Lint,
    /// A command through `heavy.sh` that is no build, type check or lint (`naming::is_build`).
    Script,
    Gate,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Request {
    pub kind: Kind,
    pub cwd: String,
    pub command: String,
    pub requester: String,
    /// The agent thread that asks, whatever checkout its jobs run in (`naming::team`): the queue keeps the jobs together of
    /// teams. Empty counts as the requester.
    #[serde(default)]
    pub team: String,
    pub priority: i32,
    /// One of the quick checks a landing runs before everything else (`check-receipt.sh`).
    #[serde(default)]
    pub first: bool,
    pub log_glob: Option<String>,
    /// MSYS pid of the holding shell; written to the mirrored slot dir for the `kill -0` check of old scripts.
    pub shell_pid: Option<u32>,
    /// Windows pid used for liveness, priority and kill.
    pub win_pid: Option<u32>,
    /// The client can rerun its command, so the RAM guard may stop it and ask it to requeue (docs/PHASE2.md).
    #[serde(default)]
    pub requeue_ok: bool,
    /// This request replaces a ticket that was stopped for low RAM; it goes to the queue head.
    #[serde(default)]
    pub requeue_of: Option<Ticket>,
    /// Test files the run names; it gets no more workers than that.
    #[serde(default)]
    pub suites: Option<u32>,
    /// The client's own worker cap.
    #[serde(default)]
    pub max_workers: Option<u32>,
    /// Short name of the work; history averages durations by it.
    #[serde(default)]
    pub label: Option<String>,
    /// The run uses a real-database lane.
    #[serde(default)]
    pub rdb: bool,
    /// The run asks for its worker count again and again (`/workers`), so the count may change while it runs.
    #[serde(default)]
    pub elastic: bool,
    /// The job uses the graphics card: at most `Config::gpu_jobs` such jobs run at once (`card_wait`).
    #[serde(default)]
    pub gpu: bool,
    /// When the process under `win_pid` started, read by the broker when the pid was named; None = unreadable.
    #[serde(skip)]
    pub pid_start: Option<u64>,
    /// The most RAM the same lint, type check or build used the last times, set by the broker; None = never measured.
    #[serde(skip)]
    pub ram_gb: Option<f32>,
    /// Usually done within half a minute with little RAM, set by the broker: it may pass a big job that waits.
    #[serde(skip)]
    pub quick: bool,
}

impl Request {
    pub fn team(&self) -> &str {
        match self.team.is_empty() {
            true => &self.requester,
            false => &self.team,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Queued {
    pub ticket: Ticket,
    pub req: Request,
    pub seq: u64,
    pub enqueued_at: Secs,
    pub last_poll: Secs,
    /// Why it has not started, in plain words (set by `admit`).
    pub why: String,
    /// Moved by hand, or stopped for low RAM and back at the head: it keeps its place, whoever comes next.
    pub placed: bool,
    /// The number of the set it belongs to, once a job of that set started (`Scheduler::start_set`).
    pub set: Option<u64>,
    /// Since when it is first in line and does not fit: from here `BACKFILL_SECS` count.
    pub blocked_since: Option<Secs>,
    /// Since when other programs' use of the graphics card holds it: from here `CARD_WAIT_SECS` count.
    pub card_full_since: Option<Secs>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Running {
    pub ticket: Ticket,
    pub req: Request,
    pub workers: u32,
    pub granted_at: Secs,
    pub last_heartbeat: Secs,
    /// The job was limited to BELOW_NORMAL priority (user mode).
    pub below_normal: bool,
    /// Almost no CPU use and no log output for `stall_minutes` (set by the guard each tick).
    pub stalled: bool,
    /// It did next to nothing for `guard::IDLE_SECS`: it runs on, but what it reserved and does not use goes to others.
    pub idle: bool,
    /// CPU cores the job object is limited to (bit n = core n); 0 = no limit.
    pub cpu_mask: u64,
    /// Smoothed cores in use, from the job object (set by the tick); None until measured.
    pub used_cores: Option<f32>,
    /// RAM of the job's processes at the last tick.
    pub ram_gb: f32,
    /// What the client last reported at `/started`: "lane-wait", "lane-start", "run".
    pub phase: Option<String>,
    /// The database lane it reported.
    pub lane: Option<String>,
    /// When the phase last changed to "run": the cores are reserved afresh from then.
    pub run_since: Option<Secs>,
    /// Test files an elastic run still has (running and waiting), from its last `/workers` call; None until it
    /// called, and its count does not change before that.
    pub files_left: Option<u32>,
    /// Workers it has now, from the same call: more than `workers` while a test file still has to end before the run
    /// is as small as it was told.
    pub busy: u32,
    /// The most `ram_gb` has been, for the history.
    pub peak_gb: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EndReason {
    Released,
    Stale,
    Killed,
    /// Stopped by the RAM guard; the client reruns it with `requeue_of`.
    Requeued,
}

#[derive(Clone, Debug)]
pub struct Finished {
    pub run: Running,
    pub ended_at: Secs,
    pub exit_code: Option<i32>,
    pub reason: EndReason,
}

/// What admission needs to know about the machine right now.
#[derive(Clone, Copy, Debug, Default)]
pub struct Env {
    pub now: Secs,
    pub cpu_avg: f32,
    pub ram_free_gb: f32,
    pub user_mode: bool,
    /// Slot dirs held by scripts that do not know the broker.
    pub foreign_busy: u32,
    /// Ended jobs that lost their heartbeat and still have processes: they count as running jobs.
    pub stale_jobs: u32,
    /// Night window on and now outside it: queued gates are skipped.
    pub gates_held: bool,
    /// User mode with `gate_ask_in_user_mode`: a gate that could start waits for Allow.
    pub gate_ask: bool,
    /// Logical CPU cores of this PC.
    pub cores: u32,
    /// Cores the jobs and the test databases used over the same 10 s as `cpu_avg`, with the jobs that ended in them.
    pub jobs_avg: f32,
    /// Cores the test databases use now.
    pub db_cores: f32,
    /// Cores of the other programs that have a name (`others.rs`).
    pub named_cores: f32,
    /// The graphics card; None where none can be read, and then no job waits for one (but see `card_asking`).
    pub card: Option<Card>,
    /// The first question to `nvidia-smi` has not ended: whether there is a card is not known, so card jobs wait.
    pub card_asking: bool,
    /// Card jobs that hold it and are none of ours: from before this start, or from the file queue.
    pub cards_outside: u32,
}

/// What is free right now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Capacity {
    /// Cores kept for the owner.
    pub cores_owner: u32,
    /// All cores but those.
    pub cores_usable: u32,
    /// Cores the Slipway jobs and their databases reserve.
    pub cores_jobs: f32,
    /// Cores everything else keeps busy, Windows included.
    pub cores_other: f32,
    /// The part of `cores_other` no program accounts for: Windows itself and programs that end within seconds.
    pub cores_windows: f32,
    pub cores_free: f32,
    /// RAM reserved for young jobs that they do not use yet.
    pub ram_promised_gb: f32,
    /// Free RAM above the reserve and the promises; negative when short.
    pub ram_free_gb: f32,
    /// Jobs that count towards `MAX_RUNNING`.
    pub jobs: u32,
    /// Whole cores free for a new job; 0 below the 2 a run with its own worker count needs, or when the queue is closed
    /// to it whatever its size. (A run of a single test file needs only 1, and a run with a floor none.)
    pub free_cores: u32,
}

/// Cores kept free for the owner (more in user mode), never so many that fewer than 2 are left.
pub fn owner_cores(cfg: &Config, user_mode: bool, cores: u32) -> u32 {
    let keep = if user_mode {
        cfg.cores_reserved.max(cfg.cores_reserved_user)
    } else {
        cfg.cores_reserved
    };
    keep.min(cores.saturating_sub(2))
}

/// Lint, type checks, builds and scripts need RAM by the job: what it used the last times (`Request::ram_gb`), else the
/// setting `ram_flat_gb` (a script: `ram_script_gb`). The other kinds need it per worker.
pub(crate) fn flat_ram(kind: Kind) -> bool {
    matches!(kind, Kind::Tsc | Kind::Build | Kind::Lint | Kind::Script)
}

fn flat_need(cfg: &Config, req: &Request) -> f32 {
    req.ram_gb.unwrap_or(match req.kind {
        Kind::Script => cfg.ram_script_gb,
        _ => cfg.ram_flat_gb,
    })
}

/// A cargo build or test run that names no number of its own: it may have more than `OTHER_WORKER_CAP` threads.
fn widens(req: &Request) -> bool {
    req.max_workers.is_none()
        && req.kind == Kind::Build
        && crate::naming::cargo_takes_grant(&req.command)
}

/// The threads a cargo job has above `OTHER_WORKER_CAP`. They are lent: their cores count against no other job and no
/// RAM is reserved for them, so a job that comes later is admitted as beside `OTHER_WORKER_CAP` threads, but for the
/// RAM they really use by then. Windows shares the cores (`winproc.rs`).
fn lent_threads(r: &Running) -> u32 {
    match widens(&r.req) {
        true => r.workers.saturating_sub(OTHER_WORKER_CAP),
        false => 0,
    }
}

/// The most cores of a running job that count against the others.
fn counted_cores(r: &Running) -> f32 {
    match lent_threads(r) {
        0 => f32::MAX,
        _ => OTHER_WORKER_CAP as f32,
    }
}

/// The most workers a request can use.
fn worker_cap(cfg: &Config, req: &Request) -> u32 {
    if req.kind == Kind::Tsc {
        return 1;
    }
    let suites = req.suites.filter(|_| req.kind == Kind::Jest);
    let open = req.kind == Kind::Jest && !crate::history::is_rdb(req.rdb, &req.command);
    let own = req.max_workers.unwrap_or(if open || widens(req) {
        u32::MAX
    } else {
        OTHER_WORKER_CAP
    });
    cfg.max_workers_per_job
        .min(own)
        .min(suites.unwrap_or(u32::MAX))
        .max(1)
}

/// The workers a run never goes below; None for a run that cannot change its count or has a single file, which the free
/// cores admit. The setting and the test files lower it (`worker_cap`).
fn floor_workers(cfg: &Config, req: &Request) -> Option<u32> {
    if !req.elastic || req.kind != Kind::Jest {
        return None;
    }
    let floor = if crate::history::is_rdb(req.rdb, &req.command) {
        RDB_FLOOR_WORKERS
    } else {
        FLOOR_WORKERS
    };
    Some(worker_cap(cfg, req).min(floor)).filter(|&f| f > 1)
}

/// A running job whose worker count Slipway may change now: it asks `/workers` and waits for no database lane.
fn follows(r: &Running) -> bool {
    r.files_left.is_some() && r.phase.as_deref() != Some("lane-wait")
}

/// The fewest workers a run that follows keeps: its floor, or its last test files when those are fewer.
fn least_workers(cfg: &Config, r: &Running) -> u32 {
    floor_workers(cfg, &r.req)
        .unwrap_or(1)
        .min(r.files_left.unwrap_or(0))
        .max(1)
}

/// How `why` ends when the job would fit without what is reserved; `hold.rs` knows it by this.
pub const RESERVED_END: &str = "reserved for running jobs that do not use it yet.";

fn reserved_memory(cfg: &Config, need: f32, free: &Capacity) -> Option<String> {
    let unreserved = free.ram_free_gb + free.ram_promised_gb;
    (free.ram_promised_gb > 0.0 && unreserved >= need).then(|| {
        let kept = match cfg.ram_free_min_gb > 0.0 {
            true => format!(" ({:.1} GB of it always stays free)", cfg.ram_free_min_gb),
            false => String::new(),
        };
        // Running jobs may have more reserved than is free: then no number of GB "of it" is true.
        let reserved = match free.ram_promised_gb > unreserved {
            false => format!("{:.1} GB of it", free.ram_promised_gb),
            true if kept.is_empty() => "all of it".into(),
            true => "all the rest".into(),
        };
        format!(
            "Waits for memory: needs {need:.1} GB. {:.1} GB is free{kept}, but {reserved} is {RESERVED_END}",
            unreserved + cfg.ram_free_min_gb
        )
    })
}

fn waits_for_memory(cfg: &Config, need: f32, capacity: &Capacity) -> String {
    if let Some(why) = reserved_memory(cfg, need, capacity) {
        return why;
    }
    let free = capacity.ram_free_gb;
    let above = if cfg.ram_free_min_gb > 0.0 {
        format!(" above the {:.1} GB reserve", cfg.ram_free_min_gb)
    } else {
        String::new()
    };
    format!(
        "Waits for memory: needs {need:.1} GB, {:.1} GB is free{above}.",
        free.max(0.0)
    )
}

fn reserved_cores(r: &Running, now: Secs) -> f32 {
    if r.idle {
        return r.used_cores.unwrap_or(0.0);
    }
    let used = r.used_cores.unwrap_or(0.0).max(MIN_JOB_CORES);
    let young = now - r.run_since.unwrap_or(r.granted_at) < CORE_RESERVE_SECS;
    if young || r.phase.as_deref() == Some("lane-wait") {
        let most = match r.req.kind {
            Kind::Script => SCRIPT_CORES,
            _ => f32::MAX,
        };
        used.max(most.min(r.workers as f32))
    } else {
        used
    }
}

fn promised_ram(cfg: &Config, r: &Running, now: Secs) -> f32 {
    if r.idle {
        return 0.0;
    }
    let measured = r.req.ram_gb.filter(|_| flat_ram(r.req.kind));
    // A measured peak may come late in a job, so it stays reserved as long as the job runs.
    if measured.is_none() && now - r.granted_at >= RAM_PROMISE_SECS {
        return 0.0;
    }
    let need = if flat_ram(r.req.kind) {
        flat_need(cfg, &r.req)
    } else if r.req.elastic {
        r.workers as f32 * cfg.ram_per_worker_gb.max(FLOOR_WORKER_GB)
    } else {
        r.workers as f32 * cfg.ram_per_worker_gb
    };
    (need - r.ram_gb).max(0.0)
}

#[derive(Clone, Debug, PartialEq)]
pub enum Poll {
    Granted { workers: u32 },
    Waiting { position: usize, why: String },
    Cancelled { reason: String },
    Unknown,
}

#[derive(Debug, Default)]
pub struct Scheduler {
    /// In grant order; index 0 is the head.
    pub queue: Vec<Queued>,
    pub running: Vec<Running>,
    pub paused: bool,
    next_ticket: Ticket,
    next_seq: u64,
    /// The big job at the head that everything but quick jobs waits for (set by `admit`).
    held: Option<Ticket>,
    /// The sets that started so far.
    sets: u64,
    last_grow: Option<Secs>,
    last_shrink: Option<Secs>,
    cancelled: HashMap<Ticket, (String, Secs)>,
    /// Tickets stopped for low RAM; their heartbeat answers "requeue" for a while.
    requeued: HashMap<Ticket, Secs>,
    /// Gates pushed back with "Later", until the given time.
    pub gate_snooze: HashMap<Ticket, Secs>,
    /// Gates the user allowed through the gate ask.
    pub gate_allowed: HashSet<Ticket>,
    /// The first gate that waits for Allow / Later (set by `admit`).
    pub gate_asking: Option<Ticket>,
    /// Every gate that waits for Allow, and since when (set by `admit`).
    pub gate_waits: HashMap<Ticket, Secs>,
}

impl Scheduler {
    pub fn new() -> Self {
        Self {
            next_ticket: 1,
            ..Self::default()
        }
    }

    fn rank(gate_first: bool, q: &Queued) -> (bool, i32, Reverse<(i64, u64)>) {
        (
            gate_first && q.req.kind == Kind::Gate,
            q.req.priority,
            Reverse(((q.enqueued_at * 1000.0) as i64, q.seq)),
        )
    }

    /// Inserts before the first entry that ranks lower, so manual reorders of the others stay as they are.
    fn insert(&mut self, q: Queued, gate_first: bool) {
        let r = Self::rank(gate_first, &q);
        let i = self
            .queue
            .iter()
            .position(|e| r > Self::rank(gate_first, e))
            .unwrap_or(self.queue.len());
        self.queue.insert(i, q);
    }

    pub fn enqueue(&mut self, req: Request, now: Secs, gate_first: bool) -> Ticket {
        let ticket = self.next_ticket.max(1);
        self.next_ticket = ticket + 1;
        let seq = self.next_seq;
        self.next_seq += 1;
        let q = Queued {
            ticket,
            req,
            seq,
            enqueued_at: now,
            last_poll: now,
            why: String::new(),
            placed: false,
            set: None,
            blocked_since: None,
            card_full_since: None,
        };
        if q.req.requeue_of.is_some() {
            self.queue.insert(0, Queued { placed: true, ..q });
        } else if gate_first && q.req.kind == Kind::Gate {
            self.insert(q, gate_first);
        } else {
            // `arrange` puts it in its place; put in before a placed job it would push that one back.
            self.queue.push(q);
        }
        ticket
    }

    /// The job waited this long before Slipway was started anew: with it, it comes back to its old place.
    pub fn waited_before(&mut self, t: Ticket, secs: Secs) {
        if let Some(q) = self.queue.iter_mut().find(|q| q.ticket == t) {
            q.enqueued_at -= secs;
        }
    }

    fn index(&self, t: Ticket) -> Option<usize> {
        self.queue.iter().position(|q| q.ticket == t)
    }

    /// 1-based queue position.
    pub fn position(&self, t: Ticket) -> Option<usize> {
        self.index(t).map(|i| i + 1)
    }

    /// Answers a client poll; a poll keeps a queued ticket alive.
    pub fn poll(&mut self, t: Ticket, now: Secs) -> Poll {
        if let Some(r) = self.running.iter().find(|r| r.ticket == t) {
            return Poll::Granted { workers: r.workers };
        }
        if let Some(i) = self.index(t) {
            self.queue[i].last_poll = now;
            return Poll::Waiting {
                position: i + 1,
                why: self.queue[i].why.clone(),
            };
        }
        match self.cancelled.get(&t) {
            Some((reason, _)) => Poll::Cancelled {
                reason: reason.clone(),
            },
            None => Poll::Unknown,
        }
    }

    /// What is free right now. Cores: all but the owner's, minus what the jobs and their databases reserve, minus what
    /// other programs keep busy (the machine's average minus the jobs' average over the same seconds). Programs with a
    /// name count in full. Windows and short-lived processes count only above the cores that are set aside anyway: the
    /// ones kept for the owner, where no job runs, and the ones a young job has reserved and does not use yet, at most
    /// as many as it uses, since a job that uses nothing causes no such work either. So the cores that are busy now plus
    /// the workers of the next job never pass the cores of the PC, lent threads aside (`lent_threads`).
    /// RAM: free, minus the reserve and the promises.
    pub fn capacity(&self, cfg: &Config, env: &Env) -> Capacity {
        let cores_owner = owner_cores(cfg, env.user_mode, env.cores);
        let cores_usable = env.cores - cores_owner;
        let (mut reserved, mut unused, mut unused_rdb, mut own_windows) = (0.0, 0.0, 0.0, 0.0);
        for r in &self.running {
            let most = counted_cores(r);
            let used = r.used_cores.unwrap_or(0.0).min(most);
            let keeps = reserved_cores(r, env.now).min(most);
            reserved += keeps;
            unused += keeps - used;
            own_windows += used.min(keeps - used);
            if crate::history::is_rdb(r.req.rdb, &r.req.command) {
                unused_rdb += keeps - used;
            }
        }
        // A young real-database run has reserved the cores its database uses.
        let db_inside = env.db_cores.min(unused_rdb);
        let cores_jobs =
            reserved + env.db_cores - db_inside + env.stale_jobs as f32 * MIN_JOB_CORES;
        let busy = env.cpu_avg / 100.0 * env.cores as f32;
        let cores_other = (busy - env.jobs_avg).max(env.named_cores);
        let cores_windows = cores_other - env.named_cores;
        let set_aside = cores_owner as f32 + own_windows.min(unused - db_inside);
        let windows_counted = (cores_windows - set_aside).max(0.0);
        let cores_free =
            (cores_usable as f32 - cores_jobs - env.named_cores - windows_counted).max(0.0);
        let ram_promised_gb: f32 = self
            .running
            .iter()
            .map(|r| promised_ram(cfg, r, env.now))
            .sum();
        let ram_free_gb = env.ram_free_gb - cfg.ram_free_min_gb - ram_promised_gb;
        let jobs = (self.running.iter().filter(|r| !r.idle).count() as u32)
            .saturating_add(env.stale_jobs)
            .saturating_add(env.foreign_busy);
        let closed = self.paused
            || self.gate_runs_alone(cfg)
            || jobs >= MAX_RUNNING
            || self.cpu_without_lent(env) >= cfg.cpu_threshold
            || ram_free_gb < 2.0 * cfg.ram_per_worker_gb;
        Capacity {
            cores_owner,
            cores_usable,
            cores_jobs,
            cores_other,
            cores_windows,
            cores_free,
            ram_promised_gb,
            ram_free_gb,
            jobs,
            free_cores: if closed || cores_free < 2.0 {
                0
            } else {
                cores_free as u32
            },
        }
    }

    /// The CPU average that holds new jobs: without what runs use of their lent cores.
    fn cpu_without_lent(&self, env: &Env) -> f32 {
        let lent: f32 = self
            .running
            .iter()
            .map(|r| (r.used_cores.unwrap_or(0.0) - counted_cores(r)).max(0.0))
            .sum();
        env.cpu_avg - lent * 100.0 / env.cores.max(1) as f32
    }

    /// The most threads a cargo job starts with: `OTHER_WORKER_CAP`, and one more for each `CARGO_THREAD_GB` of free
    /// RAM above what it needs, counted as at least `CARGO_WIDEN_GB`. No more than `OTHER_WORKER_CAP`
    /// while another job waits, or while a build or a script works: it may be cargo (a script hides what it runs) that
    /// has not reached its peak yet.
    fn cargo_threads(&self, cfg: &Config, env: &Env, q: &Queued, free: &Capacity) -> u32 {
        let waits = self.queue.iter().any(|other| {
            other.ticket != q.ticket && !self.gate_held(other, env) && !self.must_ask(other, env)
        });
        let beside = self
            .running
            .iter()
            .any(|r| !r.idle && matches!(r.req.kind, Kind::Build | Kind::Script));
        if waits || beside {
            return OTHER_WORKER_CAP;
        }
        let need = flat_need(cfg, &q.req).max(CARGO_WIDEN_GB);
        OTHER_WORKER_CAP + ((free.ram_free_gb - need) / CARGO_THREAD_GB).max(0.0) as u32
    }

    fn gate_runs_alone(&self, cfg: &Config) -> bool {
        cfg.gate_exclusive && self.running.iter().any(|r| r.req.kind == Kind::Gate)
    }

    /// The workers `q` would start with now, or why it cannot start.
    fn fit(&self, cfg: &Config, env: &Env, q: &Queued) -> Result<u32, String> {
        let free = self.capacity(cfg, env);
        if self.gate_runs_alone(cfg) {
            return Err("Waits for the gate to finish.".into());
        }
        if env.foreign_busy >= crate::mirror::FOREIGN_EXCL_WEIGHT {
            return Err("An old script holds the whole PC.".into());
        }
        let kind = q.req.kind;
        let cap = worker_cap(cfg, &q.req);
        let per_worker = cfg.ram_per_worker_gb.max(0.1);
        let ram_workers = if widens(&q.req) {
            self.cargo_threads(cfg, env, q, &free)
        } else if flat_ram(kind) {
            cap
        } else if q.req.elastic {
            // It may start small: it grows when the RAM of its first workers shows that more fit.
            ((free.ram_free_gb - GROW_FREE_GB) / GROW_WORKER_GB).max(0.0) as u32
        } else {
            (free.ram_free_gb / per_worker).max(0.0) as u32
        };
        if cfg.gate_exclusive && kind == Kind::Gate {
            // The gate ignores load: it only waits for the PC to drain.
            let busy = self.running.len() as u32 + env.foreign_busy;
            if busy > 0 {
                return Err(format!("Waits for the whole PC: {busy} job(s) still run."));
            }
            // It is no jest run, so no per-job cap applies: `gate.sh` divides the usable cores among its lanes.
            let by_ram = (free.ram_free_gb / per_worker).max(0.0) as u32;
            return Ok(free.cores_usable.min(by_ram).max(1));
        }
        if free.jobs >= MAX_RUNNING {
            return Err(format!(
                "{} jobs run already; {MAX_RUNNING} is the most at once.",
                free.jobs
            ));
        }
        // With no job of ours that works or holds RAM, waiting frees none: only other programs hold it.
        let alone = self.running.iter().all(|r| r.idle && r.ram_gb < HOLDS_GB);
        // Other programs cannot hold the queue for ever; beside running jobs one such grant per `STARVATION_SECS`.
        let waited = env.now - q.enqueued_at >= STARVATION_SECS
            && self
                .running
                .iter()
                .all(|r| env.now - r.granted_at >= STARVATION_SECS);
        let cpu_ok = self.cpu_without_lent(env) < cfg.cpu_threshold;
        let busy_cpu = || {
            format!(
                "CPU is at {:.0} %; new jobs wait from {:.0} %.",
                env.cpu_avg, cfg.cpu_threshold
            )
        };
        if let Some(floor) = floor_workers(cfg, &q.req) {
            let workers = self.fit_floor(cfg, &free, cap, floor)?;
            return if cpu_ok || waited {
                Ok(workers)
            } else {
                Err(busy_cpu())
            };
        }
        let min = cap.min(2);
        let ram_need = if flat_ram(kind) {
            flat_need(cfg, &q.req)
        } else {
            min as f32 * per_worker
        };
        let ram_fits = free.ram_free_gb >= ram_need;
        let ram_ok = ram_fits || (alone && flat_ram(kind));
        if ram_ok && cpu_ok && free.cores_free >= min as f32 {
            return Ok(cap.min(free.cores_free as u32).min(ram_workers).max(1));
        }
        // With jobs running, their own reservations and the RAM rule still count.
        let starving = waited
            && (alone || (ram_fits && free.cores_jobs + min as f32 <= free.cores_usable as f32));
        if starving {
            return Ok(min);
        }
        Err(if !ram_ok && flat_ram(kind) {
            waits_for_memory(cfg, ram_need, &free)
        } else if !ram_ok {
            reserved_memory(cfg, ram_need, &free).unwrap_or_else(|| format!(
                "Needs {ram_need:.1} GB of RAM above the {:.1} GB reserve; {:.1} GB is free for it.",
                cfg.ram_free_min_gb,
                free.ram_free_gb.max(0.0)
            ))
        } else if !cpu_ok {
            busy_cpu()
        } else {
            format!("Needs {min} free cores; {:.1} are free.", free.cores_free)
        })
    }

    /// The workers a run with a floor starts with, the CPU limit aside: its RAM and the workers of all jobs decide, not
    /// the free cores. Free cores and RAM give it more than the floor, up to `cap`.
    fn fit_floor(
        &self,
        cfg: &Config,
        free: &Capacity,
        cap: u32,
        floor: u32,
    ) -> Result<u32, String> {
        // With no job of ours that works or holds RAM, only other programs hold it and waiting frees none.
        let alone = self.running.iter().all(|r| r.idle && r.ram_gb < HOLDS_GB);
        let ram_need = floor as f32 * FLOOR_WORKER_GB;
        let ram_fits = free.ram_free_gb >= ram_need;
        if !ram_fits && !alone {
            return Err(waits_for_memory(cfg, ram_need, free));
        }
        let at_work = self.running.iter().filter(|r| !r.idle);
        let held: u32 = at_work.map(|r| r.workers - lent_threads(r)).sum();
        let most = (WORKERS_PER_CORE * free.cores_usable as f32) as u32;
        if !alone && held + floor > most {
            return Err(format!(
                "Waits for room: {held} workers run and this run needs {floor}; {most} is the most."
            ));
        }
        Ok(if ram_fits {
            let ram_workers = ((free.ram_free_gb - GROW_FREE_GB) / GROW_WORKER_GB).max(0.0) as u32;
            cap.min(free.cores_free as u32).min(ram_workers).max(floor)
        } else {
            ((free.ram_free_gb / FLOOR_WORKER_GB).max(0.0) as u32).clamp(2, floor)
        })
    }

    /// Puts the queue in the order of the grants. A gate first (setting), then by priority, which rises with the
    /// time a job waits. Among equals the set of a team that started goes before the others, the set that started first at
    /// the front (`start_set`); the rest is first come, first served. The big job that everything waits for stays first
    /// among its equals until it starts, else a new set would take the RAM that came free for it. A placed job keeps
    /// its place.
    fn arrange(&mut self, gate_first: bool, now: Secs) {
        let held = self.held;
        let rank = |q: &Queued| {
            let (gate, level, seq) = Self::rank(gate_first, q);
            let rises = ((now - q.enqueued_at) / RISE_SECS).max(0.0) as i32;
            let level = level.clamp(-TOP_PRIORITY, TOP_PRIORITY) + rises * RISE_LEVELS;
            let set = (q.set.is_some(), Reverse(q.set));
            (gate, level, Some(q.ticket) == held, set, seq)
        };
        let (mut placed, mut rest) = (Vec::new(), Vec::new());
        for (i, q) in std::mem::take(&mut self.queue).into_iter().enumerate() {
            match q.placed {
                true => placed.push((i, q)),
                false => rest.push(q),
            }
        }
        rest.sort_by_key(|q| Reverse(rank(q)));
        self.queue = rest;
        for (i, q) in placed {
            self.queue.insert(i.min(self.queue.len()), q);
        }
    }

    /// A job starts: what its team has waiting is one set now and comes next, so the thread that waits for all of it can
    /// go on (owner 2026-12-22). What the team sends later is no part of it, so no team holds the queue for ever.
    /// Whether the order of the queue changed.
    fn start_set(&mut self, started: &Queued) -> bool {
        if started.set.is_some() {
            return false;
        }
        self.sets += 1;
        let mut found = false;
        for q in &mut self.queue {
            if q.set.is_none() && q.req.team() == started.req.team() {
                q.set = Some(self.sets);
                found = true;
            }
        }
        found
    }

    /// Grants from the head of the queue while the next job fits; returns (ticket, workers) per grant and leaves
    /// every job still queued with the reason it waits. A job that does not fit lets a smaller one behind it start
    /// for `BACKFILL_SECS`; after that only quick jobs pass it, and a gate is never passed.
    pub fn admit(&mut self, cfg: &Config, env: &Env) -> Vec<(Ticket, u32)> {
        let mut grants = Vec::new();
        self.arrange(cfg.gate_first, env.now);
        self.gate_asking = None;
        let mut asking = HashMap::new();
        let mut blocked: Option<(Ticket, String)> = None;
        // Whether the first job that is not quick and does not fit was found.
        let mut big = false;
        let mut quick_only = false;
        let mut i = 0;
        // Held gates (outside the night window, or snoozed with Later) neither sit at the head nor block others.
        while !self.paused && i < self.queue.len() {
            let q = &self.queue[i];
            if self.gate_held(q, env) {
                i += 1;
                continue;
            }
            // A gate that waits for Allow holds no place: the others go on as if it were not there.
            if self.must_ask(q, env) {
                self.gate_asking.get_or_insert(q.ticket);
                let since = self.gate_waits.get(&q.ticket).copied();
                asking.insert(q.ticket, since.unwrap_or(env.now));
                i += 1;
                continue;
            }
            // Behind a job that waits, only jobs that are not gates may pass it: a gate needs the whole PC.
            if blocked.is_some() && q.req.kind == Kind::Gate {
                i += 1;
                continue;
            }
            // A job that waits for the graphics card holds no place: the others go on beside it.
            if self.card_wait(cfg, env, q).is_some() {
                if !env.card_asking && self.card_free(cfg, env) {
                    self.queue[i].card_full_since.get_or_insert(env.now);
                }
                i += 1;
                continue;
            }
            let quick_running = || self.running.iter().filter(|r| r.req.quick).count();
            if quick_only && !(q.req.quick && quick_running() < QUICK_AT_ONCE) {
                i += 1;
                continue;
            }
            let workers = match self.fit(cfg, env, q) {
                Ok(workers) => workers,
                Err(why) => {
                    let gate = q.req.kind == Kind::Gate;
                    let ticket = q.ticket;
                    // The first job that does not fit keeps its place, and after its time the order behind it too.
                    // A quick job before it does not count: it passes the others anyway.
                    if !big && !q.req.quick {
                        big = true;
                        self.held = Some(ticket);
                        let since = *self.queue[i].blocked_since.get_or_insert(env.now);
                        quick_only = env.now - since >= BACKFILL_SECS;
                    }
                    blocked.get_or_insert((ticket, why));
                    if gate {
                        break;
                    }
                    i += 1;
                    continue;
                }
            };
            let q = self.queue.remove(i);
            let set = self.start_set(&q);
            grants.push((q.ticket, workers));
            self.running.push(Running {
                ticket: q.ticket,
                req: q.req,
                workers,
                granted_at: env.now,
                last_heartbeat: env.now,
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
            });
            if set {
                // Its set comes next, before the jobs further on in the old order: look again from the front.
                self.arrange(cfg.gate_first, env.now);
                (i, blocked, big, quick_only) = (0, None, false, false);
            }
        }
        self.gate_waits = asking;
        self.explain(cfg, env, blocked);
        grants
    }

    /// An elastic run says how many test files it still has and learns how many workers it may use now.
    pub fn workers(&mut self, t: Ticket, files_left: u32, busy: u32) -> Option<u32> {
        let r = self.running.iter_mut().find(|r| r.ticket == t)?;
        (r.files_left, r.busy) = (Some(files_left), busy);
        Some(r.workers)
    }

    /// Sets the worker counts of the elastic runs anew (called once a second, after `admit`). A run below its floor
    /// (it started while other programs held the RAM) gets the rest as soon as the RAM is there. While a job waits,
    /// the runs give back what is above their floor, so it can start. Else free cores go to the runs that can use them,
    /// the smallest first. Short of RAM, the largest run above its floor gives back one worker.
    pub fn rebalance(&mut self, cfg: &Config, env: &Env) {
        if self.gate_runs_alone(cfg) || !self.running.iter().any(follows) {
            return;
        }
        let since = |at: Option<Secs>| at.map_or(f64::INFINITY, |t| env.now - t);
        // Not while a run still ends the test files of the last round, however long they take.
        let may_shrink = since(self.last_shrink) >= SHRINK_SPACING_SECS
            && self
                .running
                .iter()
                .all(|r| !follows(r) || r.busy <= r.workers);
        let free = self.capacity(cfg, env);
        let keep_gb = GROW_FREE_GB
            .max(cfg.ram_free_min_gb)
            .max(cfg.ram_kill_free_gb + 1.0);
        if env.ram_free_gb < keep_gb / 2.0 {
            let largest = self
                .running
                .iter_mut()
                .filter(|r| follows(r) && r.workers > least_workers(cfg, r));
            if let Some(r) = largest.max_by_key(|r| r.workers).filter(|_| may_shrink) {
                r.workers -= 1;
                self.last_shrink = Some(env.now);
            }
            return;
        }
        let may_grow = since(self.last_grow) >= GROW_SPACING_SECS;
        let (mut grew, mut shrank) = (false, false);
        // Up to the floor whatever the cores, as far as the RAM carries it.
        let mut floor_ram = (free.ram_free_gb / FLOOR_WORKER_GB).max(0.0) as u32;
        for r in self.running.iter_mut().filter(|r| follows(r)) {
            let more = least_workers(cfg, r)
                .saturating_sub(r.workers)
                .min(floor_ram);
            if more > 0 && may_grow {
                floor_ram -= more;
                r.workers += more;
                r.run_since = Some(env.now);
                grew = true;
            }
        }
        // A gate waits for the whole PC, so nothing is kept for it nor for what waits behind it.
        let waiting = free.jobs < MAX_RUNNING
            && self
                .queue
                .iter()
                .find(|q| {
                    !self.gate_held(q, env)
                        && !self.must_ask(q, env)
                        && self.card_wait(cfg, env, q).is_none()
                })
                .is_some_and(|q| q.req.kind != Kind::Gate);
        if waiting {
            for r in self.running.iter_mut().filter(|r| follows(r)) {
                let least = least_workers(cfg, r);
                if may_shrink && r.workers > least {
                    r.workers = least;
                    shrank = true;
                }
            }
        } else {
            let spare_gb = env.ram_free_gb - free.ram_promised_gb - keep_gb;
            let (more, fewer) = self.share_cores(cfg, env.now, &free, spare_gb, may_shrink);
            (grew, shrank) = (grew || more, fewer);
        }
        if grew {
            self.last_grow = Some(env.now);
        }
        if shrank {
            self.last_shrink = Some(env.now);
        }
    }

    /// Hands the free cores to the runs that follow, the smallest first, up to an even share each, and takes from a
    /// run that is far above its share while another is starved. Returns whether a run grew and whether one shrank.
    fn share_cores(
        &mut self,
        cfg: &Config,
        now: Secs,
        free: &Capacity,
        spare_gb: f32,
        may_shrink: bool,
    ) -> (bool, bool) {
        let may_grow = self.last_grow.is_none_or(|t| now - t >= GROW_SPACING_SECS);
        let (mut grew, mut shrank) = (false, false);
        let most = |r: &Running| {
            worker_cap(cfg, &r.req)
                .min(r.files_left.unwrap_or(0))
                .max(1)
        };
        // (index into `running`, its cap, its share)
        let mut shares: Vec<(usize, u32, u32)> = self
            .running
            .iter()
            .enumerate()
            .filter(|(_, r)| follows(r))
            .map(|(i, r)| (i, most(r), 0))
            .collect();
        let held: u32 = shares.iter().map(|s| self.running[s.0].workers).sum();
        for _ in 0..held + free.cores_free as u32 {
            let Some(s) = shares.iter_mut().filter(|s| s.2 < s.1).min_by_key(|s| s.2) else {
                break;
            };
            s.2 += 1;
        }
        for s in &mut shares {
            s.2 = s.2.max(least_workers(cfg, &self.running[s.0]));
        }
        // Half of what the RAM carries, and the rest once those workers show.
        let mut by_ram = (spare_gb / GROW_WORKER_GB / 2.0).ceil().max(0.0) as u32;
        let mut by_cores = free.cores_free as u32;
        // Runs of very different size even out too, when no core is free for the small one.
        let starved = shares
            .iter()
            .any(|&(i, _, share)| share > self.running[i].workers + 1);
        shares.sort_by_key(|s| s.2);
        for (i, _, share) in shares {
            let r = &mut self.running[i];
            if share > r.workers && may_grow {
                let more = (share - r.workers).min(by_ram).min(by_cores);
                if more > 0 {
                    (by_ram, by_cores) = (by_ram - more, by_cores - more);
                    r.workers += more;
                    // Its cores are reserved afresh, so the next round does not hand them out again.
                    r.run_since = Some(now);
                    grew = true;
                }
            } else if may_shrink && starved && r.workers > share + 1 {
                r.workers = share;
                shrank = true;
            }
        }
        (grew, shrank)
    }

    /// Writes the wait reason of every queued job; `blocked` is the head that does not fit and why.
    fn explain(&mut self, cfg: &Config, env: &Env, blocked: Option<(Ticket, String)>) {
        let mut ahead = 0;
        let whys: Vec<String> = self
            .queue
            .iter()
            .map(|q| {
                let held = self.gate_held(q, env);
                let why = if self.paused {
                    "The queue is paused.".to_string()
                } else if held && env.gates_held {
                    format!("Waits for the night window ({}).", cfg.night_start)
                } else if held {
                    "Held by Later.".to_string()
                } else if self.gate_waits.contains_key(&q.ticket) {
                    "Waits for Allow: you are using the PC.".to_string()
                } else if let Some(why) = self.card_wait(cfg, env, q) {
                    why
                } else {
                    match &blocked {
                        Some((t, why)) if *t == q.ticket => why.clone(),
                        _ => format!("Waits behind {ahead} job(s) ahead in the queue."),
                    }
                };
                ahead += u32::from(
                    !held
                        && !self.gate_waits.contains_key(&q.ticket)
                        && self.card_wait(cfg, env, q).is_none(),
                );
                why
            })
            .collect();
        for (q, why) in self.queue.iter_mut().zip(whys) {
            q.why = why;
        }
    }

    /// Fewer jobs hold the graphics card than may.
    fn card_free(&self, cfg: &Config, env: &Env) -> bool {
        let held = self.running.iter().filter(|r| r.req.gpu).count() as u32;
        held + env.cards_outside < cfg.gpu_jobs.max(1)
    }

    /// A job of ours, running or waiting, has this client.
    pub fn knows(&self, win_pid: u32) -> bool {
        let running = self.running.iter().map(|r| r.req.win_pid);
        let mut pids = running.chain(self.queue.iter().map(|q| q.req.win_pid));
        pids.any(|p| p == Some(win_pid))
    }

    /// Why a job that uses the graphics card cannot have it now: other jobs hold it, or other programs fill it (for
    /// `CARD_WAIT_SECS` at most), or it is not known yet whether there is a card. None for a job that uses none, and
    /// where no card can be read.
    fn card_wait(&self, cfg: &Config, env: &Env, q: &Queued) -> Option<String> {
        if q.req.gpu && env.card_asking {
            return Some("Waits for the graphics card: nvidia-smi has not answered yet.".into());
        }
        let card = env.card.filter(|_| q.req.gpu)?;
        let holder = self.running.iter().find(|r| r.req.gpu);
        if !self.card_free(cfg, env) {
            return Some(match holder {
                Some(r) => format!(
                    "Waits for the graphics card: #{} ({}) holds it.",
                    r.ticket, r.req.requester
                ),
                None => {
                    "Waits for the graphics card: a job outside Slipway's queue holds it.".into()
                }
            });
        }
        let left = CARD_WAIT_SECS - q.card_full_since.map_or(0.0, |since| env.now - since);
        (card.full(holder.is_some() || env.cards_outside > 0) && left > 0.0).then(|| {
            format!(
                "Waits for the graphics card: other programs fill it ({}); it starts anyway in {:.0} min.",
                card.words(),
                (left / 60.0).ceil()
            )
        })
    }

    fn gate_held(&self, q: &Queued, env: &Env) -> bool {
        q.req.kind == Kind::Gate
            && (env.gates_held
                || self
                    .gate_snooze
                    .get(&q.ticket)
                    .is_some_and(|&until| env.now < until))
    }

    fn must_ask(&self, q: &Queued, env: &Env) -> bool {
        q.req.kind == Kind::Gate && env.gate_ask && !self.gate_allowed.contains(&q.ticket)
    }

    /// Gate ask "Allow": the queued gate may start.
    pub fn allow_gate(&mut self, t: Ticket) -> bool {
        if self.index(t).is_none() {
            return false;
        }
        self.gate_snooze.remove(&t);
        self.gate_allowed.insert(t)
    }

    /// Gate ask "Later": the queued gate is held for `GATE_SNOOZE_SECS`.
    pub fn snooze_gate(&mut self, t: Ticket, now: Secs) -> bool {
        if self.index(t).is_none() {
            return false;
        }
        self.gate_allowed.remove(&t);
        self.gate_snooze.insert(t, now + GATE_SNOOZE_SECS);
        true
    }

    /// The client started its command; also counts as a heartbeat. `None` fields keep their value.
    pub fn started(
        &mut self,
        t: Ticket,
        win_pid: Option<u32>,
        log_glob: Option<String>,
        now: Secs,
    ) -> bool {
        let Some(r) = self.running.iter_mut().find(|r| r.ticket == t) else {
            return false;
        };
        if win_pid.is_some() {
            r.req.win_pid = win_pid;
        }
        if log_glob.is_some() {
            r.req.log_glob = log_glob;
        }
        r.last_heartbeat = now;
        true
    }

    pub fn heartbeat(&mut self, t: Ticket, now: Secs) -> bool {
        self.started(t, None, None, now)
    }

    fn end(
        &mut self,
        t: Ticket,
        now: Secs,
        exit_code: Option<i32>,
        reason: EndReason,
    ) -> Option<Finished> {
        let i = self.running.iter().position(|r| r.ticket == t)?;
        Some(Finished {
            run: self.running.remove(i),
            ended_at: now,
            exit_code,
            reason,
        })
    }

    pub fn release(&mut self, t: Ticket, exit_code: Option<i32>, now: Secs) -> Option<Finished> {
        self.end(t, now, exit_code, EndReason::Released)
    }

    /// Ends a running ticket as killed; the caller kills its processes.
    pub fn kill(&mut self, t: Ticket, now: Secs) -> Option<Finished> {
        self.end(t, now, None, EndReason::Killed)
    }

    /// Ends a running ticket as stopped for low RAM; the caller kills its descendants.
    pub fn requeue(&mut self, t: Ticket, now: Secs) -> Option<Finished> {
        let f = self.end(t, now, None, EndReason::Requeued)?;
        self.requeued.insert(t, now);
        Some(f)
    }

    /// Marks a running ticket as being stopped for low RAM, before its processes are killed: from now on its
    /// heartbeat answers "requeue", so the client that sees jest die is never told "ok". False when it does not run.
    pub fn mark_requeue_pending(&mut self, t: Ticket, now: Secs) -> bool {
        let running = self.running.iter().any(|r| r.ticket == t);
        if running {
            self.requeued.insert(t, now);
        }
        running
    }

    pub fn is_requeued(&self, t: Ticket) -> bool {
        self.requeued.contains_key(&t)
    }

    /// The client releases a ticket the RAM guard already ended as requeued (history has it): stop answering
    /// "requeue", so its heartbeat loop gets 404 and ends.
    pub fn forget_requeued(&mut self, t: Ticket) -> bool {
        self.requeued.remove(&t).is_some()
    }

    /// Cancels a queued ticket; its next poll answers `Cancelled`. Running tickets are not cancelled (use kill).
    pub fn cancel(&mut self, t: Ticket, reason: &str, now: Secs) -> bool {
        let Some(i) = self.index(t) else { return false };
        self.queue.remove(i);
        self.cancelled.insert(t, (reason.to_string(), now));
        true
    }

    /// Drops queued tickets nobody polls and releases running ones whose process is gone or that miss heartbeats.
    pub fn reap(
        &mut self,
        now: Secs,
        heartbeat_timeout: Secs,
        alive: &dyn Fn(u32) -> bool,
    ) -> Vec<Finished> {
        self.queue
            .retain(|q| now - q.last_poll <= QUEUE_POLL_TIMEOUT);
        self.cancelled
            .retain(|_, (_, at)| now - *at <= CANCEL_MEMORY_SECS);
        self.requeued
            .retain(|_, at| now - *at <= CANCEL_MEMORY_SECS);
        let queued: HashSet<Ticket> = self.queue.iter().map(|q| q.ticket).collect();
        self.gate_snooze.retain(|t, _| queued.contains(t));
        self.gate_allowed.retain(|t| queued.contains(t));
        let stale: Vec<Ticket> = self
            .running
            .iter()
            .filter(|r| {
                let silent = now - r.last_heartbeat;
                // A dead Windows pid alone proves nothing: after `exec` (rdb-lock.sh, gate.sh) Git Bash runs the
                // workload in a new Windows process, while the heartbeat subshell still sees the MSYS pid alive.
                silent > heartbeat_timeout
                    || (silent > DEAD_PID_GRACE_SECS && r.req.win_pid.is_some_and(|p| !alive(p)))
            })
            .map(|r| r.ticket)
            .collect();
        stale
            .into_iter()
            .filter_map(|t| self.end(t, now, None, EndReason::Stale))
            .collect()
    }

    /// Moves a queued ticket one place up or down; it keeps that place.
    pub fn move_ticket(&mut self, t: Ticket, up: bool) -> bool {
        let Some(i) = self.index(t) else { return false };
        let j = match up {
            true if i > 0 => i - 1,
            false if i + 1 < self.queue.len() => i + 1,
            _ => return false,
        };
        self.queue.swap(i, j);
        self.queue[j].placed = true;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 32 threads, 2 kept for the owner, at most 8 workers of 0.75 GB each (the numbers most tests below are written
    /// for; `modern()` has the defaults).
    fn cfg() -> Config {
        Config {
            cpu_threshold: 95.0,
            ram_free_min_gb: 3.0,
            ram_per_worker_gb: 0.75,
            max_workers_per_job: 8,
            ..Config::round_limits()
        }
    }

    /// The defaults of a new install: 0.5 GB per worker, at most 16 workers per run.
    fn modern() -> Config {
        Config {
            cpu_threshold: 95.0,
            ram_free_min_gb: 3.0,
            ..Config::round_limits()
        }
    }

    fn env(now: Secs, cpu_avg: f32, ram_free_gb: f32) -> Env {
        Env {
            now,
            cpu_avg,
            ram_free_gb,
            cores: 32,
            // All of it belongs to programs with a name.
            named_cores: cpu_avg / 100.0 * 32.0,
            ..Env::default()
        }
    }

    fn req(kind: Kind) -> Request {
        Request {
            kind,
            cwd: String::new(),
            command: "jest".into(),
            requester: "test".into(),
            team: String::new(),
            priority: 0,
            first: false,
            log_glob: None,
            shell_pid: None,
            win_pid: None,
            requeue_ok: false,
            requeue_of: None,
            suites: None,
            max_workers: None,
            label: None,
            rdb: false,
            elastic: false,
            gpu: false,
            pid_start: None,
            ram_gb: None,
            quick: false,
        }
    }

    fn queued(kinds: &[Kind]) -> Scheduler {
        let mut s = Scheduler::new();
        for &k in kinds {
            s.enqueue(req(k), 1000.0, true);
        }
        s
    }

    fn workers(s: &mut Scheduler, cfg: &Config, env: &Env) -> Vec<u32> {
        s.admit(cfg, env).iter().map(|g| g.1).collect()
    }

    #[test]
    fn jobs_start_while_their_cores_fit_and_the_last_gets_what_is_left() {
        let mut s = queued(&[Kind::Jest; 5]);
        // 30 usable: 8 + 8 + 8, then 6, then nothing.
        assert_eq!(
            workers(&mut s, &cfg(), &env(1000.0, 0.0, 100.0)),
            [8, 8, 8, 6]
        );
        assert_eq!(s.queue[0].why, "Needs 2 free cores; 0.0 are free.");
    }

    #[test]
    fn after_20_seconds_a_job_reserves_what_it_is_measured_to_use() {
        let mut s = queued(&[Kind::Jest; 4]);
        s.admit(&cfg(), &env(1000.0, 0.0, 100.0));
        s.enqueue(req(Kind::Jest), 1001.0, true);
        for (r, used) in s.running.iter_mut().zip([1.0, 0.0, 12.0, 1.0]) {
            r.used_cores = Some(used);
        }
        // Young: 8 + 8 + 12 (it uses more than granted) + 6. 14 measured of 16 busy: 2 belong to other programs.
        let at = |now| Env {
            jobs_avg: 14.0,
            named_cores: 2.0,
            ..env(now, 50.0, 100.0)
        };
        let young = s.capacity(&cfg(), &at(1019.0));
        assert_eq!((young.cores_jobs, young.cores_other), (34.0, 2.0));
        assert!(s.admit(&cfg(), &at(1019.0)).is_empty());
        // Floor 0.5 for the idle one: 1 + 0.5 + 12 + 1.
        let old = s.capacity(&cfg(), &at(1020.0));
        assert_eq!((old.cores_jobs, old.cores_free), (14.5, 13.5));
        assert_eq!(workers(&mut s, &cfg(), &at(1020.0)), [8]);
    }

    #[test]
    fn a_lane_wait_keeps_the_cores_and_the_run_reserves_them_again() {
        let mut s = queued(&[Kind::Jest]);
        s.admit(&cfg(), &env(1000.0, 0.0, 100.0));
        let held = |s: &Scheduler, now| s.capacity(&cfg(), &env(now, 0.0, 100.0)).cores_jobs;
        s.running[0].phase = Some("lane-wait".into());
        assert_eq!(held(&s, 2000.0), 8.0);
        s.running[0].phase = Some("run".into());
        s.running[0].run_since = Some(2000.0);
        assert_eq!((held(&s, 2019.0), held(&s, 2020.0)), (8.0, 0.5));
    }

    /// `busy` cores of 32, of which the jobs used `jobs` and named programs `named`; the rest is Windows.
    fn load(now: Secs, busy: f32, jobs: f32, named: f32) -> Env {
        Env {
            jobs_avg: jobs,
            named_cores: named,
            ..env(now, busy / 32.0 * 100.0, 100.0)
        }
    }

    #[test]
    fn e5_the_test_databases_count_with_the_jobs_and_not_as_other_programs() {
        let rdb = Request {
            rdb: true,
            max_workers: Some(4),
            ..req(Kind::Jest)
        };
        let mut s = Scheduler::new();
        s.enqueue(rdb, 1000.0, true);
        s.admit(&cfg(), &env(1000.0, 0.0, 100.0));
        s.running[0].used_cores = Some(1.0);
        // The run uses 1 core, its MySQL 2, a game 5.
        let at = |now| Env {
            db_cores: 2.0,
            ..load(now, 8.0, 3.0, 5.0)
        };
        // Young: its 4 reserved cores hold the database too. Later: what both use.
        let young = s.capacity(&cfg(), &at(1010.0));
        assert_eq!((young.cores_jobs, young.cores_other), (4.0, 5.0));
        assert_eq!(young.cores_free, 21.0);
        let old = s.capacity(&cfg(), &at(1030.0));
        assert_eq!((old.cores_jobs, old.cores_other), (3.0, 5.0));
        // Another kind of job reserves nothing for a database.
        s.running[0].req.rdb = false;
        assert_eq!(s.capacity(&cfg(), &at(1010.0)).cores_jobs, 6.0);
    }

    #[test]
    fn e6_windows_work_first_fills_the_cores_that_are_set_aside_and_programs_count_in_full() {
        let s = Scheduler::new();
        let free = |s: &Scheduler, e: Env| s.capacity(&cfg(), &e).cores_free;
        // 30 usable, 2 kept for the owner.
        assert_eq!(free(&s, load(1000.0, 10.0, 0.0, 10.0)), 20.0, "a game");
        assert_eq!(free(&s, load(1000.0, 10.0, 0.0, 0.0)), 22.0, "Windows");
        let both = s.capacity(&cfg(), &load(1000.0, 10.0, 0.0, 6.0));
        assert_eq!((both.cores_other, both.cores_windows), (10.0, 4.0));
        assert_eq!(both.cores_free, 22.0);
        // A young job with 8 workers uses 3 cores: 3 of the 7 Windows cores are its own work, 2 fit on the owner's
        // cores, 2 count.
        let mut s = queued(&[Kind::Jest]);
        s.admit(&cfg(), &env(1000.0, 0.0, 100.0));
        s.running[0].used_cores = Some(3.0);
        assert_eq!(free(&s, load(1010.0, 10.0, 3.0, 0.0)), 20.0);
        // One that has not started yet causes none of it, and neither does one past its first 20 s.
        s.running[0].used_cores = None;
        assert_eq!(free(&s, load(1010.0, 7.0, 0.0, 0.0)), 17.0);
        s.running[0].used_cores = Some(3.0);
        assert_eq!(free(&s, load(1030.0, 10.0, 3.0, 0.0)), 22.0);
    }

    #[test]
    fn e6_the_busy_cores_and_the_new_workers_never_pass_the_cores_of_the_pc() {
        for kind in [Kind::Jest, Kind::Build] {
            for used in [0.0, 1.0, 4.0, 8.0] {
                for (named, windows) in [(0.0, 0.0), (0.0, 12.0), (9.0, 6.0), (20.0, 3.0)] {
                    for age in [5.0, 60.0] {
                        let mut s = queued(&[kind]);
                        s.admit(&cfg(), &env(1000.0, 0.0, 100.0));
                        s.running[0].used_cores = Some(used);
                        for _ in 0..4 {
                            s.enqueue(req(Kind::Jest), 1000.0 + age, true);
                        }
                        let busy = used + named + windows;
                        let e = load(1000.0 + age, busy, used, named);
                        let new: u32 = workers(&mut s, &cfg(), &e).iter().sum();
                        assert!(
                            busy + new as f32 <= 32.0,
                            "{kind:?} used {used}, named {named}, Windows {windows}, age {age}: {new} new workers"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn free_cores_is_0_below_the_2_a_run_needs() {
        let free = |cpu| {
            Scheduler::new()
                .capacity(&cfg(), &env(1000.0, cpu, 100.0))
                .free_cores
        };
        // 30 usable: 29 busy elsewhere leave 1, 28 leave 2.
        assert_eq!((free(90.625), free(87.5)), (0, 2));
    }

    #[test]
    fn other_programs_and_the_cpu_limit_hold_new_jobs() {
        let mut s = queued(&[Kind::Jest]);
        // 29 of 32 cores busy elsewhere: 1 free, 2 needed.
        assert!(s.admit(&cfg(), &env(1000.0, 90.625, 100.0)).is_empty());
        assert_eq!(s.queue[0].why, "Needs 2 free cores; 1.0 are free.");
        let c = Config {
            cpu_threshold: 50.0,
            ..cfg()
        };
        assert!(s.admit(&c, &env(1000.0, 60.0, 100.0)).is_empty());
        assert_eq!(s.queue[0].why, "CPU is at 60 %; new jobs wait from 50 %.");
        assert_eq!(s.capacity(&c, &env(1000.0, 60.0, 100.0)).free_cores, 0);
    }

    #[test]
    fn two_grants_never_count_the_same_free_ram() {
        let mut s = queued(&[Kind::Jest; 3]);
        // 10.5 GB: 7.5 above the reserve. 8 workers take 6, the next gets 2 workers from the 1.5 left.
        assert_eq!(workers(&mut s, &cfg(), &env(1000.0, 0.0, 10.5)), [8, 2]);
        assert_eq!(
            s.queue[0].why,
            "Waits for memory: needs 1.5 GB. 10.5 GB is free (3.0 GB of it always stays free), but 7.5 GB of it is reserved for running jobs that do not use it yet."
        );
        // What a job uses already is gone from the free RAM, so it is no longer promised.
        s.running[0].ram_gb = 6.0;
        let promised =
            |s: &Scheduler, now| s.capacity(&cfg(), &env(now, 0.0, 10.5)).ram_promised_gb;
        assert_eq!(promised(&s, 1001.0), 1.5);
        // After 60 s nothing is promised.
        assert_eq!(promised(&s, 1060.0), 0.0);
    }

    #[test]
    fn type_checks_and_builds_reserve_a_flat_amount_of_ram() {
        let mut s = queued(&[Kind::Tsc, Kind::Build, Kind::Tsc]);
        // 9 GB: 6 above the reserve, 3 each.
        assert_eq!(workers(&mut s, &cfg(), &env(1000.0, 0.0, 9.0)), [1, 8]);
        assert_eq!(s.queue.len(), 1);
    }

    #[test]
    fn workers_follow_the_suites_the_client_cap_and_the_setting() {
        let first = |c: &Config, r: Request| {
            let mut s = Scheduler::new();
            s.enqueue(r, 1000.0, true);
            workers(&mut s, c, &env(1000.0, 0.0, 100.0))[0]
        };
        let with = |suites, max_workers| Request {
            suites,
            max_workers,
            ..req(Kind::Jest)
        };
        assert_eq!(first(&cfg(), with(None, None)), 8);
        assert_eq!(first(&cfg(), with(Some(3), None)), 3);
        assert_eq!(first(&cfg(), with(Some(20), Some(5))), 5);
        let high = Config {
            max_workers_per_job: 16,
            ..cfg()
        };
        assert_eq!(first(&high, with(None, None)), 16, "no hidden cap of 8");
        assert_eq!(first(&high, with(None, Some(12))), 12);
        let low = Config {
            max_workers_per_job: 4,
            ..cfg()
        };
        assert_eq!(first(&low, with(None, Some(12))), 4);
    }

    #[test]
    fn user_mode_keeps_4_cores_free_and_still_runs_several_jobs() {
        let mut s = queued(&[Kind::Jest; 5]);
        let user = Env {
            user_mode: true,
            ..env(1000.0, 0.0, 100.0)
        };
        assert_eq!(workers(&mut s, &cfg(), &user), [8, 8, 8, 4]);
        assert_eq!(owner_cores(&cfg(), true, 4), 2, "a small PC keeps 2 usable");
    }

    #[test]
    fn never_more_than_12_jobs() {
        let mut s = queued(&[Kind::Tsc; 14]);
        assert_eq!(s.admit(&cfg(), &env(1000.0, 0.0, 100.0)).len(), 12);
        assert_eq!(
            s.queue[0].why,
            "12 jobs run already; 12 is the most at once."
        );
        let mut s = queued(&[Kind::Tsc]);
        let old_gate = Env {
            foreign_busy: crate::mirror::FOREIGN_EXCL_WEIGHT,
            ..env(1000.0, 0.0, 100.0)
        };
        assert!(s.admit(&cfg(), &old_gate).is_empty());
        assert_eq!(s.queue[0].why, "An old script holds the whole PC.");
        let mut s = queued(&[Kind::Tsc; 3]);
        let e = Env {
            stale_jobs: 1,
            foreign_busy: 10,
            ..env(1000.0, 0.0, 100.0)
        };
        assert_eq!(s.admit(&cfg(), &e).len(), 1);
    }

    #[test]
    fn a_starving_head_ignores_other_programs() {
        // Nothing runs: granted whatever the load, with the fewest workers.
        let mut s = queued(&[Kind::Jest]);
        assert!(s.admit(&cfg(), &env(1119.0, 100.0, 100.0)).is_empty());
        assert_eq!(workers(&mut s, &cfg(), &env(1120.0, 100.0, 1.0)), [2]);
        // Beside a job that has run for a while: one per 120 s, and only when the RAM allows.
        s.enqueue(req(Kind::Jest), 1120.0, true);
        s.enqueue(req(Kind::Jest), 1120.0, true);
        assert!(s.admit(&cfg(), &env(1239.0, 100.0, 100.0)).is_empty());
        assert!(s.admit(&cfg(), &env(1240.0, 100.0, 3.0)).is_empty());
        assert_eq!(workers(&mut s, &cfg(), &env(1240.0, 100.0, 100.0)), [2]);
        // The jobs' own reservations still count.
        for r in &mut s.running {
            r.used_cores = Some(15.0);
        }
        assert!(s.admit(&cfg(), &env(1400.0, 100.0, 100.0)).is_empty());
    }

    #[test]
    fn an_exclusive_gate_drains_the_pc_and_runs_alone() {
        let mut s = queued(&[Kind::Jest]);
        s.admit(&cfg(), &env(1000.0, 0.0, 100.0));
        s.enqueue(req(Kind::Jest), 1000.0, true);
        s.enqueue(req(Kind::Gate), 1000.0, true);
        assert!(s.admit(&cfg(), &env(1001.0, 0.0, 100.0)).is_empty());
        assert_eq!(
            s.queue[0].why,
            "Waits for the whole PC: 1 job(s) still run."
        );
        assert_eq!(s.queue[1].why, "Waits behind 1 job(s) ahead in the queue.");
        let first = s.running[0].ticket;
        s.release(first, None, 1002.0);
        // The gate ignores the load.
        assert_eq!(workers(&mut s, &cfg(), &env(1002.0, 100.0, 100.0)), [30]);
        assert!(s.admit(&cfg(), &env(2000.0, 0.0, 100.0)).is_empty());
        assert_eq!(s.queue[0].why, "Waits for the gate to finish.");
        assert_eq!(s.capacity(&cfg(), &env(2000.0, 0.0, 100.0)).free_cores, 0);
    }

    #[test]
    fn an_exclusive_gate_gets_the_usable_cores_within_the_ram_and_no_per_job_cap() {
        let first = |c: &Config, e: Env| {
            let mut s = Scheduler::new();
            let r = Request {
                max_workers: Some(8),
                suites: Some(3),
                ..req(Kind::Gate)
            };
            s.enqueue(r, 1000.0, true);
            workers(&mut s, c, &e)[0]
        };
        let low = Config {
            max_workers_per_job: 4,
            ..cfg()
        };
        assert_eq!(first(&low, env(1000.0, 0.0, 100.0)), 30);
        let user = Env {
            user_mode: true,
            gate_ask: false,
            ..env(1000.0, 0.0, 100.0)
        };
        assert_eq!(first(&low, user), 28);
        // 10.5 GB: 7.5 above the reserve, 0.75 per worker.
        assert_eq!(first(&low, env(1000.0, 0.0, 10.5)), 10);
        // Beside other jobs (not exclusive) the per-job cap holds.
        let shared = Config {
            gate_exclusive: false,
            ..low
        };
        assert_eq!(first(&shared, env(1000.0, 0.0, 100.0)), 4);
    }

    #[test]
    fn held_gates_let_others_pass_and_say_why() {
        let mut s = queued(&[Kind::Gate, Kind::Jest]);
        let night = Env {
            gates_held: true,
            ..env(1000.0, 0.0, 100.0)
        };
        assert_eq!(s.admit(&cfg(), &night).len(), 1);
        assert_eq!(s.queue[0].why, "Waits for the night window (22:00).");
        let gate = s.queue[0].ticket;
        s.snooze_gate(gate, 1000.0);
        s.admit(&cfg(), &env(1001.0, 0.0, 100.0));
        assert_eq!(s.queue[0].why, "Held by Later.");
        let first = s.running[0].ticket;
        s.release(first, None, 1002.0);
        s.gate_snooze.clear();
        s.paused = true;
        let ask = Env {
            gate_ask: true,
            ..env(1003.0, 0.0, 100.0)
        };
        assert!(s.admit(&cfg(), &ask).is_empty());
        assert_eq!(s.queue[0].why, "The queue is paused.");
        assert_eq!(s.capacity(&cfg(), &ask).free_cores, 0);
        s.paused = false;
        assert!(s.admit(&cfg(), &ask).is_empty());
        assert_eq!(s.queue[0].why, "Waits for Allow: you are using the PC.");
        s.allow_gate(gate);
        assert_eq!(s.admit(&cfg(), &ask).len(), 1);
    }

    #[test]
    fn a_gate_that_waits_for_allow_holds_no_place() {
        let mut s = queued(&[Kind::Gate, Kind::Jest]);
        let ask = |now| Env {
            user_mode: true,
            gate_ask: true,
            ..env(now, 0.0, 100.0)
        };
        let gate = s.queue[0].ticket;
        assert_eq!(s.admit(&cfg(), &ask(1000.0)).len(), 1);
        assert_eq!(s.running[0].req.kind, Kind::Jest);
        assert_eq!(s.queue[0].why, "Waits for Allow: you are using the PC.");
        assert_eq!(s.gate_asking, Some(gate));
        s.admit(&cfg(), &ask(1600.0));
        assert_eq!(s.gate_waits.get(&gate), Some(&1000.0));
        // Allowed, it takes its place: nothing new starts, and it runs alone when the running job ended.
        assert!(s.allow_gate(gate));
        s.enqueue(req(Kind::Jest), 1601.0, true);
        assert!(s.admit(&cfg(), &ask(1602.0)).is_empty());
        assert!(s.gate_waits.is_empty());
        let first = s.running[0].ticket;
        s.release(first, None, 1603.0);
        assert_eq!(s.admit(&cfg(), &ask(1604.0)).len(), 1);
        assert_eq!(s.running[0].req.kind, Kind::Gate);
        assert_eq!(s.queue[0].why, "Waits for the gate to finish.");
    }

    /// E5a: a request that names no `max_workers` is limited by the setting, its files, the free cores and the free
    /// RAM, not by a hidden 8. A real-database run keeps 8 unless it names a number.
    #[test]
    fn e5a_no_hidden_cap_of_8_workers_except_for_a_database_run() {
        let first = |r: Request| {
            let mut s = Scheduler::new();
            s.enqueue(r, 1000.0, true);
            workers(&mut s, &modern(), &env(1000.0, 0.0, 100.0))[0]
        };
        let big = |rdb, max_workers| Request {
            suites: Some(120),
            rdb,
            max_workers,
            ..req(Kind::Jest)
        };
        assert_eq!(first(big(false, None)), 16, "the setting (16) decides");
        assert_eq!(first(big(true, None)), 8, "a database run shares one lane");
        assert_eq!(first(big(true, Some(12))), 12, "unless it names a number");
        let build = Request {
            command: "next build".into(),
            ..req(Kind::Build)
        };
        assert_eq!(first(build), 8, "a build has no use for more");
        let small = Request {
            suites: Some(5),
            ..req(Kind::Jest)
        };
        assert_eq!(first(small), 5, "the files still limit it");
        // The free cores still limit it: 6 are free, so it gets 6, not 16.
        let mut s = Scheduler::new();
        s.enqueue(big(false, None), 1000.0, true);
        let busy = env(1000.0, 80.0, 100.0);
        assert_eq!(workers(&mut s, &modern(), &busy), [4]);
    }

    /// E5b: RAM per worker is 0.5 GB; the same free RAM admits more workers than at 0.75.
    #[test]
    fn e5b_half_a_gb_per_worker_admits_more_workers_on_the_same_ram() {
        let mut s = Scheduler::new();
        s.enqueue(
            Request {
                suites: Some(100),
                ..req(Kind::Jest)
            },
            1000.0,
            true,
        );
        // 9 GB free, 3 reserved: 6 GB. At 0.5 GB that is 12 workers; at 0.75 it was 8.
        assert_eq!(workers(&mut s, &modern(), &env(1000.0, 0.0, 9.0)), [12]);
    }

    fn big_job() -> Request {
        // A build reserves a flat 3 GB.
        req(Kind::Build)
    }

    fn small_job() -> Request {
        Request {
            suites: Some(1),
            ..req(Kind::Jest)
        }
    }

    /// E5c: a job that does not fit does not hold a smaller one behind it that does, for at most `BACKFILL_SECS`.
    #[test]
    fn e5c_a_small_job_passes_a_big_one_that_does_not_fit_for_five_minutes_only() {
        // A job of ours runs, so the RAM it holds comes free again and the big one has something to wait for.
        let mut s = queued(&[Kind::Tsc]);
        s.admit(&modern(), &env(900.0, 0.0, 100.0));
        s.enqueue(big_job(), 1000.0, true);
        s.enqueue(small_job(), 1000.0, true);
        // 4.5 GB free, 3 reserved: 1.5 GB. The build needs 3, the one-file jest run 0.5.
        let granted = s.admit(&modern(), &env(1010.0, 0.0, 4.5));
        assert_eq!(granted.len(), 1, "the small one starts");
        assert_eq!(s.running[1].req.kind, Kind::Jest);
        assert_eq!(s.queue.len(), 1, "the big one still waits, first in line");
        assert_eq!(s.queue[0].req.kind, Kind::Build);
        assert!(s.queue[0].why.contains("memory"), "{}", s.queue[0].why);
        // Another small one fits as well. Until the big one stood first for 300 s it may pass; after that nothing does.
        s.enqueue(small_job(), 1010.0, true);
        assert!(s.admit(&modern(), &env(1309.0, 0.0, 4.5)).len() == 1);
        s.enqueue(small_job(), 1309.0, true);
        assert!(s.admit(&modern(), &env(1310.0, 0.0, 5.9)).is_empty());
        assert_eq!(
            s.queue.len(),
            2,
            "the big one and the last small one wait in order"
        );
        assert_eq!(s.queue[0].req.kind, Kind::Build);
    }

    /// The live queue of 2026-12-22: a run of 12 workers waits for memory (needs 4.8 GB, 4.3 GB is free), every job lined
    /// up long ago, and behind it stand database runs and lint runs that fit. They pass it for five minutes, then it is
    /// the next one that starts, whatever came in between.
    #[test]
    fn small_jobs_pass_a_first_job_that_waits_for_memory_in_an_old_queue_and_it_starts_after_its_five_minutes(
    ) {
        let cfg = owner();
        let mut s = Scheduler::new();
        let lint = || Request {
            ram_gb: Some(0.3),
            ..req(Kind::Lint)
        };
        s.enqueue(elastic(111), 0.0, true);
        assert_eq!(s.admit(&cfg, &env(0.0, 0.0, 9.1)).len(), 1);
        let big = s.enqueue(elastic(111), 1.0, true);
        for _ in 0..3 {
            s.enqueue(small_job(), 2.0, true);
        }
        s.enqueue(lint(), 2.0, true);
        // 9.1 GB is free and the young run has 4.8 GB of it promised: 4.3 GB. They waited 20 minutes already.
        s.running[0].granted_at = 1200.0;
        let passed = s.admit(&cfg, &env(1200.0, 0.0, 9.1));
        assert_eq!(passed.len(), 4, "all the small ones start: {passed:?}");
        assert_eq!(s.queue[0].ticket, big);
        assert!(
            s.queue[0].why.contains("needs 4.8 GB"),
            "{}",
            s.queue[0].why
        );
        // Small ones keep coming; at 1,500 s its time is over and only it may start.
        s.enqueue(lint(), 1499.0, true);
        assert_eq!(s.admit(&cfg, &env(1499.0, 0.0, 4.3)).len(), 1);
        s.enqueue(lint(), 1500.0, true);
        assert!(s.admit(&cfg, &env(1500.0, 0.0, 4.3)).is_empty());
        // The two lint runs keep their 0.3 GB each.
        let next = s.admit(&cfg, &env(1570.0, 0.0, 5.5));
        assert_eq!(next[0].0, big, "the memory that came free is for the first");
    }

    /// A big job that had its five minutes is still passed by quick ones, three at a time, and by nothing else.
    #[test]
    fn quick_jobs_pass_a_big_one_that_waits_three_at_a_time() {
        let quick = || Request {
            quick: true,
            ..small_job()
        };
        let mut s = queued(&[Kind::Tsc]);
        s.admit(&modern(), &env(900.0, 0.0, 100.0));
        s.enqueue(big_job(), 1000.0, true);
        s.enqueue(small_job(), 1000.0, true);
        for _ in 0..4 {
            s.enqueue(quick(), 1000.0, true);
        }
        s.queue[0].blocked_since = Some(1000.0);
        let granted = s.admit(&modern(), &env(1300.0, 0.0, 5.9));
        assert_eq!(granted.len(), 3, "three quick ones start");
        assert!(s.running[1..].iter().all(|r| r.req.quick));
        let left: Vec<bool> = s.queue.iter().map(|q| q.req.quick).collect();
        assert_eq!(left, [false, false, true], "the big one stays first");
        assert_eq!(s.queue[0].req.kind, Kind::Build);
    }

    /// A quick job that does not fit stands before the big one: the five minutes of the big one count all the same.
    #[test]
    fn a_quick_job_that_waits_first_does_not_stop_the_clock_of_the_big_one_behind_it() {
        let mut s = queued(&[Kind::Tsc]);
        s.admit(&modern(), &env(900.0, 0.0, 100.0));
        let quick = Request {
            quick: true,
            ram_gb: Some(2.0),
            ..req(Kind::Lint)
        };
        s.enqueue(quick, 1000.0, true);
        let big = s.enqueue(big_job(), 1001.0, true);
        s.enqueue(small_job(), 1002.0, true);
        assert_eq!(s.admit(&modern(), &env(1002.0, 0.0, 4.5)).len(), 1);
        s.enqueue(small_job(), 1303.0, true);
        assert!(s.admit(&modern(), &env(1303.0, 0.0, 4.5)).is_empty());
        let i = s.index(big).unwrap();
        assert_eq!(s.queue[i].blocked_since, Some(1002.0));
    }

    /// A gate waits for the whole PC: nothing starts behind it while it waits, whatever fits.
    #[test]
    fn a_waiting_gate_is_never_passed() {
        let mut s = queued(&[Kind::Jest]);
        s.admit(&modern(), &env(1000.0, 0.0, 100.0));
        s.enqueue(req(Kind::Gate), 1000.0, true);
        s.enqueue(small_job(), 1000.0, true);
        assert!(s.admit(&modern(), &env(1001.0, 0.0, 100.0)).is_empty());
        assert_eq!(s.queue.len(), 2);
    }

    /// Two elastic runs of many files; the queue and the load are up to the test.
    fn elastic(files: u32) -> Request {
        Request {
            elastic: true,
            suites: Some(files),
            ..req(Kind::Jest)
        }
    }

    fn wide() -> Config {
        Config {
            cpu_threshold: 100.0,
            ram_free_min_gb: 0.0,
            max_workers_per_job: 64,
            cores_reserved: 0,
            ..Config::round_limits()
        }
    }

    fn counts(s: &Scheduler) -> Vec<u32> {
        s.running.iter().map(|r| r.workers).collect()
    }

    #[test]
    fn a_run_that_started_small_grows_into_the_cores_that_come_free() {
        let cfg = wide();
        let mut s = Scheduler::new();
        s.enqueue(elastic(200), 1000.0, true);
        // Other programs keep 28 of the 32 cores busy: it starts with its 12 all the same.
        assert_eq!(s.admit(&cfg, &env(1000.0, 87.5, 28.0)), vec![(1, 12)]);
        s.workers(1, 200, 0);
        // They stopped: half of what the RAM carries at once, the rest when those workers show.
        s.rebalance(&cfg, &env(1010.0, 0.0, 28.0));
        assert_eq!(counts(&s), vec![31]);
        s.rebalance(&cfg, &env(1011.0, 0.0, 28.0));
        assert_eq!(counts(&s), vec![31], "not again at once");
        s.running[0].ram_gb = 13.8;
        s.rebalance(&cfg, &env(1020.0, 0.0, 20.0));
        assert_eq!(counts(&s), vec![32]);
        // 5 files left: it needs no more than 5, and only a waiting job takes the others from it.
        s.workers(1, 5, 0);
        s.enqueue(elastic(50), 1030.0, true);
        s.rebalance(&cfg, &env(1030.0, 0.0, 20.0));
        assert_eq!(counts(&s), vec![5]);
        assert_eq!(s.admit(&cfg, &env(1031.0, 0.0, 20.0)), vec![(2, 27)]);
    }

    #[test]
    fn a_waiting_job_gets_what_is_above_the_floor_and_two_runs_even_out() {
        let cfg = wide();
        let mut s = Scheduler::new();
        s.enqueue(elastic(200), 1000.0, true);
        assert_eq!(s.admit(&cfg, &env(1000.0, 0.0, 20.1)), vec![(1, 32)]);
        s.workers(1, 200, 0);
        s.enqueue(elastic(200), 1005.0, true);
        assert!(s.admit(&cfg, &env(1005.0, 0.0, 20.1)).is_empty());
        s.rebalance(&cfg, &env(1005.0, 0.0, 20.1));
        assert_eq!(counts(&s), vec![12]);
        assert_eq!(s.admit(&cfg, &env(1006.0, 0.0, 20.1)), vec![(2, 20)]);
        // Nothing waits: two runs of different size even out, although no core is free for the small one.
        s.workers(2, 200, 20);
        s.running.iter_mut().for_each(|r| r.used_cores = Some(16.0));
        s.rebalance(&cfg, &env(1040.0, 0.0, 20.1));
        assert_eq!(counts(&s), vec![12, 16]);
        // A run without the new runner keeps its count.
        s.running[0].workers = 30;
        s.running[1].files_left = None;
        s.enqueue(req(Kind::Jest), 1060.0, true);
        s.rebalance(&cfg, &env(1060.0, 0.0, 20.1));
        assert_eq!(counts(&s), vec![12, 16]);
    }

    #[test]
    fn short_of_ram_the_largest_run_gives_one_worker_back_at_a_time() {
        let cfg = wide();
        let mut s = Scheduler::new();
        s.enqueue(elastic(200), 1000.0, true);
        s.admit(&cfg, &env(1000.0, 0.0, 10.0));
        assert_eq!(counts(&s), vec![16], "(10 - 2) / 0.5");
        s.workers(1, 200, 0);
        s.rebalance(&cfg, &env(1020.0, 0.0, 0.8));
        assert_eq!(counts(&s), vec![15]);
        s.rebalance(&cfg, &env(1021.0, 0.0, 0.8));
        assert_eq!(
            counts(&s),
            vec![15],
            "that one needs time to end its test file"
        );
        s.workers(1, 200, 16);
        s.rebalance(&cfg, &env(1031.0, 0.0, 0.8));
        assert_eq!(counts(&s), vec![15], "it still ends that file");
        s.workers(1, 200, 15);
        s.rebalance(&cfg, &env(1031.0, 0.0, 0.8));
        assert_eq!(counts(&s), vec![14]);
        s.rebalance(&cfg, &env(1040.0, 0.0, 1.9));
        assert_eq!(counts(&s), vec![14], "no growth into the last 2 GB");
    }

    #[test]
    fn nothing_grows_into_the_cores_a_waiting_gate_needs_to_see_free_but_the_run_before_it_goes_on_fast(
    ) {
        let cfg = wide();
        let mut s = Scheduler::new();
        s.enqueue(elastic(200), 1000.0, true);
        s.admit(&cfg, &env(1000.0, 50.0, 28.0));
        s.workers(1, 200, 0);
        s.enqueue(req(Kind::Gate), 1001.0, true);
        s.rebalance(&cfg, &env(1010.0, 0.0, 28.0));
        assert_eq!(
            counts(&s),
            vec![32],
            "the gate starts when it is done, so sooner"
        );
        assert!(s.admit(&cfg, &env(1011.0, 0.0, 28.0)).is_empty());
    }

    /// The owner's limits: nothing kept free, 0.1 GB per worker, 64 workers per run; 30 usable cores, so 45 workers.
    fn owner() -> Config {
        Config {
            cpu_threshold: 100.0,
            ram_free_min_gb: 0.0,
            ram_per_worker_gb: 0.1,
            max_workers_per_job: 64,
            ..Config::round_limits()
        }
    }

    /// The workers `r` alone starts with while other programs keep 31 of the 32 cores busy (none is free for a job) and
    /// `ram_gb` is free.
    fn alone(cfg: &Config, r: Request, ram_gb: f32) -> Vec<u32> {
        let mut s = Scheduler::new();
        s.enqueue(r, 1000.0, true);
        workers(&mut s, cfg, &env(1000.0, 96.875, ram_gb))
    }

    #[test]
    fn e1_an_elastic_run_starts_with_12_workers_and_never_has_fewer_whatever_runs_or_waits() {
        let cfg = owner();
        assert_eq!(alone(&cfg, elastic(111), 40.0), [12]);
        assert_eq!(alone(&cfg, elastic(5), 40.0), [5], "no more than its files");
        for most in [8, 4] {
            let low = Config {
                max_workers_per_job: most,
                ..owner()
            };
            assert_eq!(alone(&low, elastic(111), 40.0), [most], "the setting");
        }
        let mut s = Scheduler::new();
        s.enqueue(elastic(111), 1000.0, true);
        s.enqueue(elastic(111), 1000.0, true);
        let busy = |now, ram| env(now, 96.875, ram);
        assert_eq!(workers(&mut s, &cfg, &busy(1000.0, 40.0)), [12, 12]);
        s.workers(1, 111, 12);
        s.workers(2, 111, 12);
        // Jobs wait and the RAM is nearly gone: still 12 each.
        s.enqueue(elastic(111), 1002.0, true);
        assert!(workers(&mut s, &cfg, &busy(1002.0, 1.0)).is_empty());
        s.rebalance(&cfg, &busy(1002.0, 0.2));
        assert_eq!(counts(&s), vec![12, 12]);
        // With fewer files left it keeps no more than those.
        s.workers(1, 5, 12);
        s.rebalance(&cfg, &busy(1020.0, 5.0));
        assert_eq!(counts(&s), vec![5, 12]);
        // The CPU limit holds it as before, and the starvation grant is its floor, not 2.
        let limit = Config {
            cpu_threshold: 50.0,
            ..owner()
        };
        let mut s = Scheduler::new();
        s.enqueue(elastic(111), 1000.0, true);
        assert!(workers(&mut s, &limit, &busy(1000.0, 40.0)).is_empty());
        assert_eq!(s.queue[0].why, "CPU is at 97 %; new jobs wait from 50 %.");
        assert_eq!(workers(&mut s, &limit, &busy(1120.0, 40.0)), [12]);
    }

    #[test]
    fn e2_an_elastic_database_run_starts_with_8_workers_and_never_has_fewer() {
        let cfg = owner();
        let rdb = |files| Request {
            rdb: true,
            ..elastic(files)
        };
        assert_eq!(alone(&cfg, rdb(111), 40.0), [8]);
        assert_eq!(alone(&cfg, rdb(3), 40.0), [3]);
        let mut s = Scheduler::new();
        s.enqueue(rdb(111), 1000.0, true);
        s.admit(&cfg, &env(1000.0, 0.0, 40.0));
        s.workers(1, 111, 8);
        s.enqueue(elastic(111), 1001.0, true);
        s.rebalance(&cfg, &env(1001.0, 0.0, 0.2));
        assert_eq!(counts(&s), vec![8]);
    }

    #[test]
    fn e3_without_the_ram_of_its_floor_a_run_waits_and_a_small_job_passes_for_five_minutes() {
        let cfg = owner();
        let mut s = Scheduler::new();
        s.enqueue(elastic(111), 1000.0, true);
        s.admit(&cfg, &env(1000.0, 0.0, 8.0));
        s.enqueue(elastic(111), 1000.0, true);
        s.enqueue(small_job(), 1000.0, true);
        // The first run has 4.8 of the 8 GB reserved.
        let granted = s.admit(&cfg, &env(1001.0, 0.0, 8.0));
        assert_eq!(granted.len(), 1, "the one-file run starts: {granted:?}");
        assert_eq!(s.running[1].req.suites, Some(1));
        assert_eq!(
            s.queue[0].why,
            "Waits for memory: needs 4.8 GB. 8.0 GB is free, but 4.9 GB of it is reserved for running jobs that do not use it yet."
        );
        s.enqueue(small_job(), 1100.0, true);
        assert_eq!(s.admit(&cfg, &env(1300.0, 0.0, 3.2)).len(), 1);
        s.enqueue(small_job(), 1300.0, true);
        assert!(s.admit(&cfg, &env(1301.0, 0.0, 3.2)).is_empty());
        assert_eq!(s.queue.len(), 2, "nothing passes it after five minutes");
    }

    #[test]
    fn e4_with_no_other_job_a_run_starts_with_what_the_ram_carries_and_at_least_2() {
        let cfg = owner();
        assert_eq!(alone(&cfg, elastic(111), 3.2), [8]);
        assert_eq!(alone(&cfg, elastic(111), 0.3), [2]);
        assert_eq!(alone(&cfg, elastic(111), -1.0), [2]);
        // It gets the rest of its floor as soon as the RAM is there, whatever the cores.
        let mut s = Scheduler::new();
        s.enqueue(elastic(111), 1000.0, true);
        s.admit(&cfg, &env(1000.0, 96.875, 3.2));
        s.workers(1, 111, 8);
        s.rebalance(&cfg, &env(1100.0, 96.875, 1.5));
        assert_eq!(counts(&s), vec![11], "as far as the RAM carries");
        s.rebalance(&cfg, &env(1110.0, 96.875, 40.0));
        assert_eq!(counts(&s), vec![12]);
    }

    #[test]
    fn e5_a_run_grows_above_its_floor_and_only_that_part_is_taken_back() {
        let cfg = owner();
        let mut s = Scheduler::new();
        s.enqueue(elastic(200), 1000.0, true);
        assert_eq!(s.admit(&cfg, &env(1000.0, 0.0, 28.0)), vec![(1, 30)]);
        s.workers(1, 200, 30);
        s.enqueue(elastic(200), 1001.0, true);
        assert!(s.admit(&cfg, &env(1001.0, 0.0, 16.0)).is_empty());
        s.rebalance(&cfg, &env(1001.0, 0.0, 16.0));
        assert_eq!(counts(&s), vec![12]);
        assert_eq!(s.admit(&cfg, &env(1002.0, 0.0, 13.4)), vec![(2, 13)]);
        // Short of RAM: the one above its floor gives that back, then nobody gives anything.
        s.workers(1, 200, 12);
        s.workers(2, 200, 13);
        s.rebalance(&cfg, &env(1020.0, 0.0, 0.2));
        assert_eq!(counts(&s), vec![12, 12]);
        s.workers(2, 200, 12);
        s.rebalance(&cfg, &env(1040.0, 0.0, 0.2));
        assert_eq!(counts(&s), vec![12, 12]);
        // Cores and RAM are free again: both grow.
        s.running.iter_mut().for_each(|r| r.used_cores = Some(4.0));
        s.rebalance(&cfg, &env(1100.0, 0.0, 28.0));
        assert!(counts(&s).iter().all(|&w| w > 12), "{:?}", counts(&s));
    }

    #[test]
    fn e6_a_run_starts_while_all_workers_stay_at_one_and_a_half_times_the_usable_cores() {
        let twelve = Config {
            max_workers_per_job: 12,
            ..owner()
        };
        let mut s = Scheduler::new();
        for _ in 0..4 {
            s.enqueue(elastic(111), 1000.0, true);
        }
        // The young runs reserve every core for the third; 36 of the 45 workers are taken.
        assert_eq!(
            workers(&mut s, &twelve, &env(1000.0, 0.0, 100.0)),
            [12, 12, 12]
        );
        assert_eq!(
            s.queue[0].why,
            "Waits for room: 36 workers run and this run needs 12; 45 is the most."
        );
        // 4 cores, 2 of them for the owner: a run alone starts with its floor all the same.
        let mut s = Scheduler::new();
        s.enqueue(elastic(111), 1000.0, true);
        s.enqueue(elastic(111), 1000.0, true);
        let small = Env {
            cores: 4,
            ..env(1000.0, 0.0, 100.0)
        };
        assert_eq!(workers(&mut s, &twelve, &small), [12]);
        assert!(s.queue[0].why.starts_with("Waits for room"));
    }

    #[test]
    fn e8_lint_type_check_and_build_reserve_what_they_used_the_last_times() {
        let cfg = owner();
        let lint = |ram_gb| Request {
            ram_gb,
            ..req(Kind::Lint)
        };
        // Never measured: 3 GB.
        let mut s = Scheduler::new();
        s.enqueue(lint(None), 1000.0, true);
        s.enqueue(lint(None), 1000.0, true);
        assert_eq!(s.admit(&cfg, &env(1000.0, 0.0, 5.0)).len(), 1);
        assert_eq!(
            s.queue[0].why,
            "Waits for memory: needs 3.0 GB. 5.0 GB is free, but 3.0 GB of it is reserved for running jobs that do not use it yet."
        );
        let mut s = Scheduler::new();
        s.enqueue(lint(Some(11.7)), 1000.0, true);
        s.admit(&cfg, &env(1000.0, 0.0, 13.0));
        s.enqueue(lint(Some(11.7)), 1000.0, true);
        assert!(s.admit(&cfg, &env(1001.0, 0.0, 13.0)).is_empty());
        assert_eq!(
            s.queue[0].why,
            "Waits for memory: needs 11.7 GB. 13.0 GB is free, but 11.7 GB of it is reserved for running jobs that do not use it yet."
        );
        // A measured peak stays reserved while the job runs, not only for its first minute.
        s.running[0].ram_gb = 4.0;
        assert!(s.admit(&cfg, &env(1300.0, 0.0, 9.0)).is_empty());
        assert_eq!(
            s.queue[0].why,
            "Waits for memory: needs 11.7 GB, 1.3 GB is free."
        );
        // With no job of ours running nothing would free it: it starts.
        let first = s.running[0].ticket;
        s.release(first, Some(0), 1301.0);
        assert_eq!(s.admit(&cfg, &env(1301.0, 0.0, 2.0)).len(), 1);
    }

    #[test]
    fn e9_a_run_with_its_own_count_or_one_file_and_a_gate_are_admitted_as_before() {
        let cfg = owner();
        // No core is free: a caller that named its workers waits for 2, and gets the 4 that come free, as before.
        let named = Request {
            max_workers: Some(16),
            suites: Some(111),
            ..req(Kind::Jest)
        };
        assert!(alone(&cfg, named.clone(), 40.0).is_empty(), "2 free cores");
        let mut s = Scheduler::new();
        s.enqueue(named, 1000.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1000.0, 81.25, 40.0)), [4]);
        // One file has no floor: it waits for its core.
        assert!(alone(&cfg, elastic(1), 40.0).is_empty());
        let mut s = queued(&[Kind::Jest]);
        s.admit(&cfg, &env(1000.0, 0.0, 40.0));
        s.paused = true;
        s.enqueue(elastic(111), 1000.0, true);
        assert!(s.admit(&cfg, &env(1001.0, 0.0, 40.0)).is_empty());
        assert_eq!(s.queue[0].why, "The queue is paused.");
    }

    fn of_team(team: &str, req: Request) -> Request {
        Request {
            team: team.into(),
            ..req
        }
    }

    fn script(team: &str) -> Request {
        of_team(team, req(Kind::Script))
    }

    fn req_of(team: &str, kind: Kind) -> Request {
        of_team(team, req(kind))
    }

    /// A PC on which nothing fits, to look at the order only.
    fn full(now: Secs) -> Env {
        env(now, 100.0, 0.0)
    }

    fn order(s: &Scheduler) -> Vec<Ticket> {
        s.queue.iter().map(|q| q.ticket).collect()
    }

    #[test]
    fn e1_an_unmeasured_script_reserves_1_gb_and_a_build_3() {
        let mut s = Scheduler::new();
        for _ in 0..5 {
            s.enqueue(script("a"), 1000.0, true);
        }
        // 3 GB above the reserve of 3: three scripts, where one build would fit.
        let c = modern();
        assert_eq!(s.admit(&c, &env(1000.0, 0.0, 6.2)).len(), 3);
        // Young ones reserve 2 cores each, not their 8 workers.
        assert_eq!(s.capacity(&c, &env(1001.0, 0.0, 6.2)).cores_jobs, 6.0);
        let mut s = queued(&[Kind::Build; 2]);
        assert_eq!(s.admit(&c, &env(1000.0, 0.0, 6.2)).len(), 1);
        // A measured one reserves what it used.
        let mut s = Scheduler::new();
        for _ in 0..3 {
            let ram_gb = Some(1.6);
            s.enqueue(
                Request {
                    ram_gb,
                    ..script("a")
                },
                1000.0,
                true,
            );
        }
        assert_eq!(s.admit(&c, &env(1000.0, 0.0, 6.4)).len(), 2);
    }

    #[test]
    fn e2_an_idle_job_gives_its_cores_ram_and_place_to_others_until_it_works_again() {
        let mut s = Scheduler::new();
        let ram_gb = Some(4.0);
        let holder = Request {
            ram_gb,
            ..script("a")
        };
        s.enqueue(holder, 1000.0, true);
        s.admit(&modern(), &env(1000.0, 0.0, 10.0));
        (s.running[0].ram_gb, s.running[0].used_cores) = (0.2, Some(0.1));
        s.enqueue(script("b"), 1200.0, true);
        s.queue[0].req.ram_gb = Some(4.0);
        let now = env(1200.0, 0.0, 9.8);
        assert!(s.admit(&modern(), &now).is_empty(), "3.8 GB are promised");
        s.running[0].idle = true;
        let free = s.capacity(&modern(), &now);
        assert_eq!(
            (free.jobs, free.ram_promised_gb, free.cores_jobs),
            (0, 0.0, 0.1)
        );
        assert_eq!(s.admit(&modern(), &now).len(), 1);
        assert_eq!(s.running.len(), 2, "it is not ended");
        s.running[0].idle = false;
        assert_eq!(s.capacity(&modern(), &now).jobs, 2);
    }

    #[test]
    fn e2_a_gate_still_waits_for_an_idle_job() {
        let mut s = queued(&[Kind::Script]);
        s.admit(&modern(), &env(1000.0, 0.0, 30.0));
        s.running[0].idle = true;
        s.enqueue(req(Kind::Gate), 1200.0, true);
        assert!(s.admit(&modern(), &env(1200.0, 0.0, 30.0)).is_empty());
    }

    /// Tickets 1 a, 2 b, 3 c, 4 a, 5 b, 6 a, one second after another.
    fn three_teams() -> Scheduler {
        let mut s = Scheduler::new();
        for (i, team) in ["a", "b", "c", "a", "b", "a"].into_iter().enumerate() {
            s.enqueue(script(team), 1000.0 + i as f64, true);
        }
        s
    }

    /// Starts one job: the first in line, when only one fits.
    fn start_one(s: &mut Scheduler, now: Secs) -> Ticket {
        s.running.clear();
        let started = s.admit(&modern(), &env(now, 0.0, 4.2));
        assert_eq!(started.len(), 1, "{started:?}");
        started[0].0
    }

    #[test]
    fn when_a_job_of_a_team_starts_the_others_it_has_waiting_come_next() {
        let mut s = three_teams();
        s.admit(&modern(), &full(1006.0));
        assert_eq!(order(&s), [1, 2, 3, 4, 5, 6], "first come, first served");
        assert_eq!(start_one(&mut s, 1006.0), 1);
        // a sends another one while its set runs: it is part of the next set and waits behind b and c.
        s.enqueue(script("a"), 1007.0, true);
        s.admit(&modern(), &full(1008.0));
        assert_eq!(order(&s), [4, 6, 2, 3, 5, 7]);
        let rest: Vec<_> = (0..6)
            .map(|i| start_one(&mut s, 1009.0 + i as f64))
            .collect();
        assert_eq!(rest, [4, 6, 2, 5, 3, 7]);
    }

    #[test]
    fn priority_goes_before_the_set_that_started_and_the_set_that_started_first_before_the_second()
    {
        let mut s = three_teams();
        assert_eq!(start_one(&mut s, 1006.0), 1);
        // A job of b fills in beside it, so b's set starts too, behind the one of a.
        let i = s.index(2).unwrap();
        let b = s.queue.remove(i);
        s.start_set(&b);
        let urgent = Request {
            priority: 5,
            ..script("c")
        };
        let urgent = s.enqueue(urgent, 1007.0, true);
        s.admit(&modern(), &full(1008.0));
        assert_eq!(order(&s), [urgent, 4, 6, 5, 3]);
    }

    #[test]
    fn a_job_that_only_reservations_hold_says_how_much_is_reserved_and_free() {
        let cfg = Config {
            ram_free_min_gb: 0.0,
            ..Config::default()
        };
        let mut s = Scheduler::new();
        let env = Env {
            now: 0.0,
            ram_free_gb: 10.5,
            cores: 32,
            ..Default::default()
        };
        let script = |gb| Request {
            ram_gb: Some(gb),
            ..req(Kind::Script)
        };
        s.enqueue(script(7.0), 0.0, true);
        s.enqueue(script(4.8), 0.0, true);
        assert_eq!(s.admit(&cfg, &env).len(), 1);
        assert_eq!(
            s.queue[0].why,
            "Waits for memory: needs 4.8 GB. 10.5 GB is free, but 7.0 GB of it is reserved for running jobs that do not use it yet."
        );
    }

    /// The set of a cannot start for memory: the others fill the PC, and a's job keeps the first place.
    #[test]
    fn a_job_of_the_set_that_does_not_fit_leaves_no_core_idle() {
        let mut s = Scheduler::new();
        s.enqueue(script("a"), 1000.0, true);
        let big = s.enqueue(req_of("a", Kind::Build), 1000.0, true);
        for team in ["b", "c"] {
            s.enqueue(script(team), 1001.0, true);
        }
        // 3 GB above the reserve: a's script takes 1, its build needs 3, the scripts of b and c fit.
        let started = s.admit(&modern(), &env(1002.0, 0.0, 6.2));
        let started: Vec<_> = started.iter().map(|g| g.0).collect();
        assert_eq!(started, [1, 3, 4]);
        assert_eq!(order(&s), [big]);
    }

    #[test]
    fn e5_a_job_that_waited_a_quarter_goes_before_a_newer_one_of_priority_5() {
        let mut s = Scheduler::new();
        s.paused = true;
        s.enqueue(script("low"), 1000.0, true);
        for i in 0..3 {
            let high = Request {
                priority: 5,
                ..script("high")
            };
            s.enqueue(high, 1100.0 + f64::from(i), true);
        }
        s.admit(&modern(), &full(1000.0 + RISE_SECS - 1.0));
        assert_eq!(order(&s), [2, 3, 4, 1]);
        s.admit(&modern(), &full(1000.0 + RISE_SECS));
        assert_eq!(order(&s), [1, 2, 3, 4]);
        // Not before a gate.
        let gate = s.enqueue(req(Kind::Gate), 3000.0, true);
        s.admit(&modern(), &full(3000.0));
        assert_eq!(s.queue[0].ticket, gate);
    }

    /// One team keeps sending; the single job of another, and each job of its own, still gets its turn.
    #[test]
    fn e5_nobody_starves_under_a_stream_of_important_jobs() {
        let mut s = Scheduler::new();
        let low = s.enqueue(script("low"), 0.0, true);
        let priority = 9;
        let mut low_at = None;
        let mut now = 0.0;
        while now < 8.0 * RISE_SECS && low_at.is_none() {
            for _ in 0..2 {
                s.enqueue(
                    Request {
                        priority,
                        ..script("high")
                    },
                    now,
                    true,
                );
            }
            // One place, half of what is sent: each job runs 30 seconds.
            s.running.clear();
            for (t, _) in s.admit(&modern(), &env(now, 0.0, 4.5)) {
                if t == low {
                    low_at = Some(now);
                }
            }
            now += 30.0;
        }
        assert!(
            low_at.is_some_and(|t| t <= 4.0 * RISE_SECS + 30.0),
            "{low_at:?}"
        );
    }

    /// a's big job is first and waits for RAM; the other jobs of its team that run do not cost it that place.
    #[test]
    fn e7_a_big_job_that_waits_at_the_head_keeps_its_place_until_it_starts() {
        let mut s = Scheduler::new();
        s.enqueue(script("a"), 1000.0, true);
        s.admit(&modern(), &env(1000.0, 0.0, 5.0));
        let big = Request {
            ram_gb: Some(4.0),
            ..script("a")
        };
        let big = s.enqueue(big, 1001.0, true);
        // Nobody else waits, so it is the head.
        s.admit(&modern(), &env(1130.0, 0.0, 5.0));
        // Its five minutes at the head are over.
        for i in 0..4 {
            let team = format!("new{i}");
            s.enqueue(script(&team), 1430.0, true);
        }
        assert!(s.admit(&modern(), &env(1430.0, 0.0, 5.0)).is_empty());
        assert_eq!(s.queue[0].ticket, big);
        // A higher priority still goes first.
        let high = Request {
            priority: 5,
            ..script("c")
        };
        let high = s.enqueue(high, 1431.0, true);
        assert_eq!(s.admit(&modern(), &env(1431.0, 0.0, 5.0))[0].0, high);
        let grants = s.admit(&modern(), &env(1500.0, 0.0, 9.5));
        assert_eq!(grants[0].0, big);
    }

    /// The run is requeued for low RAM while its team has a low priority; a stream of others does not push it back.
    #[test]
    fn a_requeued_job_stays_at_the_head_whatever_comes_after_it() {
        let mut s = Scheduler::new();
        s.enqueue(script("a"), 1000.0, true);
        let back = Request {
            requeue_of: Some(99),
            priority: -1,
            ..script("hunt")
        };
        let back = s.enqueue(back, 1001.0, true);
        for i in 0..5 {
            let priority = i;
            let now = 1002.0 + f64::from(i);
            s.enqueue(
                Request {
                    priority,
                    ..script("b")
                },
                now,
                true,
            );
            s.admit(&modern(), &full(now));
            assert_eq!(s.queue[0].ticket, back);
        }
    }

    #[test]
    fn e2_an_idle_job_that_holds_ram_does_not_switch_the_ram_check_off() {
        let mut s = queued(&[Kind::Script]);
        s.admit(&modern(), &env(1000.0, 0.0, 30.0));
        (s.running[0].idle, s.running[0].ram_gb) = (true, 4.0);
        s.enqueue(req(Kind::Build), 1200.0, true);
        let tight = env(1200.0, 0.0, 5.0);
        assert!(
            s.admit(&modern(), &tight).is_empty(),
            "3 GB do not fit in 2"
        );
        s.running[0].ram_gb = 0.1;
        assert_eq!(
            s.admit(&modern(), &tight).len(),
            1,
            "waiting would free nothing"
        );
    }

    #[test]
    fn a_job_moved_by_hand_keeps_its_place_and_moves_up_as_others_start() {
        let mut s = Scheduler::new();
        for team in ["a", "a", "b", "c"] {
            s.enqueue(script(team), 1000.0, true);
        }
        s.admit(&modern(), &full(1000.0));
        assert_eq!(order(&s), [1, 2, 3, 4]);
        assert!(s.move_ticket(3, true));
        s.admit(&modern(), &full(1001.0));
        assert_eq!(order(&s), [1, 3, 2, 4]);
        s.queue.remove(0);
        s.admit(&modern(), &full(1002.0));
        assert_eq!(order(&s), [3, 2, 4]);
    }

    fn gpu_job() -> Request {
        Request {
            gpu: true,
            ..req(Kind::Build)
        }
    }

    fn with_card(now: Secs, load: f32, used_gb: f32) -> Env {
        Env {
            card: Some(Card {
                load,
                used_gb,
                total_gb: 10.0,
            }),
            ..env(now, 10.0, 24.0)
        }
    }

    #[test]
    fn jobs_on_the_graphics_card_take_turns_and_a_job_without_it_runs_beside() {
        let (mut cfg, mut s) = (cfg(), Scheduler::new());
        let first = s.enqueue(gpu_job(), 1000.0, true);
        let second = s.enqueue(gpu_job(), 1000.0, true);
        let plain = s.enqueue(req(Kind::Build), 1000.0, true);
        let granted: Vec<Ticket> = s
            .admit(&cfg, &with_card(1000.0, 3.0, 1.0))
            .iter()
            .map(|g| g.0)
            .collect();
        assert_eq!(granted, [first, plain]);
        assert_eq!(
            s.queue[0].why,
            format!("Waits for the graphics card: #{first} (test) holds it.")
        );
        s.release(first, Some(0), 1010.0);
        assert_eq!(s.admit(&cfg, &with_card(1010.0, 3.0, 1.0))[0].0, second);
        // The setting: two at once.
        cfg.gpu_jobs = 2;
        s.enqueue(gpu_job(), 1011.0, true);
        assert_eq!(s.admit(&cfg, &with_card(1011.0, 100.0, 1.0)).len(), 1);
    }

    #[test]
    fn where_no_card_can_be_read_a_card_job_is_a_job_like_any() {
        let mut s = Scheduler::new();
        s.enqueue(gpu_job(), 1000.0, true);
        s.enqueue(gpu_job(), 1000.0, true);
        assert_eq!(s.admit(&cfg(), &env(1000.0, 10.0, 24.0)).len(), 2);
    }

    #[test]
    fn until_nvidia_smi_has_answered_a_card_job_waits_and_a_job_without_it_does_not() {
        let (cfg, mut s) = (cfg(), Scheduler::new());
        let card = s.enqueue(gpu_job(), 1000.0, true);
        let plain = s.enqueue(req(Kind::Build), 1000.0, true);
        let asking = Env {
            card_asking: true,
            ..env(1000.0, 10.0, 24.0)
        };
        let granted: Vec<Ticket> = s.admit(&cfg, &asking).iter().map(|g| g.0).collect();
        assert_eq!(granted, [plain]);
        assert_eq!(
            s.queue[0].why,
            "Waits for the graphics card: nvidia-smi has not answered yet."
        );
        assert_eq!(
            s.queue[0].card_full_since, None,
            "the 10 minutes count only for a full card"
        );
        // It ended without a reading: there is no card.
        assert_eq!(s.admit(&cfg, &env(1001.0, 10.0, 24.0))[0].0, card);
    }

    #[test]
    fn a_full_card_is_waited_for_with_the_reason_and_not_for_ever() {
        let (cfg, mut s) = (cfg(), Scheduler::new());
        s.enqueue(gpu_job(), 1000.0, true);
        assert!(s.admit(&cfg, &with_card(1000.0, 97.0, 9.1)).is_empty());
        assert_eq!(
            s.queue[0].why,
            "Waits for the graphics card: other programs fill it (97 % busy, 9.1 of 10.0 GB of its memory used); \
             it starts anyway in 10 min."
        );
        assert!(s.admit(&cfg, &with_card(1599.0, 97.0, 9.1)).is_empty());
        assert!(s.queue[0].why.ends_with("in 1 min."), "{}", s.queue[0].why);
        assert_eq!(s.admit(&cfg, &with_card(1600.0, 97.0, 9.1)).len(), 1);
        // A card that gets free ends the wait at once.
        let mut s = Scheduler::new();
        s.enqueue(gpu_job(), 1000.0, true);
        assert!(s.admit(&cfg, &with_card(1000.0, 95.0, 1.0)).is_empty());
        assert_eq!(s.admit(&cfg, &with_card(1001.0, 5.0, 1.0)).len(), 1);
    }

    #[test]
    fn a_card_job_from_outside_holds_the_graphics_card() {
        let (cfg, mut s) = (cfg(), Scheduler::new());
        s.enqueue(gpu_job(), 1000.0, true);
        let held = Env {
            cards_outside: 1,
            ..with_card(1000.0, 100.0, 1.0)
        };
        assert!(s.admit(&cfg, &held).is_empty());
        assert_eq!(
            s.queue[0].why,
            "Waits for the graphics card: a job outside Slipway's queue holds it."
        );
        assert_eq!(s.admit(&cfg, &with_card(1001.0, 3.0, 1.0)).len(), 1);
    }

    #[test]
    fn a_run_gives_no_workers_back_for_a_job_that_waits_for_the_graphics_card() {
        let (cfg, mut s) = (wide(), Scheduler::new());
        s.enqueue(elastic(40), 1000.0, true);
        let t = s.admit(&cfg, &with_card(1000.0, 3.0, 9.5))[0].0;
        s.workers(t, 40, 0);
        s.enqueue(gpu_job(), 1001.0, true);
        s.admit(&cfg, &with_card(1001.0, 3.0, 9.5));
        let before = counts(&s);
        s.rebalance(&cfg, &with_card(1100.0, 3.0, 9.5));
        assert!(counts(&s)[0] >= before[0], "{before:?} -> {:?}", counts(&s));
    }

    fn cargo() -> Request {
        Request {
            command: "bash /c/Users/x/.claude/gate/heavy.sh cargo test".into(),
            ..req(Kind::Build)
        }
    }

    /// The numbers of the cargo tests are written for 1 GB kept free.
    fn cargo_cfg() -> Config {
        Config {
            ram_free_min_gb: 1.0,
            ..Config::default()
        }
    }

    /// The threads `job` starts with alone on a PC of 32 threads and 32 GB where other programs keep `busy` cores.
    fn lone(job: Request, busy: f32, ram_free_gb: f32) -> u32 {
        let mut s = Scheduler::new();
        s.enqueue(job, 1000.0, true);
        let at = env(1000.0, busy / 32.0 * 100.0, ram_free_gb);
        s.admit(&cargo_cfg(), &at)[0].1
    }

    #[test]
    fn e1_a_cargo_job_on_an_idle_pc_gets_the_threads_that_the_free_ram_and_cores_carry() {
        // 1 GB kept free. 16 GB for the 8 threads of before, 3 for each thread more.
        assert_eq!(lone(cargo(), 0.0, 25.0), 10);
        assert_eq!(lone(cargo(), 0.0, 29.0), 12);
        assert_eq!(lone(cargo(), 22.0, 29.0), 9, "no more than the free cores");
        assert_eq!(lone(cargo(), 0.0, 200.0), 31, "every core but the owner's");
    }

    #[test]
    fn e3_a_cargo_job_gets_fewer_extra_threads_with_less_ram_down_to_the_grant_of_before() {
        assert_eq!(lone(cargo(), 0.0, 23.0), 10);
        assert_eq!(lone(cargo(), 0.0, 22.0), 9);
        assert_eq!(lone(cargo(), 0.0, 20.0), 9);
        assert_eq!(lone(cargo(), 0.0, 19.0), 8);
        assert_eq!(lone(cargo(), 0.0, 6.0), 8);
        assert_eq!(lone(cargo(), 27.0, 6.0), 4, "the free cores, as before");
        let heavy = Request {
            ram_gb: Some(20.9),
            ..cargo()
        };
        assert_eq!(lone(heavy, 0.0, 28.0), 10, "it was measured to need more");
    }

    #[test]
    fn e2_the_extra_threads_reserve_no_ram() {
        // As any build: 3 GB for a minute when it was never measured, its measured peak as long as it runs.
        for (peak, young, old) in [(None, 3.0, 0.0), (Some(11.0), 11.0, 11.0)] {
            let (cfg, mut s) = (cargo_cfg(), Scheduler::new());
            let job = Request {
                ram_gb: peak,
                ..cargo()
            };
            s.enqueue(job, 1000.0, true);
            assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, 31.0)), [12]);
            for (now, want) in [(1001.0, young), (1600.0, old)] {
                let free = s.capacity(&cfg, &env(now, 0.0, 31.0));
                assert_eq!(free.ram_promised_gb, want, "{peak:?} at {now}");
            }
        }
    }

    #[test]
    fn e2_a_job_that_comes_later_starts_as_beside_a_cargo_job_with_8_threads() {
        let peak = |job: Request, gb: f32| Request {
            ram_gb: Some(gb),
            ..job
        };
        let npm = Request {
            command: "heavy.sh npm run build".into(),
            ..req(Kind::Build)
        };
        // Free RAM at the first grant, its threads, and the job that comes when it uses 6 of its 11 GB.
        for (free, threads, later, want) in [
            (28.0, 11, peak(cargo(), 11.0), 8),
            (31.0, 12, peak(req(Kind::Tsc), 6.0), 1),
            (31.0, 12, peak(npm, 8.0), 8),
        ] {
            let (cfg, mut s) = (cargo_cfg(), Scheduler::new());
            s.enqueue(peak(cargo(), 11.0), 1000.0, true);
            assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, free)), [threads]);
            s.running[0].ram_gb = 6.0;
            s.enqueue(later, 1120.0, true);
            let now = env(1120.0, 0.0, free - 6.0);
            assert_eq!(workers(&mut s, &cfg, &now), [want], "{free} GB free");
        }
    }

    #[test]
    fn e2_a_cargo_job_gets_no_extra_thread_while_a_build_or_a_script_works() {
        for (kind, command) in [
            (Kind::Script, "heavy.sh bash verify.sh 73 test"),
            (Kind::Build, "heavy.sh npm run build"),
        ] {
            let (cfg, mut s) = (Config::default(), Scheduler::new());
            let other = Request {
                command: command.into(),
                ..req(kind)
            };
            s.enqueue(other, 1000.0, true);
            workers(&mut s, &cfg, &env(1000.0, 0.0, 200.0));
            s.enqueue(cargo(), 1005.0, true);
            let now = env(1005.0, 0.0, 200.0);
            assert_eq!(workers(&mut s, &cfg, &now), [8], "beside {command}");
        }
    }

    #[test]
    fn e2_a_cargo_job_gets_no_extra_thread_while_a_job_waits() {
        let mut s = Scheduler::new();
        s.enqueue(cargo(), 1000.0, true);
        s.enqueue(req(Kind::Lint), 1000.0, true);
        let cfg = Config::default();
        assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, 200.0))[0], 8);
    }

    #[test]
    fn e2_a_job_that_comes_later_finds_the_cores_it_found_before() {
        let (cfg, mut s) = (Config::default(), Scheduler::new());
        s.enqueue(cargo(), 1000.0, true);
        let first = env(1000.0, 21.0 / 32.0 * 100.0, 31.0);
        assert_eq!(workers(&mut s, &cfg, &first), [10]);
        s.running[0].used_cores = Some(10.0);
        s.enqueue(req(Kind::Lint), 1030.0, true);
        let later = Env {
            jobs_avg: 10.0,
            named_cores: 21.0,
            ..env(1030.0, 31.0 / 32.0 * 100.0, 31.0)
        };
        // 31 cores less 21 of other programs and the 8 of the cargo job: 2, its 2 more are lent.
        assert_eq!(workers(&mut s, &cfg, &later), [2]);
    }

    #[test]
    fn e2_lent_threads_that_fill_the_processor_hold_no_new_job() {
        let (cfg, mut s) = (Config::default(), Scheduler::new());
        s.enqueue(cargo(), 1000.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, 200.0)), [31]);
        s.running[0].used_cores = Some(31.0);
        s.enqueue(req(Kind::Lint), 1030.0, true);
        let full = Env {
            jobs_avg: 31.0,
            named_cores: 0.0,
            ..env(1030.0, 100.0, 200.0)
        };
        assert_eq!(workers(&mut s, &cfg, &full), [8]);
    }

    #[test]
    fn e2_a_cargo_job_gets_no_extra_thread_while_another_cargo_job_works() {
        let (cfg, mut s) = (Config::default(), Scheduler::new());
        s.enqueue(cargo(), 1000.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, 200.0)), [31]);
        s.enqueue(cargo(), 1001.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1001.0, 0.0, 200.0)), [8]);
        // Beside a job that is none, it does.
        let (mut s, lint) = (Scheduler::new(), req(Kind::Lint));
        s.enqueue(lint, 1000.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, 200.0)), [8]);
        s.enqueue(cargo(), 1001.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1001.0, 0.0, 200.0)), [23]);
    }

    #[test]
    fn e2_lent_threads_hold_back_no_test_run() {
        let (cfg, mut s) = (Config::default(), Scheduler::new());
        s.enqueue(cargo(), 1000.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1000.0, 0.0, 200.0)), [31]);
        s.enqueue(elastic(40), 1001.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1001.0, 0.0, 200.0)), [23]);
        // 8 of the cargo job, 23 and the floor of 12 are at most 1.5 workers a core.
        s.enqueue(elastic(40), 1002.0, true);
        assert_eq!(workers(&mut s, &cfg, &env(1002.0, 0.0, 200.0)), [12]);
    }

    #[test]
    fn e4_every_other_job_is_granted_as_before() {
        let job = |kind, command: &str| Request {
            command: command.into(),
            ..req(kind)
        };
        for (job, want) in [
            (job(Kind::Build, "heavy.sh npm run build"), 8),
            (job(Kind::Script, "heavy.sh bash verify.sh"), 8),
            (job(Kind::Lint, "eslint ."), 8),
            (job(Kind::Tsc, "tsc --noEmit"), 1),
            (job(Kind::Jest, "jt.sh --rdb"), 8),
            (job(Kind::Build, "heavy.sh cargo build -j 4"), 8),
            (job(Kind::Build, "heavy.sh cargo fmt --check"), 8),
            (
                job(Kind::Build, "heavy.sh cd /d/src/cargo && npm run build"),
                8,
            ),
            (
                Request {
                    max_workers: Some(4),
                    ..cargo()
                },
                4,
            ),
        ] {
            let command = job.command.clone();
            assert_eq!(lone(job, 0.0, 200.0), want, "{command}");
        }
    }
}
