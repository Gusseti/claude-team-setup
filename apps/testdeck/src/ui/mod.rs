//! The Slipway pages. Each frame copies what it draws out of the core in one short lock (`Snapshot`) and draws from
//! the copy. A frame is asked for on a state change, once a second while a job runs or waits or a lane starts, and every
//! five seconds (the lane poll) while an idle Jobs or Databases page shows. An idle Cleanup page wakes for its
//! next scan.
mod ai;
mod cleanup;
mod detail;
mod disk;
mod jobs;
mod landings;
mod lanes;
mod lists;
mod machine;
mod orphans;
mod plans;
mod settings;
pub(crate) mod theme;
mod workflows;
mod worktrees;

pub(crate) use disk::{fmt_bytes, shown_path};

use crate::changes::Change;
use crate::config::Config;
use crate::history::History;
use crate::naming::Named;
use crate::progress::JobProgress;
use crate::projects::Projects;
use crate::scheduler::{Scheduler, Ticket};
use crate::state::{CacheStats, Done, Leftover, LoadPoint, Shared};
use crate::steps::Plan;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The page indexes, in `crate::PAGES` order.
const JOBS_PAGE: usize = 0;
const WORKFLOWS_PAGE: usize = 1;
const DATABASES_PAGE: usize = 2;
const CLEANUP_PAGE: usize = 3;
const SETTINGS_PAGE: usize = 4;
/// How often an idle live page redraws: the rate of the lane poll.
const IDLE_REPAINT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub(crate) struct RunRow {
    pub ticket: Ticket,
    /// Its category and plain name.
    pub named: Named,
    pub requester: String,
    /// What the team is called on the page (`naming::who`).
    pub team: String,
    pub command: String,
    pub workers: u32,
    pub elapsed: f64,
    /// From the job object; None until the first sample.
    pub cores: Option<f32>,
    pub ram_gb: Option<f32>,
    /// Average duration of the same work in history.
    pub expected_secs: Option<f64>,
    pub stalled: bool,
    /// Others use its place (`Running::idle`).
    pub idle: bool,
    /// What the client reported: "lane-wait", "lane-start", "run".
    pub phase: Option<String>,
    pub lane: Option<String>,
}

#[derive(Default)]
pub(crate) struct QueueRow {
    pub ticket: Ticket,
    pub named: Named,
    pub requester: String,
    pub team: String,
    pub command: String,
    pub rdb: bool,
    pub waited: f64,
    pub expected_secs: Option<f64>,
    /// Why it has not started, as the broker says it.
    pub why: String,
}

pub(crate) struct Snapshot {
    /// The broker clock, and the same instant as unix seconds.
    pub now: f64,
    pub now_unix: f64,
    pub running: Vec<RunRow>,
    pub queue: Vec<QueueRow>,
    /// Where each change is, stopped first, and the PRs that have the turn to merge: (repository, PR).
    pub changes: Vec<Change>,
    pub turns: Vec<(String, u32)>,
    /// To name the project of a finished job.
    pub projects: Arc<Projects>,
    /// The steps of the commands that said them (`steps.rs`).
    pub plans: Vec<crate::steps::Plan>,
    /// The teams that were started and show nothing else yet, and since when.
    pub reading: Vec<(String, f64)>,
    /// Suite progress of the running jest jobs.
    pub progress: HashMap<Ticket, JobProgress>,
    pub leftovers: Vec<Leftover>,
    pub paused: bool,
    /// Manual toggle or auto-detected.
    pub user_mode: bool,
    pub foreign_busy: u32,
    pub cores_usable: u32,
    pub cores_owner: u32,
    /// What the test databases use, and the cores everything else keeps busy: the sum of `others`.
    pub databases: crate::others::Group,
    pub cores_other: f32,
    pub ram_free_gb: f32,
    pub ram_total_gb: f32,
    /// The graphics card's line (`hold::card_line`); None where none can be read.
    pub card: Option<String>,
    /// Who uses `cores_other`, agents first; Windows last.
    pub others: Vec<crate::others::Group>,
    pub points: Vec<LoadPoint>,
    pub ribbon: Vec<Done>,
    pub guard_log: Vec<(u32, String)>,
    pub cache: CacheStats,
    pub lanes: crate::lanes::Snapshot,
    pub config: Config,
    /// Local minutes of the day of the last request a script sent.
    pub script_seen: Option<u32>,
    /// The last automatic `jt-*` cleanup: (local minutes, folders, bytes).
    pub jt_cleaned: Option<(u32, usize, u64)>,
    /// The last automatic removal of worktrees and leftovers, the same way.
    pub removed: Option<(u32, usize, u64)>,
    /// What holds the queue back (`hold::sentence`).
    pub hold: String,
    /// The gate waiting for Allow / Later, with its requester.
    pub gate_asking: Option<(Ticket, String)>,
}

/// What the pages need: the core and the history.
pub(crate) struct Hub {
    pub shared: Shared,
    pub history: Arc<History>,
}

impl Hub {
    pub fn snapshot(&self) -> Snapshot {
        let shared = &self.shared;
        let now = shared.now();
        let gate_asking = shared.gate_asking();
        let lanes = shared.lanes.snapshot();
        let mut c = shared.lock();
        let mut running: Vec<RunRow> = c
            .sched
            .running
            .iter()
            .map(|r| {
                let load = c.load.per_ticket.get(&r.ticket);
                RunRow {
                    ticket: r.ticket,
                    named: crate::naming::name(&(&r.req).into()),
                    requester: r.req.requester.clone(),
                    team: crate::naming::who(&r.req),
                    command: r.req.command.clone(),
                    workers: r.workers,
                    elapsed: (now - r.granted_at).max(0.0),
                    // The average the queue counts with; the last sample alone jumps about.
                    cores: r.used_cores.or(load.map(|l| l.cpu)),
                    ram_gb: load.map(|l| l.ram_mb / 1024.0),
                    expected_secs: c.expected_secs(&r.req),
                    stalled: r.stalled,
                    idle: r.idle,
                    phase: r.phase.clone(),
                    lane: r.lane.clone(),
                }
            })
            .collect();
        let mut queue: Vec<QueueRow> = c
            .sched
            .queue
            .iter()
            .map(|q| QueueRow {
                ticket: q.ticket,
                named: crate::naming::name(&(&q.req).into()),
                requester: q.req.requester.clone(),
                team: crate::naming::who(&q.req),
                command: q.req.command.clone(),
                rdb: crate::history::is_rdb(q.req.rdb, &q.req.command),
                waited: (now - q.enqueued_at).max(0.0),
                expected_secs: c.expected_secs(&q.req),
                why: q.why.clone(),
            })
            .collect();
        let job =
            |project: Option<&Path>, folder: &str| crate::changes::job_of(&c, project, folder);
        let zero = shared.to_unix(0.0);
        let mut changes = c.changes.list(&c.landings.list(), &job, now, zero);
        let at_work = |team: &str| {
            changes.iter().any(|x| x.team == team)
                || running.iter().any(|r| r.team == team)
                || queue.iter().any(|q| q.team == team)
        };
        c.changes.forget(&at_work);
        let mut plans = c.plans.list();
        let projects = c.projects.clone();
        if projects.several() {
            let rows = (&mut running[..], &mut queue[..]);
            name_projects(&projects, &c.sched, rows, &mut changes, &mut plans);
        }
        let capacity = c.capacity(now);
        Snapshot {
            now,
            now_unix: shared.to_unix(now),
            running,
            queue,
            reading: c.changes.reading(now),
            changes,
            turns: crate::landing::holders(),
            projects,
            plans,
            progress: c.progress.clone(),
            leftovers: c.leftovers().cloned().collect(),
            paused: c.sched.paused,
            user_mode: c.user_mode(),
            foreign_busy: c.foreign_busy,
            cores_usable: capacity.cores_usable,
            cores_owner: capacity.cores_owner,
            databases: c.load.others.databases.clone(),
            cores_other: capacity.cores_other,
            ram_free_gb: c.load.ram_free_gb,
            ram_total_gb: c.load.ram_total_gb,
            card: crate::hold::card_line(&c),
            others: c.load.others.lines(capacity.cores_other),
            points: c.load.history.iter().copied().collect(),
            ribbon: c.ribbon.iter().cloned().collect(),
            guard_log: c.guard_log.iter().cloned().collect(),
            cache: c.cache_stats,
            lanes,
            config: c.config.clone(),
            script_seen: c.script_seen,
            jt_cleaned: c.jt_cleaned,
            removed: c.removals.last,
            hold: crate::hold::sentence(&c),
            gate_asking,
        }
    }
}

