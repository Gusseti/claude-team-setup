//! Broker-side safety guards, run from the 1 s tick so they work while the window is hidden.
//! - Stall guard: a running job that used almost no CPU and whose log did not grow for `stall_minutes` is marked
//!   stalled (in `/status` and the UI) and toasted once. A job that only waits in its shells (a lane wait) never is.
//!   The same pass reads the jest logs into `Core::progress`.
//! - RAM guard: when free RAM stays under `ram_kill_free_gb` for `RAM_LOW_SECS`, the newest job whose client can rerun it
//!   (`requeue_ok`) is stopped and lines up at the head; see docs/PHASE2.md "RAM requeue". A gate and a job that could
//!   not start again are never stopped (owner 2026-12-22). At most one stop per minute.
use crate::notify;
use crate::progress::{JobProgress, Tracker};
use crate::scheduler::{Kind, Secs, Ticket};
use crate::state::{AppState, JobLoad};
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, SystemTime};

/// At most one RAM-guard stop per this many seconds: freed memory takes a moment to show in the free RAM figure.
const RAM_KILL_SPACING_SECS: Secs = 60.0;
/// Free RAM jumps with every job: it has to stay low this long.
const RAM_LOW_SECS: Secs = 10.0;
/// The RAM guard only stops jobs granted at least this long ago: a fresh grant has not started its work yet, so
/// stopping it frees nothing and its client would run the whole command before it learns of the requeue.
const RAM_MIN_AGE_SECS: Secs = 10.0;
/// A stalled job averaged less than this many cores over the stall time. Not zero: the client's heartbeat loop (a
/// `sleep` and a `curl` every 5 s) runs in the job and uses some CPU of its own.
const STALL_CPU_CORES: f64 = 0.02;

/// A job is idle when it averaged less than this many cores for `IDLE_SECS` without a new line in its log. It is not
/// ended, and it counts again as soon as it works. Measured 2026-12-22 over 30 minutes: a database test that works, also
/// a slow one, never fell under 0.2 cores for two minutes, and one that hung used 0.01.
const IDLE_CPU_CORES: f64 = 0.1;
/// The same for a script: the one that only held a place for 45 minutes used 0.18.
const IDLE_SCRIPT_CORES: f64 = 0.25;
pub const IDLE_SECS: Secs = 120.0;
/// An idle job that uses this many cores works again.
const AWAKE_CORES: f32 = 0.5;

#[derive(Default)]
pub struct Guard {
    tracker: Tracker,
    activity: HashMap<Ticket, Activity>,
    /// The same over `IDLE_SECS`.
    rest: HashMap<Ticket, Activity>,
    /// Tickets already toasted as stalled.
    toasted: HashSet<Ticket>,
    last_ram_kill: Option<Secs>,
    /// Since when free RAM is under the line.
    low_since: Option<Secs>,
    /// The gate already toasted as asking.
    asked: Option<Ticket>,
    /// Gates whose long wait was told.
    told_late: HashSet<Ticket>,
}

/// (time, job CPU seconds) samples since the log last grew, trimmed to the stall time.
#[derive(Default)]
struct Activity {
    log_len: u64,
    samples: VecDeque<(Secs, f64)>,
}

impl Activity {
    /// Takes one sample; true when the job used less than `cores` for `window` seconds.
    fn stalled(
        &mut self,
        now: Secs,
        load: &JobLoad,
        log_len: u64,
        window: Secs,
        cores: f64,
    ) -> bool {
        // Growth of the log is work; a job with only shells in it waits, it does not hang.
        if log_len != self.log_len || !load.native {
            self.log_len = log_len;
            self.samples.clear();
        }
        self.samples.push_back((now, load.cpu_secs));
        while self.samples.get(1).is_some_and(|s| now - s.0 >= window) {
            self.samples.pop_front();
        }
        let (since, cpu) = self.samples[0];
        load.native && window > 0.0 && now - since >= window && load.cpu_secs - cpu < cores * window
    }
}

struct Job {
    ticket: Ticket,
    kind: Kind,
    command: String,
    log_glob: Option<String>,
    requester: String,
    granted_at: Secs,
    requeue_ok: bool,
    /// The client reports that it waits for a database lane.
    lane_wait: bool,
}