/// With several projects every job, change, list of steps and team carries its project's name. The rows are in the
/// order of the scheduler's.
fn name_projects(
    projects: &Projects,
    sched: &Scheduler,
    (running, queue): (&mut [RunRow], &mut [QueueRow]),
    changes: &mut [Change],
    plans: &mut [Plan],
) {
    // The name of each team as it was, and with its project.
    let mut teams = HashMap::new();
    let mut name = |team: &mut String, named: String| {
        teams.insert(std::mem::replace(team, named.clone()), named);
    };
    for (row, r) in running.iter_mut().zip(&sched.running) {
        row.requester = projects.label(&r.req.cwd, &row.requester);
        let named = projects.label(&r.req.cwd, &row.team);
        name(&mut row.team, named);
    }
    for (row, q) in queue.iter_mut().zip(&sched.queue) {
        row.requester = projects.label(&q.req.cwd, &row.requester);
        let named = projects.label(&q.req.cwd, &row.team);
        name(&mut row.team, named);
    }
    for change in changes {
        let seen = change.project.as_deref();
        // Its worktree says it best.
        let project = seen
            .and_then(|root| projects.at(root))
            .or_else(|| projects.by_github(&change.repo));
        let named = projects.named(project, &change.team);
        name(&mut change.team, named);
        // As its jobs are labelled, so that its check finds them.
        if !change.folder.is_empty() {
            change.folder = projects.named(project, &change.folder);
        }
    }
    for plan in plans {
        if let Some(named) = teams.get(&plan.team) {
            plan.team.clone_from(named);
        }
    }
}

pub struct TestdeckApp {
    hub: Arc<Hub>,
    /// A page change the page itself asked for (a note on Jobs opens Cleanup), for the host to follow.
    go_to: Option<usize>,
    jobs: jobs::State,
    settings: settings::State,
    orphans: orphans::State,
    disk: disk::State,
    worktrees: worktrees::State,
    lanes: lanes::State,
    workflows: workflows::State,
}

impl TestdeckApp {
    pub fn new(shared: Shared, history: Arc<History>) -> Self {
        Self {
            hub: Arc::new(Hub { shared, history }),
            go_to: None,
            jobs: jobs::State::default(),
            settings: settings::State::default(),
            orphans: orphans::State::default(),
            disk: disk::State::default(),
            worktrees: worktrees::State::default(),
            lanes: lanes::State::default(),
            workflows: workflows::State::default(),
        }
    }

    /// The page index the page asked to move to since the last call.
    pub fn take_page(&mut self) -> Option<usize> {
        self.go_to.take()
    }

    /// The controls of a page, at the right end of a row as wide as there is room for.
    pub fn controls(&self, ui: &mut egui::Ui, page: usize) {
        if page != JOBS_PAGE {
            return;
        }
        let size = egui::vec2(ui.available_width(), theme::PRESS);
        let from_right = egui::Layout::right_to_left(egui::Align::Center);
        ui.allocate_ui_with_layout(size, from_right, |ui| {
            ui.spacing_mut().item_spacing.x = 10.0;
            jobs::controls(ui, &self.hub.shared);
        });
    }

    /// Page `page` (an index into `crate::PAGES`), under the broker's error when there is one.
    pub fn show(&mut self, ui: &mut egui::Ui, page: usize, broker_error: Option<&str>) {
        let hub = Arc::clone(&self.hub);
        let shared = &hub.shared;
        *shared.ui_ctx.lock().unwrap_or_else(|e| e.into_inner()) = Some(ui.ctx().clone());
        let live = page == JOBS_PAGE || page == DATABASES_PAGE;
        if live {
            shared.lanes.viewed(shared.now());
        }
        if page == JOBS_PAGE {
            shared.lock().changes.viewed(shared.now());
        }
        // A click changes state this frame's copy does not have yet (Ignore, Stop): draw once more.
        if ui.input(|i| i.pointer.any_released()) {
            ui.ctx().request_repaint();
        }
        if page != SETTINGS_PAGE {
            settings::leave(&mut self.settings, shared);
        }
        let snap = hub.snapshot();
        let starting = |l: &crate::lanes::Lane| l.status == crate::lanes::Status::Starting;
        if !snap.running.is_empty()
            || !snap.queue.is_empty()
            || !snap.changes.is_empty()
            || !snap.reading.is_empty()
            || !snap.plans.is_empty()
            || (live && snap.lanes.lanes.iter().any(starting))
        {
            ui.ctx().request_repaint_after(Duration::from_secs(1));
        } else if live {
            ui.ctx().request_repaint_after(IDLE_REPAINT);
        }

        if let Some(e) = broker_error {
            let color = theme::palette(ui).late;
            theme::note(ui, "broker", color, e, "", false);
        }
        match page {
            JOBS_PAGE => {
                if let Some(page) = jobs::show(ui, &mut self.jobs, &snap, shared) {
                    self.go_to = Some(page);
                    ui.ctx().request_repaint();
                }
            }
            WORKFLOWS_PAGE => workflows::show(ui, &mut self.workflows, shared),
            DATABASES_PAGE => lanes::show(ui, &mut self.lanes, &snap, shared),
            CLEANUP_PAGE => {
                if cleanup::show(
                    ui,
                    &mut self.orphans,
                    &mut self.disk,
                    &mut self.worktrees,
                    &snap,
                    shared,
                    &hub.history,
                ) {
                    self.go_to = Some(SETTINGS_PAGE);
                    ui.ctx().request_repaint();
                }
            }
            _ => settings::show(ui, &mut self.settings, &snap, shared),
        }
    }
}

/// The host drops the page state when it shows something else (`suspend`): an edit in it is saved first.
impl Drop for TestdeckApp {
    fn drop(&mut self) {
        settings::leave(&mut self.settings, &self.hub.shared);
    }
}

/// A page that scrolls as a whole, with room under the last group.
fn page(ui: &mut egui::Ui, id: &str, add: impl FnOnce(&mut egui::Ui)) {
    egui::ScrollArea::vertical()
        .id_salt(id)
        .auto_shrink([false, false])
        .show(ui, |ui| {
            add(ui);
            ui.add_space(8.0);
        });
}