pub fn tick(s: &AppState, now: Secs) {
    let (jobs, loads, stall_minutes, ram_kill, ram_free) = {
        let c = s.lock();
        let jobs: Vec<Job> = c
            .sched
            .running
            .iter()
            .map(|r| Job {
                ticket: r.ticket,
                kind: r.req.kind,
                command: r.req.command.clone(),
                log_glob: r.req.log_glob.clone(),
                requester: r.req.requester.clone(),
                granted_at: r.granted_at,
                requeue_ok: r.req.requeue_ok,
                lane_wait: r.phase.as_deref() == Some("lane-wait"),
            })
            .collect();
        (
            jobs,
            c.load.per_ticket.clone(),
            c.config.stall_minutes,
            c.config.ram_kill_free_gb,
            c.load.ram_free_gb,
        )
    };
    let asking = s.gate_asking();
    let late = {
        let now = s.now();
        let c = s.lock();
        let late = c.sched.gate_waits.iter();
        late.filter(|(_, since)| now - **since >= crate::summary::GATE_TELL_SECS)
            .map(|(t, _)| *t)
            .collect::<HashSet<Ticket>>()
    };
    let mut guard = s.guard.lock().unwrap_or_else(|e| e.into_inner());
    let g = &mut *guard;
    // Gate ask: a plain toast; Allow / Later live in the window banner and the tray menu (see notify.rs).
    if let Some((t, who)) = asking.filter(|(t, _)| g.asked != Some(*t)) {
        g.asked = Some(t);
        let body = format!("{who}'s gate waits for Allow; other jobs go on. Open Slipway or the tray menu to Allow it, or Later (30 min).");
        notify::toast("Slipway: a gate waits for you", &body);
    }
    if late.iter().any(|t| !g.told_late.contains(t)) {
        let body =
            "A gate has waited 10 minutes for Allow. Press Allow, or tell the Master to allow it.";
        notify::toast("Slipway: a gate still waits", body);
    }
    g.told_late = late;
    let live: HashSet<Ticket> = jobs.iter().map(|j| j.ticket).collect();
    g.activity.retain(|t, _| live.contains(t));
    g.rest.retain(|t, _| live.contains(t));
    g.toasted.retain(|t| live.contains(t));
    g.tracker.retain(&live);

    let progress: HashMap<Ticket, JobProgress> = jobs
        .iter()
        .filter(|j| j.kind == Kind::Jest)
        .map(|j| {
            let granted = SystemTime::UNIX_EPOCH + Duration::from_secs_f64(s.to_unix(j.granted_at));
            let p = g
                .tracker
                .poll(j.ticket, j.log_glob.as_deref(), granted, || {
                    s.sink.last_suite_total(&j.command)
                });
            (j.ticket, p)
        })
        .collect();

    // Stall guard (0 minutes = off). A job without a job object cannot be judged.
    let window = f64::from(stall_minutes) * 60.0;
    let (mut stalled, mut idle) = (HashSet::new(), HashSet::new());
    for j in &jobs {
        let Some(load) = loads.get(&j.ticket) else {
            continue;
        };
        let log_len = progress.get(&j.ticket).map_or(0, |p| p.log_len);
        let a = g.activity.entry(j.ticket).or_default();
        // A job that waits for a lane has nothing to do yet, whatever runs in it: it counts as only shells.
        let mut load = *load;
        // Only shells for two minutes is idle too. A lane wait is not: its cores must be there when the lane comes.
        let waits = JobLoad {
            native: !j.lane_wait,
            ..load
        };
        let rest = g.rest.entry(j.ticket).or_default();
        let limit = match j.kind {
            Kind::Script => IDLE_SCRIPT_CORES,
            _ => IDLE_CPU_CORES,
        };
        if j.kind != Kind::Gate && rest.stalled(now, &waits, log_len, IDLE_SECS, limit) {
            idle.insert(j.ticket);
        }
        load.native &= !j.lane_wait;
        if a.stalled(now, &load, log_len, window, STALL_CPU_CORES) {
            stalled.insert(j.ticket);
            if g.toasted.insert(j.ticket) {
                let body = format!(
                    "{}: almost no CPU use and no log output for {stall_minutes} min. Open Slipway to kill it.",
                    j.requester
                );
                eprintln!("slipway: ticket {} stalled ({body})", j.ticket);
                s.lock().log_guard(format!(
                    "Marked {} as stalled after {stall_minutes} min without CPU use or log output.",
                    j.requester
                ));
                notify::toast("Slipway: a job stalled", &body);
            }
        }
    }
    {
        let mut c = s.lock();
        for r in c.sched.running.iter_mut() {
            r.stalled = stalled.contains(&r.ticket);
            r.idle = idle.contains(&r.ticket) && r.used_cores.unwrap_or(0.0) < AWAKE_CORES;
        }
        c.progress = progress;
    }

    // RAM guard (0 = off; a zero reading means no sample yet).
    let low = ram_kill > 0.0 && ram_free > 0.0 && ram_free < ram_kill;
    if !low {
        g.low_since = None;
        return;
    }
    if now - *g.low_since.get_or_insert(now) < RAM_LOW_SECS
        || g.last_ram_kill
            .is_some_and(|t| now - t < RAM_KILL_SPACING_SECS)
    {
        return;
    }
    // Newest first. A job with no native work (nothing to stop) is skipped; only a real stop counts for the 60 s spacing.
    let mut cands: Vec<&Job> = jobs
        .iter()
        .filter(|j| j.requeue_ok && j.kind != Kind::Gate && now - j.granted_at >= RAM_MIN_AGE_SECS)
        .collect();
    cands.sort_by(|a, b| b.granted_at.total_cmp(&a.granted_at));
    drop(guard);
    let Some(j) = cands.into_iter().find(|j| s.requeue(j.ticket)) else {
        return;
    };
    s.guard
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .last_ram_kill = Some(now);
    let title = "Slipway: low RAM, job requeued";
    let body = format!(
        "{}: stopped the {} run at {ram_free:.1} GB free RAM; it is requeued at the head of the queue.",
        j.requester,
        crate::history::kind_str(j.kind)
    );
    s.lock().log_guard(body.clone());
    s.repaint();
    eprintln!("slipway: RAM guard, ticket {}: {body}", j.ticket);
    notify::toast(title, &body);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::scheduler::{Request, Running};
    use crate::state::{AppState, Deps, ProcCtl, Shared};
    use std::sync::{Arc, Mutex};

    /// Records the tickets whose descendants or whole job were killed. `native` is what `kill_descendants` reports.
    struct Stopper {
        native: usize,
        descendants: Mutex<Vec<u32>>,
        killed: Mutex<Vec<u32>>,
    }
    impl ProcCtl for Stopper {
        fn is_alive(&self, _win_pid: u32) -> bool {
            true
        }
        fn kill(&self, t: Ticket) {
            self.killed.lock().unwrap().push(t as u32);
        }
        fn kill_descendants(&self, t: Ticket) -> usize {
            self.descendants.lock().unwrap().push(t as u32);
            self.native
        }
    }

    /// Running jobs, ticket = pid: (ticket, kind, requeue_ok, granted_at). Free RAM is 1 GB, under the 2 GB kill line.
    fn setup(native: usize, jobs: &[(u32, Kind, bool, Secs)]) -> (Arc<Stopper>, Shared) {
        let ctl = Arc::new(Stopper {
            native,
            descendants: Mutex::default(),
            killed: Mutex::default(),
        });
        let mut deps = Deps::fake();
        deps.proc_ctl = ctl.clone();
        let config = Config {
            mirror_dir: crate::mirror::scratch_dir("guard"),
            ..Config::round_limits()
        };
        let s = AppState::new(config, None, deps);
        {
            let mut c = s.lock();
            c.load.ram_free_gb = 1.0;
            for &(pid, kind, requeue_ok, granted_at) in jobs {
                c.sched.running.push(Running {
                    ticket: pid.into(),
                    req: Request {
                        kind,
                        cwd: String::new(),
                        command: "jest".into(),
                        requester: "test".into(),
                        team: String::new(),
                        priority: 0,
                        first: false,
                        log_glob: None,
                        shell_pid: None,
                        win_pid: Some(pid),
                        requeue_ok,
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
                    },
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
                });
            }
        }
        (ctl, s)
    }

    fn running(s: &Shared) -> Vec<Ticket> {
        let mut v: Vec<Ticket> = s.lock().sched.running.iter().map(|r| r.ticket).collect();
        v.sort();
        v
    }

    /// Runs the guard once a minute for 25 minutes; `sample` gives (job CPU seconds, native work) at each minute.
    /// Returns the first minute the job was marked stalled (10 minute setting).
    fn first_stall(
        kind: Kind,
        log: Option<&str>,
        sample: impl Fn(u32) -> (f64, bool),
    ) -> Option<u32> {
        let (_, s) = setup(0, &[(10, kind, false, 0.0)]);
        {
            let mut c = s.lock();
            c.load.ram_free_gb = 8.0;
            c.sched.running[0].req.log_glob = log.map(String::from);
        }
        (0..=25).find(|&minute| {
            let (cpu_secs, native) = sample(minute);
            let load = JobLoad {
                cpu_secs,
                native,
                ..Default::default()
            };
            s.lock().load.per_ticket.insert(10, load);
            tick(&s, f64::from(minute) * 60.0);
            let stalled = s.lock().sched.running[0].stalled;
            stalled
        })
    }

    #[test]
    fn a_job_with_no_cpu_and_no_log_growth_stalls_whatever_its_kind() {
        // The heartbeat loop's trickle (0.3 s a minute) does not count as work.
        let idle = |m: u32| (f64::from(m) * 0.3, true);
        assert_eq!(first_stall(Kind::Jest, None, idle), Some(10));
        assert_eq!(first_stall(Kind::Build, None, idle), Some(10));
        // Work until minute 5, then nothing.
        let stops = |m: u32| (f64::from(m.min(5)) * 30.0, true);
        assert_eq!(first_stall(Kind::Tsc, None, stops), Some(15));
    }

    #[test]
    fn a_working_single_suite_run_and_a_lane_wait_never_stall() {
        // One real-DB suite: no PASS line for 25 minutes, but a tenth of a core in use.
        let busy = |m: u32| (f64::from(m) * 6.0, true);
        assert_eq!(first_stall(Kind::Jest, None, busy), None);
        // A lane wait: only shells in the job.
        assert_eq!(first_stall(Kind::Jest, None, |_| (0.0, false)), None);
    }

    #[test]
    fn a_job_waiting_for_a_lane_is_never_marked_stalled() {
        let (_, s) = setup(0, &[(10, Kind::Jest, false, 0.0)]);
        {
            let mut c = s.lock();
            c.load.ram_free_gb = 8.0;
            c.sched.running[0].phase = Some("lane-wait".into());
        }
        // A native process with no CPU use and no log: stalled in any other phase.
        let load = JobLoad {
            native: true,
            ..Default::default()
        };
        let minute = |m: u32| {
            s.lock().load.per_ticket.insert(10, load);
            tick(&s, f64::from(m) * 60.0);
            let stalled = s.lock().sched.running[0].stalled;
            stalled
        };
        for m in 0..=25 {
            assert!(!minute(m), "stalled at minute {m} while waiting for a lane");
        }
        s.lock().sched.running[0].phase = Some("run".into());
        // The stall time counts from the end of the wait, not from the grant.
        assert!(!minute(26));
        assert!((27..=40).any(minute));
        assert!(s.lock().guard_log[0].1.contains("stalled"));
    }

    #[test]
    fn a_growing_log_is_work() {
        let log = std::env::temp_dir().join(format!("td-guard-log-{}.log", std::process::id()));
        let _scratch_log = crate::mirror::Scratch(log.clone());
        std::fs::write(&log, "").unwrap();
        let first = first_stall(Kind::Jest, log.to_str(), |m| {
            std::fs::write(&log, "x".repeat(m as usize + 1)).unwrap();
            (0.0, true)
        });
        let _ = std::fs::remove_file(&log);
        assert_eq!(first, None);
    }

    #[test]
    fn enough_free_ram_stops_nothing() {
        let (ctl, s) = setup(1, &[(10, Kind::Jest, true, 0.0)]);
        s.lock().load.ram_free_gb = 8.0;
        tick(&s, 100.0);
        assert!(
            ctl.descendants.lock().unwrap().is_empty() && ctl.killed.lock().unwrap().is_empty()
        );
        assert_eq!(running(&s), vec![10]);
    }

    #[test]
    fn the_guard_off_stops_nothing() {
        let (ctl, s) = setup(1, &[(10, Kind::Jest, true, 0.0)]);
        s.lock().config.ram_kill_free_gb = 0.0;
        tick(&s, 100.0);
        assert!(ctl.descendants.lock().unwrap().is_empty());
    }

    /// Free RAM is low at 90 s and still at 100 s, where the guard may act.
    fn low_for_ten_seconds(s: &Shared) {
        tick(s, 90.0);
        tick(s, 100.0);
    }

    #[test]
    fn a_short_dip_in_free_ram_stops_nothing() {
        let (ctl, s) = setup(1, &[(10, Kind::Jest, true, 0.0)]);
        tick(&s, 90.0);
        tick(&s, 99.0);
        s.lock().load.ram_free_gb = 8.0;
        tick(&s, 100.0);
        s.lock().load.ram_free_gb = 1.0;
        tick(&s, 101.0);
        assert!(ctl.descendants.lock().unwrap().is_empty());
    }

    #[test]
    fn low_ram_requeues_the_newest_rerunnable_job_old_enough_and_never_the_gate() {
        let (ctl, s) = setup(
            1,
            &[
                (10, Kind::Jest, true, 0.0),
                (20, Kind::Jest, true, 50.0), // newest rerunnable job that is old enough
                (30, Kind::Jest, false, 90.0), // newer, but the client cannot rerun it
                (40, Kind::Jest, true, 95.0), // newer still, but granted 5 s ago: it has freed nothing yet
                (50, Kind::Gate, true, 99.0),
            ],
        );
        low_for_ten_seconds(&s);
        assert_eq!(*ctl.descendants.lock().unwrap(), vec![20]);
        assert!(
            ctl.killed.lock().unwrap().is_empty(),
            "a requeue never kills the whole tree"
        );
        assert_eq!(running(&s), vec![10, 30, 40, 50]);
        assert!(s.lock().sched.is_requeued(20));
    }

    #[test]
    fn a_ram_stop_is_written_to_the_guard_log() {
        let (_, s) = setup(1, &[(10, Kind::Jest, true, 0.0)]);
        low_for_ten_seconds(&s);
        let c = s.lock();
        assert!(c.guard_log[0].1.contains("requeued"), "{:?}", c.guard_log);
    }

    #[test]
    fn at_most_one_stop_per_minute() {
        let (ctl, s) = setup(
            1,
            &[(10, Kind::Jest, true, 0.0), (20, Kind::Jest, true, 5.0)],
        );
        low_for_ten_seconds(&s);
        tick(&s, 130.0);
        assert_eq!(*ctl.descendants.lock().unwrap(), vec![20], "spaced by 60 s");
        tick(&s, 161.0);
        assert_eq!(*ctl.descendants.lock().unwrap(), vec![20, 10]);
        assert!(running(&s).is_empty());
    }

    #[test]
    fn a_rerunnable_job_with_no_native_work_is_skipped_and_one_that_cannot_start_again_is_never_stopped(
    ) {
        let (ctl, s) = setup(
            0, // nothing native to stop anywhere (every job still waits for a lane)
            &[
                (10, Kind::Jest, true, 0.0),
                (20, Kind::Jest, true, 5.0),
                (30, Kind::Jest, false, 90.0),
            ],
        );
        low_for_ten_seconds(&s);
        assert_eq!(
            *ctl.descendants.lock().unwrap(),
            vec![20, 10],
            "both tried, newest first"
        );
        assert!(ctl.killed.lock().unwrap().is_empty());
        assert_eq!(running(&s), vec![10, 20, 30], "all stay, unmarked");
        assert!(!s.lock().sched.is_requeued(20));
    }

    #[test]
    fn with_only_rerunnable_jobs_without_native_work_nothing_is_killed_and_the_spacing_is_not_used()
    {
        let (ctl, s) = setup(0, &[(10, Kind::Jest, true, 0.0)]);
        low_for_ten_seconds(&s);
        tick(&s, 101.0);
        assert_eq!(
            *ctl.descendants.lock().unwrap(),
            vec![10, 10],
            "tried again at once"
        );
        assert!(ctl.killed.lock().unwrap().is_empty());
        assert_eq!(running(&s), vec![10]);
    }

    #[test]
    fn e2_a_job_that_does_almost_nothing_for_two_minutes_is_idle_until_it_works() {
        let (_, s) = setup(
            0,
            &[(10, Kind::Script, false, 0.0), (20, Kind::Jest, false, 0.0)],
        );
        s.lock().load.ram_free_gb = 8.0;
        s.lock().sched.running[1].phase = Some("lane-wait".into());
        // One tick every 10 s: `cores` each, the first job only in shells.
        let mut cpu = 0.0;
        let mut run = |from: u32, to: u32, cores: f64| {
            for t in (from..to).step_by(10) {
                cpu += cores * 10.0;
                let load = JobLoad {
                    cpu_secs: cpu,
                    native: false,
                    ..Default::default()
                };
                let mut c = s.lock();
                c.load.per_ticket.extend([(10, load), (20, load)]);
                c.sched.running[0].used_cores = Some(cores as f32);
                drop(c);
                tick(&s, f64::from(t));
            }
            let c = s.lock();
            (c.sched.running[0].idle, c.sched.running[1].idle)
        };
        assert_eq!(run(0, 120, 0.05), (false, false), "not yet two minutes");
        assert_eq!(
            run(120, 140, 0.05),
            (true, false),
            "a lane wait is not idle"
        );
        assert_eq!(run(140, 150, 1.0), (false, false), "it works again");
        assert_eq!(run(150, 600, 0.3), (false, false), "slow work is not idle");
        s.lock().sched.running[1].phase = Some("run".into());
        assert_eq!(run(600, 900, 0.18), (true, false), "a test may be slower");
        assert_eq!(run(900, 1200, 0.05), (true, true));
    }
}