/// "1 job", "3 jobs".
fn plural(n: usize, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

fn processes(n: u32) -> String {
    format!("{n} process{}", if n == 1 { "" } else { "es" })
}

/// "780 MB", "1.4 GB".
pub(crate) fn size(mb: f32) -> String {
    match mb {
        mb if mb < 1000.0 => format!("{mb:.0} MB"),
        mb => format!("{:.1} GB", mb / 1024.0),
    }
}

/// The next frame of a page that scans in the background: in a second while a scan runs, else when the next one is
/// due.
fn wake_for_scan(ui: &egui::Ui, busy: bool, last: Option<std::time::Instant>, every: Duration) {
    let second = Duration::from_secs(1);
    let wait = match last {
        Some(t) if !busy => every.saturating_sub(t.elapsed()).max(second),
        _ => second,
    };
    ui.ctx().request_repaint_after(wait);
}

/// "15:41" from local minutes after midnight.
fn hhmm(minutes: u32) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

/// Why Slipway is not running, in place of the pages. True when Try again was pressed.
pub fn error_card(ui: &mut egui::Ui, text: &str) -> bool {
    let p = theme::palette(ui);
    theme::head(
        ui,
        "Slipway is not running",
        "The queue did not start.",
        |_| {},
    );
    ui.spacing_mut().item_spacing.y = 0.0;
    ui.add_space(8.0);
    let mut retry = false;
    theme::boxed(ui, |ui| {
        theme::row_colored(ui, "What went wrong", (text, p.late), 108.0, |ui, _| {
            let again = theme::Button::new("Try again").look(theme::Look::Main);
            retry = again.clicked(ui, "try-again");
        });
    });
    retry
}

/// "45s", "3m 05s", "1h 05m".
pub(crate) fn fmt_dur(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    match s {
        0..=59 => format!("{s}s"),
        60..=3599 => format!("{}m {:02}s", s / 60, s % 60),
        _ => format!("{}h {:02}m", s / 3600, (s % 3600) / 60),
    }
}

/// A running clock as the pages show it: "0:05", "12:00", "1:12:40".
pub(crate) fn clock(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    match s / 3600 {
        0 => format!("{}:{:02}", s / 60, s % 60),
        h => format!("{h}:{:02}:{:02}", s % 3600 / 60, s % 60),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        clock, TestdeckApp, CLEANUP_PAGE, DATABASES_PAGE, JOBS_PAGE, SETTINGS_PAGE, WORKFLOWS_PAGE,
    };
    use crate::lanes::{Lane, Status};
    use crate::others::Part;
    use crate::projects::Projects;
    use crate::scheduler::{Kind, Queued, Request, Running};
    use crate::state::{AppState, Deps, Done, FinishedJob, JobLoad, Leftover, Outcome, Shared};
    use std::sync::Arc;
    use std::time::Duration;

    fn request(kind: Kind, requester: &str, command: &str) -> Request {
        serde_json::from_value(serde_json::json!({
            "kind": kind, "cwd": "", "command": command, "requester": requester, "priority": 0
        }))
        .unwrap()
    }

    /// An app on an empty broker with no history file.
    fn app() -> (TestdeckApp, Shared) {
        app_with(Deps::fake())
    }

    fn app_with(deps: Deps) -> (TestdeckApp, Shared) {
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("ui"),
            ..Default::default()
        };
        let shared = AppState::new(config, None, deps);
        let history = crate::history::History::open(std::path::Path::new(":memory:")).unwrap();
        (TestdeckApp::new(shared.clone(), Arc::new(history)), shared)
    }

    fn lane(name: &'static str, status: Status) -> Lane {
        Lane {
            name,
            mysql_port: 3308,
            redis_port: 6380,
            status,
            holder: None,
            mysqld: Some(crate::lanes::Server {
                pid: 1,
                cores: Some(0.4),
                ram_mb: 780.0,
                up_secs: 4360,
            }),
            redis: None,
            cpu_history: vec![0.1, 0.4],
            used_unix: None,
            stops_in_secs: Some(660),
            starting_secs: None,
            started_for: None,
            usual_start_secs: None,
            failure: None,
            log: None,
            can_start: false,
            stop_refused: Some("A job holds this lane"),
        }
    }

    fn running(ticket: u64, kind: Kind, requester: &str, command: &str) -> Running {
        Running {
            ticket,
            req: request(kind, requester, command),
            workers: 8,
            granted_at: 0.0,
            last_heartbeat: 0.0,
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
        }
    }

    /// Two checkouts with their own settings file, and the projects that knows them by a job in each.
    fn two_projects(at: &std::path::Path) -> (Projects, [std::path::PathBuf; 2]) {
        let mut projects = Projects::default();
        let roots = ["shop", "site"].map(|name| {
            let root = at.join(name);
            std::fs::create_dir_all(root.join(".git")).unwrap();
            let settings = format!("TEAM_GH_REPO=owner/{name}\n");
            crate::removal::tests::file(&root.join(crate::projects::FILE), &settings);
            projects.see(&root.to_string_lossy());
            root
        });
        (projects, roots)
    }

    /// Team B471's change, as `land.sh` reports it from a repository.
    fn lands_in(shared: &Shared, repo: &str) {
        landing(shared, 41, "wb471-x", "turn", "");
        let body = serde_json::json!({"pr": 41, "win_pid": 41, "step": "turn", "repo": repo});
        let body = serde_json::from_value(body).unwrap();
        let now = shared.now();
        let mut c = shared.lock();
        c.landings.report(body, now, &|_| None, &|_| true);
    }

    #[test]
    fn with_two_projects_every_job_carries_its_projects_name() {
        let (dir, _scratch) = crate::removal::tests::scratch("ui-projects");
        let (projects, [shop, site]) = two_projects(&dir);
        let (app, shared) = app();
        busy(&shared);
        let text = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let before = app.hub.snapshot();
        assert_eq!(
            before.running[0].requester, "wB471",
            "one project: as before"
        );
        {
            let mut c = shared.lock();
            c.projects = Arc::new(projects);
            c.sched.running[0].req.cwd = text(&shop);
            c.sched.queue[0].req.cwd = text(&site);
        }
        let snap = app.hub.snapshot();
        assert_eq!(snap.running[0].requester, "shop · wB471");
        assert_eq!(snap.running[0].team, "shop · B471");
        assert_eq!(snap.queue[0].requester, "site · wB470");
        lands_in(&shared, "Owner/Shop");
        let snap = app.hub.snapshot();
        assert_eq!(
            snap.changes[0].team, "shop · B471",
            "one team with its jobs"
        );
        assert_eq!(snap.changes[0].folder, "shop · wb471-x");
        let c = shared.lock();
        let of = |root: &std::path::Path| crate::changes::job_of(&c, Some(root), "wB471");
        assert!(matches!(of(&shop), crate::changes::Job::Runs(_)));
        assert_eq!(
            of(&site),
            crate::changes::Job::Nothing,
            "its namesake elsewhere"
        );
    }

    #[test]
    fn the_window_has_the_graphics_card_and_who_holds_it() {
        let (app, shared) = app();
        busy(&shared);
        assert_eq!(app.hub.snapshot().card, None);
        {
            let mut c = shared.lock();
            c.load.card = Some(crate::gpu::Card {
                load: 40.0,
                used_gb: 3.0,
                total_gb: 10.0,
            });
            c.sched.running[0].req.gpu = true;
        }
        let said = app.hub.snapshot().card.unwrap();
        assert!(
            said.starts_with(
                "Graphics card: 40 % busy, 3.0 of 10.0 GB of its memory used. Held by: B471, "
            ),
            "{said}"
        );
    }

    fn queued(ticket: u64, kind: Kind, command: &str, why: &str) -> Queued {
        Queued {
            ticket,
            req: request(kind, "wB470", command),
            seq: ticket,
            enqueued_at: 0.0,
            last_poll: 0.0,
            why: why.into(),
            placed: false,
            set: None,
            blocked_since: None,
            card_full_since: None,
        }
    }

    fn finished(ticket: u64, outcome: Outcome, kind: Kind, command: &str) -> Done {
        let job = FinishedJob {
            ticket,
            kind,
            requester: "wB466".into(),
            command: command.into(),
            cwd: String::new(),
            workers: 4,
            started_unix: 0.0,
            ended_unix: 62.0,
            duration_secs: 62.0,
            exit_code: Some(i32::from(outcome == Outcome::Failed)),
            end_reason: crate::scheduler::EndReason::Released,
            passed: Some(1794),
            failed: (outcome == Outcome::Failed).then_some(2),
            suites_total: None,
            failing_suites: match outcome {
                Outcome::Failed => vec!["real-db/x.test.ts".into()],
                _ => Vec::new(),
            },
            label: None,
            rdb: false,
            peak_gb: None,
        };
        Done {
            start: 0.0,
            end: 0.0,
            outcome,
            job: Some(Arc::new(job)),
        }
    }

    /// One running job with its sample, one waiting job, a leftover, a finished job and one lane with an event.
    fn busy(shared: &Shared) {
        shared.lanes.set_snapshot(crate::lanes::Snapshot {
            lanes: vec![lane("A", Status::Idle)],
            events: vec![crate::lanes::Event {
                time: "15:21".into(),
                lane: Some('A'),
                text: "started lane A on demand".into(),
            }],
            ..Default::default()
        });
        let mut c = shared.lock();
        c.sched
            .running
            .push(running(873, Kind::Jest, "wB471", "jt.sh meta/"));
        c.load.per_ticket.insert(
            873,
            JobLoad {
                cpu: 6.2,
                ram_mb: 3174.0,
                ..Default::default()
            },
        );
        let why = "Needs 3.0 GB of RAM above the 2.0 GB reserve; 2.8 GB is free for it.";
        let build = queued(882, Kind::Build, "npx next build", why);
        c.sched.queue.push(build);
        c.load.others.groups = vec![
            crate::others::Group {
                part: Part::Agent,
                name: "Claude".into(),
                processes: 12,
                programs: 12,
                cores: 1.5,
                ram_gb: 2.5,
                ..Default::default()
            },
            crate::others::Group {
                name: "msedge".into(),
                cores: 0.7,
                ram_gb: 3.5,
                ..Default::default()
            },
            crate::others::Group {
                part: Part::Untracked,
                name: "No ticket: jest in wB461".into(),
                worktree: Some("wB461".into()),
                cores: 2.6,
                ram_gb: 1.2,
                processes: 3,
                programs: 0,
            },
        ];
        c.ended.push(Leftover {
            ticket: 849,
            requester: "wB466".into(),
            command: "jt.sh meta/".into(),
            win_pid: None,
            ended_at: 0.0,
            reason: crate::scheduler::EndReason::Released,
            listed: true,
            ignored: false,
            processes: 3,
            ram_mb: 1434.0,
            client_alive: false,
        });
        c.push_done(finished(
            866,
            Outcome::Failed,
            Kind::Jest,
            "jt.sh real-db/x",
        ));
        c.cache_stats.hits = 14;
        c.cache_stats.joined = 6;
        c.cache_stats.misses = 20;
    }

    /// Draws `page` headless until egui's own first-frame passes are over: every text drawn, and the delay of the
    /// next frame the page asked for.
    fn draw(
        app: &mut TestdeckApp,
        ctx: &egui::Context,
        page: usize,
        width: f32,
    ) -> (String, Duration) {
        crate::style::apply(ctx);
        fn texts(shape: &egui::Shape, clip: egui::Rect, width: f32, out: &mut String) {
            match shape {
                egui::Shape::Text(t) => {
                    // What a scroll area cuts off does not run past the window.
                    let right = (t.pos.x + t.galley.rect.right()).min(clip.right());
                    assert!(
                        right <= width + 1.0,
                        "{:?} runs past {width}: {right}",
                        t.galley.text()
                    );
                    out.push_str(t.galley.text());
                    out.push('\n');
                }
                egui::Shape::Vec(v) => v.iter().for_each(|s| texts(s, clip, width, out)),
                _ => {}
            }
        }
        let mut last = None;
        for _ in 0..8 {
            let raw = egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(width, 6000.0),
                )),
                time: Some(ctx.input(|i| i.time) + 10.0),
                ..Default::default()
            };
            let mut output = ctx.run_ui(raw, |ui| {
                app.controls(ui, page);
                app.show(ui, page, None);
            });
            // No renderer here: the font textures are dropped on purpose.
            output.textures_delta.clear();
            last = Some(output);
        }
        let output = last.unwrap();
        let mut all = String::new();
        for clipped in &output.shapes {
            texts(&clipped.shape, clipped.clip_rect, width, &mut all);
        }
        let delay = output.viewport_output[&egui::ViewportId::ROOT].repaint_delay;
        (all, delay)
    }

    #[track_caller]
    fn has(drawn: &str, words: &[&str]) {
        for w in words {
            assert!(drawn.contains(w), "{w:?} is not drawn:\n{drawn}");
        }
    }

    /// Reports a landing as `land.sh` does.
    fn landing(shared: &Shared, pr: u32, folder: &str, step: &str, place: &str) {
        let body = serde_json::json!({"pr": pr, "win_pid": pr, "title": format!("Change {pr}"),
            "folder": folder, "step": step, "place": place, "message": "the script said so"});
        let body = serde_json::from_value(body).unwrap();
        let now = shared.now();
        let mut c = shared.lock();
        c.landings.report(body, now, &|_| None, &|_| true);
    }

    #[test]
    fn the_jobs_page_shows_the_changes_and_the_teams() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        assert!(!drawn.contains("Changes"), "no change, no group");
        let teams = [
            "Teams  2 at work",
            "B470",
            "1 build waits",
            "B471",
            "1 test runs",
        ];
        has(&drawn, &teams);
        landing(&shared, 5724, "wB471", "check", "");
        landing(&shared, 5744, "wb480-receiving", "live", "");
        landing(&shared, 5748, "wB470", "stopped", "check");
        for width in [1200.0, 800.0, 600.0, 420.0] {
            let drawn = draw(&mut app, &ctx, JOBS_PAGE, width).0;
            has(
                &drawn,
                &[
                    "2 changes are landing, 1 stopped. ",
                    "Changes  2 on the way, 1 stopped",
                    "#5724 Change 5724",
                    "Check: running rule tests",
                    "Live: merged, waits until it is live",
                    "Check stopped: its check is red",
                    "Start\n",
                    "Build\n",
                    "Test\n",
                    "Review\n",
                    "Check\n",
                    "Turn\n",
                    "Merge\n",
                    "Live\n",
                    "under 1 min ago",
                    "Teams  3 at work",
                    "1 change",
                    "1 stopped\n",
                ],
            );
            let at = |words: &str| drawn.find(words).unwrap();
            assert!(at("#5748") < at("#5744"), "the stopped one first");
            assert!(at("#5744") < at("#5724"), "then the furthest one");
            if width < 700.0 {
                assert!(at("Changes  ") < at("Teams  "));
                assert!(at("Teams  ") < at("Running  1 job"));
            }
        }
    }

    #[test]
    fn the_jobs_page_shows_the_steps_of_each_command() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        assert!(!drawn.contains("Steps"), "no list, no group");
        let say = |body: serde_json::Value| {
            let body = serde_json::from_value(body).unwrap();
            let now = shared.now();
            shared.lock().plans.report(body, now, &|_| None, &|_| true);
        };
        say(
            serde_json::json!({"win_pid": 1, "title": "Release gate", "folder": "wb470-x",
            "steps": [{"name": "Build"}, {"name": "Tests", "with": true},
                {"name": "Browser checks"}, {"name": "Wide tests"}]}),
        );
        say(serde_json::json!({"win_pid": 1, "step": 0, "state": "failed"}));
        say(serde_json::json!({"win_pid": 1, "step": 1, "state": "run"}));
        for width in [1200.0, 800.0, 600.0, 420.0] {
            let drawn = draw(&mut app, &ctx, JOBS_PAGE, width).0;
            has(
                &drawn,
                &[
                    "Steps  of each command that runs, in order",
                    "Release gate",
                    "B470",
                    "Build",
                    "failed",
                    "Tests",
                    "at the same time",
                    "running 0:0",
                    "Browser checks",
                    "next",
                    "Wide tests",
                    "later",
                ],
            );
            let at = |words: &str| drawn.find(words).unwrap();
            assert!(at("Steps  ") < at("Running  1 job"), "over the jobs");
        }
    }

    /// The names of the steps stay over the bars while the changes scroll, and leave with the last change.
    #[test]
    fn the_steps_stay_at_the_top_while_the_changes_scroll() {
        let (mut app, shared) = app();
        busy(&shared);
        for pr in 5700..5720 {
            landing(&shared, pr, &format!("wb{pr}-x"), "check", "");
        }
        for width in [1200.0, 420.0] {
            let ctx = egui::Context::default();
            crate::style::apply(&ctx);
            let mut scrolled = |down: f32| -> Vec<(String, f32)> {
                let mut out = Vec::new();
                for events in [
                    vec![egui::Event::PointerMoved(egui::pos2(200.0, 300.0))],
                    vec![egui::Event::MouseWheel {
                        unit: egui::MouseWheelUnit::Point,
                        delta: egui::vec2(0.0, -down),
                        phase: egui::TouchPhase::Move,
                        source: egui::MouseWheelSource::Unknown,
                        modifiers: Default::default(),
                    }],
                ]
                .into_iter()
                .chain((0..8).map(|_| Vec::new()))
                {
                    let raw = egui::RawInput {
                        screen_rect: Some(egui::Rect::from_min_size(
                            egui::Pos2::ZERO,
                            egui::vec2(width, 490.0),
                        )),
                        time: Some(ctx.input(|i| i.time) + 1.0),
                        events,
                        ..Default::default()
                    };
                    let mut output = ctx.run_ui(raw, |ui| app.show(ui, JOBS_PAGE, None));
                    output.textures_delta.clear();
                    out.clear();
                    for s in &output.shapes {
                        if let egui::Shape::Text(t) = &s.shape {
                            let seen = s.clip_rect.y_range().contains(t.pos.y);
                            if seen {
                                out.push((t.galley.text().to_string(), t.pos.y));
                            }
                        }
                    }
                }
                out
            };
            let at = |drawn: &[(String, f32)], word: &str| {
                let found = drawn.iter().find(|(t, _)| t == word);
                found.map(|(_, y)| *y)
            };
            let before = scrolled(0.0);
            let first = |drawn: &[(String, f32)]| at(drawn, "#5700 Change 5700");
            assert!(first(&before).is_some(), "{before:?}");
            let steps = at(&before, "Review").unwrap();
            let after = scrolled(300.0);
            assert!(first(&after).is_none(), "scrolled away: {after:?}");
            assert_eq!(at(&after, "Review"), Some(steps), "width {width}");
            let end = scrolled(9000.0);
            assert_eq!(at(&end, "Review"), None, "gone with the last change");
        }
    }

    #[test]
    fn a_landing_alone_is_in_the_sentence_and_redraws_each_second() {
        let (mut app, shared) = app();
        landing(&shared, 7, "wb70-x", "turn", "");
        let (drawn, delay) = draw(&mut app, &egui::Context::default(), JOBS_PAGE, 1200.0);
        let words = [
            "Nothing is running",
            "1 change is landing. New jobs",
            "Turn: waits for its turn",
        ];
        has(&drawn, &words);
        assert!(delay <= Duration::from_secs(1), "{delay:?}");
    }

    #[test]
    fn a_started_team_shows_as_reading_until_it_has_a_job() {
        let (mut app, shared) = app();
        let ctx = egui::Context::default();
        let body = serde_json::json!({"step": "reading", "team": "B471"});
        let body = serde_json::from_value(body).unwrap();
        shared.lock().changes.report(body, shared.now(), 0.0);
        let words = "Reading the issues, no change yet";
        for width in [1200.0, 420.0] {
            let (drawn, delay) = draw(&mut app, &ctx, JOBS_PAGE, width);
            has(&drawn, &["Teams  1 at work", "B471", words]);
            assert!(delay <= Duration::from_secs(1), "{delay:?}");
        }
        busy(&shared);
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&drawn, &["B471", "1 test runs"]);
        assert!(!drawn.contains(words), "{drawn}");
    }

    #[test]
    fn the_details_show_only_a_picked_job_and_back_returns_to_the_teams() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&drawn, &["Teams  "]);
        assert!(!drawn.contains("Stop job"), "nothing is picked:\n{drawn}");
        click(&mut app, &ctx, JOBS_PAGE, "Rule tests  wB471");
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&drawn, &["Stop job", "Back"]);
        assert!(!drawn.contains("Teams  "));
        click(&mut app, &ctx, JOBS_PAGE, "Back");
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&drawn, &["Teams  "]);
        assert!(!drawn.contains("Stop job"));
    }

    #[test]
    fn a_press_on_a_team_shows_only_its_changes_and_jobs() {
        let (mut app, shared) = app();
        busy(&shared);
        landing(&shared, 5724, "wB471", "check", "");
        landing(&shared, 5750, "wb490-x", "check", "");
        let ctx = egui::Context::default();
        let mut press = |words: &str| {
            draw(&mut app, &ctx, JOBS_PAGE, 1200.0);
            click(&mut app, &ctx, JOBS_PAGE, words);
            draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0
        };
        let all = ["#5724", "#5750", "Running  1 job", "Waiting  in this order"];
        let drawn = press("B470");
        has(&drawn, &["Only B470 is shown.", "Waiting  in this order"]);
        for gone in ["#5724", "#5750", "Running  1 job", "Just finished"] {
            assert!(!drawn.contains(gone), "{gone:?} is drawn:\n{drawn}");
        }
        let drawn = press("B470");
        has(&drawn, &all);
        assert!(!drawn.contains("is shown."));
        let drawn = press("B471");
        has(&drawn, &["Only B471 is shown.", "#5724", "Running  1 job"]);
        assert!(!drawn.contains("#5750") && !drawn.contains("Waiting  in this order"));
        // Beside the category filter: no build of this team.
        let drawn = press("Builds");
        has(&drawn, &["Only B471 is shown.", "B471 has no job here"]);
        let drawn = press("All");
        has(&drawn, &all);
        assert!(!drawn.contains("is shown."));
    }

    #[test]
    fn the_five_pages_are_the_bar() {
        let pages = ["Jobs", "Workflows", "Databases", "Cleanup", "Settings"];
        assert_eq!(crate::PAGES, pages);
        assert_eq!(crate::PAGES[WORKFLOWS_PAGE], "Workflows");
    }

    fn workflows_of(tag: &str) -> (TestdeckApp, std::path::PathBuf, crate::mirror::Scratch) {
        let (home, drop) = crate::removal::tests::scratch(tag);
        let (mut app, _) = app();
        app.workflows.homes = Some(vec![home.clone()]);
        (app, home, drop)
    }

    #[test]
    fn the_workflows_page_lists_each_agent_and_none_of_the_work() {
        use crate::workflows::tests as files;
        let (mut app, home, _d) = workflows_of("ui-wf");
        let at = std::time::SystemTime::now();
        files::saved(&home, at);
        for width in [1200.0, 400.0] {
            let drawn = draw_until(&mut app, width, "review:one");
            has(
                &drawn,
                &[
                    "1 agent runs in 1 workflow",
                    "ship-it",
                    "alpha-shop",
                    "build:one",
                    "Build",
                    "opus",
                    "finished",
                    "0:31",
                    "182k tokens",
                    "Review",
                    "sonnet",
                    "running",
                    "950 tokens",
                ],
            );
            assert!(!drawn.contains("SECRET"), "{drawn}");
        }
    }

    fn draw_until(app: &mut TestdeckApp, width: f32, words: &str) -> String {
        let ctx = egui::Context::default();
        let start = std::time::Instant::now();
        loop {
            let (drawn, delay) = draw(app, &ctx, WORKFLOWS_PAGE, width);
            if drawn.contains(words) {
                assert!(delay <= Duration::from_secs(10), "{delay:?}");
                return drawn;
            }
            let waited = start.elapsed();
            assert!(waited < Duration::from_secs(10), "no {words:?}:\n{drawn}");
            std::thread::yield_now();
        }
    }

    #[test]
    fn a_new_agent_is_on_the_workflows_page_within_ten_seconds() {
        use crate::workflows::tests as files;
        let (mut app, home, _d) = workflows_of("ui-wf-new");
        draw_until(&mut app, 1200.0, "No workflow runs");
        let at = std::time::SystemTime::now();
        let run = files::saved(&home, at);
        draw_until(&mut app, 1200.0, "review:one");
        let mut journal = std::fs::read_to_string(run.join("journal.jsonl")).unwrap();
        journal += &files::lines(&[files::started("a3", "fix:one", "Fix")]);
        files::put(&run.join("journal.jsonl"), &journal, at);
        draw_until(&mut app, 1200.0, "fix:one");
    }

    #[test]
    fn the_workflows_page_says_when_it_cannot_read_a_run() {
        use crate::workflows::tests as files;
        let (mut app, home, _d) = workflows_of("ui-wf-odd");
        let at = std::time::SystemTime::now();
        for id in ["wf_1", "wf_2"] {
            let run = files::run_of(&home, "D--work-alpha-shop", "s1", id);
            files::put(&run.join("events.jsonl"), "{}\n", at);
        }
        for width in [1200.0, 400.0] {
            let drawn = draw_until(&mut app, width, "Cannot read this run");
            has(&drawn, &["Cannot read 2 runs", "wf_1", "wf_2"]);
            assert!(!drawn.contains("No workflow runs"), "{drawn}");
        }
    }

    /// A scratch temp folder with one jest cache and one young run folder, and a scratch `.claude` with one script:
    /// the two pages never read the real ones in a test.
    fn scratch(app: &mut TestdeckApp, tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("td-ui-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        for folder in ["temp/jest_cache", &format!("temp/jt-4000000000-{now}")] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
            std::fs::write(dir.join(folder).join("f"), [0u8; 2048]).unwrap();
        }
        std::fs::create_dir_all(dir.join("claude/gate")).unwrap();
        std::fs::write(dir.join("claude/gate/jt.sh"), "x").unwrap();
        std::fs::write(dir.join("claude/gate/testdeck-client.sh"), "x").unwrap();
        app.disk.temp = Some(dir.join("temp"));
        app.hub.shared.lock().look.temp = dir.join("temp");
        app.settings.ai.dirs = Some(crate::scripts::Dirs {
            gate: dir.join("claude/gate"),
            claude: dir.join("claude"),
        });
        dir
    }

    /// The test folders are measured, and the look at the worktrees has ended.
    fn looked(app: &TestdeckApp) -> bool {
        let look = &app.hub.shared.lock().look;
        app.disk.ready() && !look.busy && look.at.is_some()
    }

    /// Draws until `ready`: the background reads of a page have arrived.
    fn draw_when(
        app: &mut TestdeckApp,
        page: usize,
        width: f32,
        ready: fn(&TestdeckApp) -> bool,
    ) -> (String, Duration) {
        let ctx = egui::Context::default();
        // Long: the looks at the worktrees of all tests take turns.
        let deadline = std::time::Instant::now() + Duration::from_secs(180);
        loop {
            let drawn = draw(app, &ctx, page, width);
            if ready(app) {
                return draw(app, &ctx, page, width);
            }
            assert!(std::time::Instant::now() < deadline, "the read never ended");
            std::thread::yield_now();
            drop(drawn);
        }
    }

    #[test]
    fn the_cleanup_page_lists_leftovers_orphans_and_jest_folders() {
        let (mut app, shared) = app();
        let dir = scratch(&mut app, "cleanup");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        busy(&shared);
        app.orphans.seed(vec![crate::orphans::Orphan {
            pid: 41288,
            name: "node.exe".into(),
            start_unix: 0,
            age_secs: 8045,
            cmd: "jest-worker/processChild.js".into(),
            ram_mb: 420.0,
            worktree: "wB461".into(),
        }]);
        assert!(!shared.lock().config.kill_leftovers, "off by default");
        app.disk.show_list();
        for width in [1200.0, 420.0] {
            let drawn = draw_when(&mut app, CLEANUP_PAGE, width, looked).0;
            has(
                &drawn,
                &[
                    "Nothing to clean up",
                    "Clean up",
                    "Measure again",
                    "Left running after a job ended",
                    "3 processes from jt.sh meta/",
                    "wB466, ended",
                    "1.4 GB of memory, ticket 849",
                    "Leave",
                    "Stop them",
                    "Stop them automatically",
                    "Running without a job",
                    "node.exe, process 41288",
                    "wB461, runs for 2:14:05, 420 MB",
                    "jest-worker/processChild.js",
                    "1 program found",
                    "Looked at 15:41.",
                    "Look again",
                    "Worktrees",
                    "No list",
                    "no team-setup.env",
                    "Finished worktrees",
                    "Test folders",
                    "Run folders older than a day",
                    "Test caches no job uses",
                    "New or in use",
                    "Test caches 2 KB, run folders 2 KB. The limit is 20 GB.",
                    "Every folder",
                    "jest_cache",
                    "jt-* (newer than 1 day)",
                    "stays, other scripts read result.json",
                    "Cleaned up automatically",
                    "Every 30 minutes.",
                    "Test caches above 10 GB",
                    "Change in Settings",
                ],
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_idle_cleanup_page_wakes_for_its_next_scan_and_not_every_frame() {
        let (mut app, _) = app();
        let dir = scratch(&mut app, "wake");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        app.orphans.seed(Vec::new());
        let delay = draw_when(&mut app, CLEANUP_PAGE, 1000.0, looked).1;
        assert!(
            delay > Duration::from_secs(1) && delay <= Duration::from_secs(30),
            "{delay:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_settings_page_has_every_setting_and_the_script_check() {
        let (mut app, shared) = app();
        let dir = scratch(&mut app, "settings");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        busy(&shared);
        shared.lock().script_seen = Some(15 * 60 + 42);
        shared.lock().config_path = Some(dir.join("config.toml"));
        for width in [1400.0, 420.0] {
            let drawn = draw_when(&mut app, SETTINGS_PAGE, width, |a| a.settings.ai.ready()).0;
            has(
                &drawn,
                &[
                    "Changes apply at once",
                    "How hard tests may work",
                    "Slipway decides this by itself",
                    "1 core and 1.0 GB of memory stay free",
                    "Release gates",
                    "A gate takes the whole PC",
                    "A gate goes first",
                    "Ask me first when I use the PC",
                    "Only between 22:00 and 07:00",
                    "Those hours",
                    "Housekeeping",
                    "Stop what a finished job leaves behind",
                    "Clean up old test folders",
                    "Keep the test caches small",
                    "Test caches, at most",
                    "All test folders, at most",
                    "Earlier results",
                    "Use the result of the same run again",
                    "14 answered from an earlier run, 6 joined the same run. Hit rate 50 %.",
                    "Keep a result for",
                    "The app",
                    "Look",
                    "As Windows",
                    "Start with Windows",
                    "Port",
                    "Lists of tests",
                    "Tests that fail now and then",
                    "Scripts of the agents",
                    "gate/jt.sh",
                    "Present",
                    "gate/heavy.sh",
                    "Missing",
                    "Older than the broker",
                    "Sends no job label.",
                    "hooks/test-queue-wrap.js",
                    "Last request from a script",
                    "15:42",
                    "Look again",
                    "Lines for CLAUDE.md",
                    "Folder of the scripts",
                ],
            );
            for gone in [
                "Tests that are red on staging",
                "Install",
                "Roll back",
                "slot",
                "Test load",
                "Memory per",
                "at most 16",
            ] {
                assert!(!drawn.contains(gone), "{gone:?} is drawn:\n{drawn}");
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Every text stays inside the window at every width, with a long queue too.
    #[test]
    fn a_long_queue_stays_inside_the_window_at_every_width() {
        let (mut app, shared) = app();
        busy(&shared);
        for ticket in 900..904 {
            let why = "Waits behind 1 job(s) ahead in the queue.";
            let job = queued(ticket, Kind::Jest, "jt.sh --rdb real-db/cart", why);
            shared.lock().sched.queue.push(job);
        }
        for width in (400..=1600).step_by(20) {
            let ctx = egui::Context::default();
            let (drawn, _) = draw(&mut app, &ctx, JOBS_PAGE, width as f32);
            has(
                &drawn,
                &["1 job running, 5 waiting", "cores busy", "Waiting"],
            );
        }
    }

    /// E2 to E6: the sentence, the machine, the categories, the order with its reasons, and what finished.
    #[test]
    fn the_jobs_page_shows_the_machine_the_jobs_and_what_needs_a_look() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        for width in [1200.0, 420.0] {
            let (drawn, _) = draw(&mut app, &ctx, JOBS_PAGE, width);
            has(
                &drawn,
                &[
                    "1 job running, 1 waiting",
                    "Memory is full: 12 Claude programs use 2 GB.",
                    "I am using the PC",
                    "Pause queue",
                    "cores busy",
                    "GB of memory free",
                    "All\n2\n",
                    "Tests\n6\n",
                    "Checks\n0\n",
                    "Builds\n0\n",
                    "2.6 cores go to test work without a ticket. jest, wB461",
                    "3 processes still run after the job ended. wB466, 1.4 GB",
                    "Running  1 job",
                    "wB471",
                    "Waiting  in this order",
                    "1\n",
                    "Just finished",
                    "2 tests failed",
                    "Last 30 minutes  1 finished, 1 failed",
                    "14 answered from an earlier run, 6 joined the same run. Hit rate 50 %.",
                ],
            );
            assert!(!drawn.contains("Browser checks"), "no empty category");
            assert!(!drawn.contains("Release gate"), "only when one runs");
        }
        app.jobs.picked = Some((873, None));
        let wide = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(
            &wide,
            &[
                "6.2 cores",
                "Waits for free memory",
                "Stop job",
                "3.1 GB",
                "873",
            ],
        );
        shared.lock().load.per_ticket.clear();
        let wide = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&wide, &["- cores"]);
    }

    /// E2: the sentence for a paused queue, a quiet one and a gate that asks.
    #[test]
    fn the_sentence_says_paused_quiet_and_a_gate_that_asks() {
        let (mut app, shared) = app();
        let ctx = egui::Context::default();
        let quiet = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(
            &quiet,
            &[
                "Nothing is running",
                "New jobs start by themselves.",
                "The queue is empty",
                "No team at work",
            ],
        );
        busy(&shared);
        click(&mut app, &ctx, JOBS_PAGE, "Pause queue");
        assert!(shared.lock().sched.paused);
        let paused = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        let about = "1 running job will finish. 1 waits until you resume.";
        has(&paused, &["The queue is paused", about]);
        click(&mut app, &ctx, JOBS_PAGE, "Resume");
        assert!(!shared.lock().sched.paused);
        click(&mut app, &ctx, JOBS_PAGE, "I am using the PC");
        assert!(shared.lock().user_mode_manual);
        let used = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&used, &["You are using the PC: ", "stay free."]);

        {
            let mut c = shared.lock();
            c.sched
                .queue
                .insert(0, queued(990, Kind::Gate, "gate.sh all", ""));
            c.sched.gate_asking = Some(990);
        }
        let asks = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        let title = "A release gate wants the whole PC";
        let about = "wB470 asks. The 2 running jobs would finish first.";
        has(&asks, &[title, about, "Later, 30 min", "Start the gate"]);
        assert!(!asks.contains("Pause queue"));
        click(&mut app, &ctx, JOBS_PAGE, "Later, 30 min");
        assert!(shared.gate_asking().is_none());
    }

    /// E3 and E8: a name shows only its jobs; "Other programs" shows what it consists of.
    #[test]
    fn a_name_under_the_squares_filters_the_list() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        click(&mut app, &ctx, JOBS_PAGE, "Checks");
        let checks = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(
            &checks,
            &["No checks right now", "Types, lint and the rule scripts"],
        );
        assert!(!checks.contains("Just finished"));
        click(&mut app, &ctx, JOBS_PAGE, "Builds");
        click(&mut app, &ctx, JOBS_PAGE, "Build  wB470");
        let builds = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&builds, &["Build", "Place 1", "Cancel job"]);
        assert!(!builds.contains("wB471"));

        click(&mut app, &ctx, JOBS_PAGE, "Other programs");
        for width in [1200.0, 420.0] {
            let other = draw(&mut app, &ctx, JOBS_PAGE, width).0;
            has(
                &other,
                &[
                    "not jobs of Slipway",
                    "jest without a ticket  Runs in wB461, 3 processes",
                    "1.2 GB\n2.6 cores\n",
                    "Claude  The chats themselves, 12 processes",
                    "Edge",
                ],
            );
            assert!(!other.contains("Stop job"), "no job details here");
        }
        // The note leads to the same place.
        click(&mut app, &ctx, JOBS_PAGE, "All");
        let note = "2.6 cores go to test work without a ticket. jest, wB461";
        click(&mut app, &ctx, JOBS_PAGE, note);
        let other = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&other, &["jest without a ticket"]);
    }

    /// E7: what the details say of a running, a waiting and a failed job, and what their buttons do.
    #[test]
    fn the_details_stop_move_and_cancel_the_picked_job() {
        let jobs = Arc::new(Jobs::default());
        let (mut app, shared) = app_with(Deps {
            proc_ctl: jobs.clone(),
            ..Deps::fake()
        });
        busy(&shared);
        let lint = queued(
            883,
            Kind::Lint,
            "npx eslint src/a.ts",
            "The queue is paused.",
        );
        shared.lock().sched.queue.push(lint);
        shared.set_paused(true);
        let ctx = egui::Context::default();
        click(&mut app, &ctx, JOBS_PAGE, "Rule tests  wB471");
        let first = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(
            &first,
            &["so far. It has no usual time yet.", "Workers\n8", "meta/"],
        );

        click(&mut app, &ctx, JOBS_PAGE, "2 tests failed");
        let failed = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&failed, &["real-db/x.test.ts", "Took\n1:02", "866"]);
        assert!(!failed.contains("Stop job"));

        click(&mut app, &ctx, JOBS_PAGE, "Build  wB470");
        shared.lock().sched.queue[0].why =
            "Needs 3.0 GB of RAM above the 2.0 GB reserve; 2.8 GB is free for it.".into();
        let waiting = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        let why = "Needs 3.0 GB of RAM above the 2.0 GB reserve";
        has(&waiting, &["Place 1", "Has waited", why, "npx next build"]);
        let order = || -> Vec<u64> {
            let c = shared.lock();
            c.sched.queue.iter().map(|q| q.ticket).collect()
        };
        click(&mut app, &ctx, JOBS_PAGE, "Move down");
        assert_eq!(order(), [883, 882]);
        has(&draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0, &["Place 2"]);
        click(&mut app, &ctx, JOBS_PAGE, "Move up");
        assert_eq!(order(), [882, 883]);
        click(&mut app, &ctx, JOBS_PAGE, "Cancel job");
        assert_eq!(order(), [883]);

        // Stopping the running job asks first.
        click(&mut app, &ctx, JOBS_PAGE, "Rule tests  wB471");
        click(&mut app, &ctx, JOBS_PAGE, "Stop job");
        let asks = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(
            &asks,
            &["Stop this job and all it started?", "Keep", "Stop it"],
        );
        click(&mut app, &ctx, JOBS_PAGE, "Keep");
        assert_eq!(shared.lock().sched.running.len(), 1);
        click(&mut app, &ctx, JOBS_PAGE, "Stop job");
        click(&mut app, &ctx, JOBS_PAGE, "Stop it");
        assert!(shared.lock().sched.running.is_empty());
        assert_eq!(
            shared.lock().ribbon.back().unwrap().outcome,
            Outcome::Killed
        );
    }

    /// E10: in a narrow window the details take the place of the list, with a way back.
    #[test]
    fn a_narrow_window_opens_the_details_in_place_of_the_list() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        let list = draw(&mut app, &ctx, JOBS_PAGE, 420.0).0;
        assert!(!list.contains("Stop job"));
        app.jobs.picked = Some((873, None));
        app.jobs.opened = true;
        let details = draw(&mut app, &ctx, JOBS_PAGE, 420.0).0;
        has(&details, &["All jobs", "Stop job", "Ticket\n873"]);
        assert!(!details.contains("Just finished"));
    }

    /// Tickets start at 1 again when the app starts, and the history still lists the jobs from before.
    #[test]
    fn a_job_from_before_the_start_is_not_the_running_one_with_its_ticket() {
        let (mut app, shared) = app();
        busy(&shared);
        let mut old = finished(873, Outcome::Failed, Kind::Lint, "npx eslint src/a.ts");
        (old.start, old.end) = (-92.0, -30.0);
        shared.lock().push_done(old);
        let ctx = egui::Context::default();
        app.jobs.picked = Some((873, None));
        let first = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        assert!(first.contains("Stop job"), "{first}");
        app.jobs.picked = {
            let c = shared.lock();
            let d = c.ribbon.back().unwrap();
            Some(super::jobs::key(d, d.job.as_deref().unwrap()))
        };
        let before = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        has(&before, &["Took\n1:02", "real-db/x.test.ts"]);
        assert!(!before.contains("Stop job"), "{before}");
    }

    /// E6: a failed job stays in "Just finished" after many newer ones.
    #[test]
    fn a_failed_job_stays_in_the_list_after_many_newer_ones() {
        let (mut app, shared) = app();
        let add = |ticket, outcome| {
            let job = finished(ticket, outcome, Kind::Lint, "npx eslint src/a.ts");
            shared.lock().push_done(job);
        };
        add(1, Outcome::Failed);
        (2..20).for_each(|t| add(t, Outcome::Passed));
        let ctx = egui::Context::default();
        let drawn = draw(&mut app, &ctx, JOBS_PAGE, 1200.0).0;
        assert_eq!(drawn.matches("2 tests failed").count(), 1, "{drawn}");
        assert!(drawn.matches("No faults").count() >= 8, "{drawn}");
    }

    #[test]
    fn the_databases_page_shows_each_one_its_load_and_what_happened() {
        let (mut app, shared) = app();
        busy(&shared);
        let ctx = egui::Context::default();
        for width in [1000.0, 420.0] {
            has(
                &draw(&mut app, &ctx, DATABASES_PAGE, width).0,
                &[
                    "0 of 1 test database is in use",
                    "They start when a job needs one",
                    "Start a database early",
                    "Database 1",
                    "Ready, stops in 11 min",
                    "MySQL 3308, Redis 6380",
                    "0.4 cores, 780 MB, up for 1:12:40",
                    "A job holds this lane",
                    "Stop",
                    "Last 30 minutes",
                    "at most 0.4 cores",
                    "Earlier",
                    "Started Database 1 on demand",
                ],
            );
        }
    }

    #[test]
    fn a_page_redraws_once_a_second_only_while_a_job_runs_or_waits() {
        let (mut app, shared) = app();
        let ctx = egui::Context::default();
        assert_eq!(
            draw(&mut app, &ctx, JOBS_PAGE, 1000.0).1,
            Duration::from_secs(5)
        );
        // A state change asks for a frame at once.
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = asked.clone();
        ctx.set_request_repaint_callback(move |info| {
            if info.delay.is_zero() {
                count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
        shared.set_paused(true);
        assert!(asked.load(std::sync::atomic::Ordering::SeqCst) > 0);
        busy(&shared);
        let delay = draw(&mut app, &ctx, JOBS_PAGE, 1000.0).1;
        // egui takes the expected frame time off the delay.
        assert!(
            delay > Duration::from_millis(900) && delay <= Duration::from_secs(1),
            "{delay:?}"
        );
    }

    #[test]
    fn the_clock_reads_as_the_pages_show_it() {
        assert_eq!(clock(5.0), "0:05");
        assert_eq!(clock(720.0), "12:00");
        assert_eq!(clock(4360.0), "1:12:40");
    }

    /// One frame of `page` with `events`: every text drawn and the middle of it.
    fn frame(
        app: &mut TestdeckApp,
        ctx: &egui::Context,
        page: usize,
        events: Vec<egui::Event>,
    ) -> Vec<(String, egui::Pos2)> {
        crate::style::apply(ctx);
        fn texts(shape: &egui::Shape, out: &mut Vec<(String, egui::Pos2)>) {
            match shape {
                egui::Shape::Text(t) => {
                    let middle = t.pos + t.galley.rect.center().to_vec2();
                    out.push((t.galley.text().to_string(), middle));
                }
                egui::Shape::Vec(v) => v.iter().for_each(|s| texts(s, out)),
                _ => {}
            }
        }
        let raw = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(
                egui::Pos2::ZERO,
                egui::vec2(1200.0, 6000.0),
            )),
            events,
            // Short enough between press and release to be a click, long enough between two clicks not to be a double one.
            time: Some(ctx.input(|i| i.time) + 0.1),
            ..Default::default()
        };
        let mut output = ctx.run_ui(raw, |ui| {
            app.controls(ui, page);
            app.show(ui, page, None);
        });
        output.textures_delta.clear();
        let mut out = Vec::new();
        output.shapes.iter().for_each(|c| texts(&c.shape, &mut out));
        out
    }

    /// Clicks the first place that shows exactly `text`, with the pointer events a mouse sends.
    #[track_caller]
    fn click(app: &mut TestdeckApp, ctx: &egui::Context, page: usize, text: &str) {
        frame(app, ctx, page, Vec::new());
        let drawn = frame(app, ctx, page, Vec::new());
        let found = drawn.iter().find(|(t, _)| t == text);
        let pos = found.unwrap_or_else(|| panic!("{text:?} is not drawn: {drawn:?}"));
        press(app, ctx, page, pos.1);
    }

    /// Clicks the switch at the right edge of the row `name` (the window of `frame` is 1200 wide, without a margin).
    #[track_caller]
    fn app_switch(app: &mut TestdeckApp, ctx: &egui::Context, page: usize, name: &str) {
        let drawn = frame(app, ctx, page, Vec::new());
        let row = drawn.iter().find(|(t, _)| t == name).unwrap();
        press(
            app,
            ctx,
            page,
            egui::pos2(
                1200.0 - super::theme::PAD - super::theme::TOGGLE.x / 2.0,
                row.1.y + 5.0,
            ),
        );
    }

    fn press(app: &mut TestdeckApp, ctx: &egui::Context, page: usize, pos: egui::Pos2) {
        let button = |pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Default::default(),
        };
        frame(app, ctx, page, vec![egui::Event::PointerMoved(pos)]);
        frame(app, ctx, page, vec![button(true)]);
        frame(app, ctx, page, vec![button(false)]);
        frame(app, ctx, page, Vec::new());
    }

    /// Jobs that keep one process until ended, and a record of what the buttons asked for.
    #[derive(Default)]
    struct Jobs(std::sync::Mutex<Vec<String>>);

    impl crate::state::ProcCtl for Jobs {
        fn is_alive(&self, _win_pid: u32) -> bool {
            false
        }
        fn usage(&self, _t: u64) -> Option<crate::state::Usage> {
            Some(crate::state::Usage {
                cpu_secs: 0.0,
                ram_bytes: 1 << 20,
                processes: 1,
                native: true,
            })
        }
        fn limit(&self, t: u64, _affinity: u64, _below_normal: bool) -> bool {
            self.0.lock().unwrap().push(format!("unlimit {t}"));
            true
        }
        fn end_job(&self, t: u64) {
            self.0.lock().unwrap().push(format!("end {t}"));
        }
    }

    #[test]
    fn the_cleanup_buttons_do_what_they_say() {
        let jobs = Arc::new(Jobs::default());
        let (mut app, shared) = app_with(Deps {
            proc_ctl: jobs.clone(),
            ..Deps::fake()
        });
        let dir = scratch(&mut app, "click");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        app.orphans.seed(Vec::new());
        for ticket in [11, 12] {
            shared.lock().ended.push(Leftover {
                ticket,
                requester: "me".into(),
                command: "jest".into(),
                win_pid: None,
                // Long past the grace, so a Kill's own sweep keeps it listed.
                ended_at: -1000.0,
                reason: crate::scheduler::EndReason::Released,
                listed: true,
                ignored: false,
                processes: 1,
                ram_mb: 1.0,
                client_alive: false,
            });
        }
        let listed = || -> Vec<u64> { shared.lock().leftovers().map(|e| e.ticket).collect() };
        draw_when(&mut app, CLEANUP_PAGE, 1200.0, |a| a.disk.ready());
        let ctx = egui::Context::default();

        click(&mut app, &ctx, CLEANUP_PAGE, "Stop them");
        assert_eq!(listed(), [12]);
        assert_eq!(*jobs.0.lock().unwrap(), ["end 11"]);
        click(&mut app, &ctx, CLEANUP_PAGE, "Leave");
        assert!(listed().is_empty());
        assert_eq!(*jobs.0.lock().unwrap(), ["end 11", "unlimit 12"]);

        assert!(!shared.lock().config.kill_leftovers);
        app_switch(&mut app, &ctx, CLEANUP_PAGE, "Stop them automatically");
        assert!(shared.lock().config.kill_leftovers);

        let cache = dir.join("temp/jest_cache");
        click(&mut app, &ctx, CLEANUP_PAGE, "Clean up 2 KB");
        assert!(cache.exists(), "nothing is deleted before the question");
        click(&mut app, &ctx, CLEANUP_PAGE, "Delete");
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        // It is renamed before it is deleted.
        let rest = crate::removal::removed_name(&cache);
        while cache.exists() || rest.exists() {
            assert!(
                std::time::Instant::now() < deadline,
                "Delete did not delete"
            );
            std::thread::yield_now();
        }
        let left = std::fs::read_dir(dir.join("temp")).unwrap().count();
        assert_eq!(left, 1, "the young run folder stays");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_worktree_with_work_goes_only_after_the_second_question() {
        let yard = crate::worktrees::tests::Yard::new("ui");
        let tree = yard.tree("w7");
        let finished = yard.idle("w8");
        std::fs::write(tree.join("new.js"), "x").unwrap();
        let (mut app, shared) = app_with(Deps {
            lanes: Arc::new(yard.pc()),
            ..Deps::fake()
        });
        let dir = scratch(&mut app, "trees");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        app.orphans.seed(Vec::new());
        shared.lock().config_path = Some(dir.join("config.toml"));
        // The shared install lost something: the automatic run leaves every worktree.
        shared.lock().config.auto_remove = true;
        shared.lock().removals.stopped = Some("jest is gone from the shared install".into());
        crate::leftovers::auto_remove(&shared, &dir.join("temp"), &[]);
        assert!(finished.exists() && shared.lock().removals.last.is_some());
        let drawn = draw_when(&mut app, CLEANUP_PAGE, 1200.0, looked).0;
        has(
            &drawn,
            &[
                "w7",
                "1 file git does not know",
                "Remove",
                "wShared",
                "4 worktrees",
                "jest is gone from the shared install",
                "Goes at the next cleanup",
            ],
        );
        let ctx = egui::Context::default();
        click(&mut app, &ctx, CLEANUP_PAGE, "Remove");
        assert!(tree.exists(), "nothing is deleted before the question");
        click(&mut app, &ctx, CLEANUP_PAGE, "Keep");
        click(&mut app, &ctx, CLEANUP_PAGE, "Remove");
        click(&mut app, &ctx, CLEANUP_PAGE, "Delete");
        let done = |a: &TestdeckApp| looked(a) && !a.hub.shared.lock().look.note.is_empty();
        let drawn = draw_when(&mut app, CLEANUP_PAGE, 1200.0, done).0;
        has(
            &drawn,
            &["Removed w7: branch batch/w7 deleted", "3 worktrees"],
        );
        assert!(!tree.exists());
        let log = std::fs::read_to_string(dir.join("removed.log")).unwrap();
        assert!(
            log.contains("w7") && log.contains("removed by you"),
            "{log}"
        );
        // Nothing wrong: the automatic run takes the finished one.
        shared.lock().removals.stopped = None;
        crate::leftovers::auto_remove(&shared, &dir.join("temp"), &[]);
        assert!(!finished.exists());
        let log = std::fs::read_to_string(dir.join("removed.log")).unwrap();
        assert!(
            log.contains("w8") && log.contains("worktree: All its commits"),
            "{log}"
        );
    }

    #[test]
    fn a_typed_flaky_suite_is_saved_when_the_box_or_the_page_is_left() {
        let (mut app, shared) = app();
        let dir = scratch(&mut app, "flaky");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        let saved = dir.join("config.toml");
        {
            let mut c = shared.lock();
            c.config.flaky_suites = vec!["alpha".into()];
            c.config_path = Some(saved.clone());
        }
        let ctx = egui::Context::default();
        let flaky = || shared.lock().config.flaky_suites.join(",");
        let type_x = |app: &mut TestdeckApp| {
            let before = flaky();
            click(app, &ctx, SETTINGS_PAGE, &before);
            let _ = std::fs::remove_file(&saved);
            frame(
                app,
                &ctx,
                SETTINGS_PAGE,
                vec![egui::Event::Text("x".into())],
            );
            frame(app, &ctx, SETTINGS_PAGE, Vec::new());
            assert_eq!(flaky(), before, "not applied while typing");
            assert!(!saved.exists(), "not saved while typing");
        };
        let assert_saved = |count: usize| {
            assert_eq!(flaky().matches('x').count(), count, "{}", flaky());
            let on_disk = crate::config::Config::load(&saved).unwrap();
            assert_eq!(on_disk.flaky_suites.join(","), flaky());
        };

        type_x(&mut app);
        click(&mut app, &ctx, SETTINGS_PAGE, "Lists of tests");
        assert_saved(1);

        type_x(&mut app);
        frame(&mut app, &ctx, JOBS_PAGE, Vec::new());
        assert_saved(2);

        type_x(&mut app);
        drop(app);
        assert_saved(3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
