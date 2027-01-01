//! Slipway: a local queue that decides which heavy test and build jobs run now, and shows them. The broker (HTTP on
//! 127.0.0.1, the 1 s tick, the guard) runs on its own threads for as long as the process lives; the window only reads
//! and changes the shared state.
pub mod app;
pub mod autostart;
pub mod broker;
pub mod cache;
pub mod changes;
pub mod clean;
pub mod config;
pub mod folders;
pub mod gpu;
pub mod guard;
pub mod history;
pub mod hold;
pub mod icon;
pub mod instance;
pub mod landing;
pub mod lanes;
pub mod leftovers;
pub mod migrate;
pub mod mirror;
pub mod naming;
pub mod notify;
pub mod orphans;
pub mod others;
pub mod portcheck;
pub mod priority;
pub mod progress;
pub mod projects;
pub mod raster;
pub mod removal;
pub mod routine;
pub mod scheduler;
pub mod scripts;
pub mod staging;
pub mod state;
pub mod steps;
pub mod style;
pub mod summary;
pub mod sysmon;
pub mod tray;
pub mod ui;
pub mod window;
pub mod winproc;
pub mod workflows;
pub mod worktrees;

use config::Config;
use history::History;
use state::{AppState, Deps, Shared};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// The pages, in the order of the bar.
pub const PAGES: [&str; 5] = ["Jobs", "Workflows", "Databases", "Cleanup", "Settings"];
/// The port the scripts use when `TESTDECK_PORT` is not set.
pub const DEFAULT_PORT: u16 = 47123;

/// `%LOCALAPPDATA%\Testdeck`; `TESTDECK_DATA_DIR` moves it (scratch runs and tests).
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("TESTDECK_DATA_DIR") {
        return PathBuf::from(dir);
    }
    std::env::var_os("LOCALAPPDATA")
        .map(|base| PathBuf::from(base).join("Testdeck"))
        .unwrap_or_else(|| std::env::temp_dir().join("Testdeck"))
}

/// Where the first start looks for the data of the Testdeck add-on of Toolboks: `TESTDECK_MIGRATE_FROM` for a scratch
/// run; the real Toolboks folder only when the data folder is the real one.
pub fn migrate_source() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("TESTDECK_MIGRATE_FROM") {
        return Some(PathBuf::from(dir));
    }
    if std::env::var_os("TESTDECK_DATA_DIR").is_some() {
        return None;
    }
    migrate::toolboks_folder()
}

/// What the command line may change.
#[derive(Clone, Debug, Default)]
pub struct Options {
    /// `--port N`: instead of the port in config.toml (0 = any free port, for tests).
    pub port: Option<u16>,
}

/// The running broker: state, history and why it is not listening, if it is not.
pub struct Core {
    pub shared: Shared,
    pub history: Arc<History>,
    /// Set by the broker thread when the port could not be bound.
    pub broker_error: Arc<Mutex<Option<String>>>,
}

/// The port the broker is going to use, read before anything is changed: the command line, else the new folder's
/// config.toml, else the one of the folder the data comes from, else the default.
fn planned_port(opts: &Options, dir: &Path, source: Option<&Path>) -> u16 {
    let in_file = |folder: &Path| -> Option<u16> {
        let text = std::fs::read_to_string(folder.join("config.toml")).ok()?;
        let port = text
            .parse::<toml::Table>()
            .ok()?
            .get("port")?
            .as_integer()?;
        u16::try_from(port).ok()
    };
    opts.port
        .or_else(|| in_file(dir))
        .or_else(|| source.and_then(in_file))
        .unwrap_or(DEFAULT_PORT)
}

/// Starts the queue: one copy per data folder, the port check (a taken port stops here, before anything is copied or
/// created), the one-time copy of the Toolboks add-on's data, config, history and the broker on its own runtime.
/// Never waits for the port, so the first frame comes at once.
pub fn start(opts: &Options) -> anyhow::Result<Core> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir)
        .map_err(|e| anyhow::anyhow!("cannot create {}: {e}", dir.display()))?;
    if !instance::acquire(&dir) {
        anyhow::bail!(
            "Slipway is already running (look for its icon in the tray area of the taskbar). Only one copy can run."
        );
    }
    let source = migrate_source();
    if let Some(reason) = portcheck::check(planned_port(opts, &dir, source.as_deref())) {
        anyhow::bail!(reason);
    }
    if let Some(old) = &source {
        match migrate::first_start(old, &dir) {
            Ok(migrate::Outcome::Copied { copied, kept }) => eprintln!(
                "slipway: copied {} from {} (kept {} the new folder already had)",
                copied.join(", "),
                old.display(),
                kept.len()
            ),
            Ok(_) => {}
            Err(e) => eprintln!(
                "slipway: could not copy the old data from {}: {e}",
                old.display()
            ),
        }
    }
    let path = Config::default_path();
    let mut config = Config::load(&path)
        .map_err(|e| anyhow::anyhow!("cannot read {}: {e:#}", path.display()))?;
    if let Some(port) = opts.port {
        config.port = port;
    }
    let history = Arc::new(History::open(&History::path_beside(&path))?);
    // A scratch run (`TESTDECK_DATA_DIR`, the tests) must not start or stop the machine's lanes.
    let lane_host: Arc<dyn lanes::Host> = if std::env::var_os("TESTDECK_DATA_DIR").is_some() {
        Arc::new(lanes::NoLanes)
    } else {
        Arc::new(lanes::GateHost)
    };
    let deps = Deps {
        lanes: lane_host,
        proc_ctl: Arc::new(winproc::WinProc),
        sink: history.clone(),
        load: Box::new(sysmon::SysMon::default()),
        procs: others::ProcSampler::system(),
    };
    let shared = AppState::new(config, Some(path), deps);
    // The projects: the machine's own, and where jobs ran lately.
    let mut projects = (*projects::current(&shared)).clone();
    projects.ignore(&std::env::temp_dir());
    for cwd in history.cwds_since(shared.to_unix(0.0) - projects::REMEMBERED_SECS) {
        projects.see(&cwd);
    }
    shared.lock().projects = Arc::new(projects);
    // The usual durations, read once; every job that ends is added in memory.
    let (stats, peaks) = (history.job_averages(), history.job_peaks());
    let recent = history.recent(shared.to_unix(0.0) - state::RIBBON_SECS, 100);
    {
        let mut c = shared.lock();
        (c.job_stats, c.job_peaks) = (stats, peaks);
        for job in recent {
            c.push_done(state::Done::of(Arc::new(job), shared.to_unix(0.0)));
        }
    }
    // Every 30 minutes: the automatic jest folder cleanup (old run folders on by default, the cache cap off), then the
    // finished worktrees and other leftovers.
    let (s, h) = (shared.clone(), history.clone());
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(30 * 60));
        let (temp, jobs) = (removal::own_temp_folder(), h.job_paths());
        if temp.is_none() {
            eprintln!("slipway: {}", removal::NO_TEMP);
        }
        if let Some(o) = temp
            .as_ref()
            .and_then(|t| folders::auto_clean(&s, t, &jobs))
        {
            if !o.removed.is_empty() || !o.failed.is_empty() {
                eprintln!(
                    "slipway: disk cleanup freed {} MB in {} folders, {} kept or failed",
                    o.freed >> 20,
                    o.removed.len(),
                    o.failed.len()
                );
            }
        }
        // The finished worktrees go also without a temp folder; in an empty path nothing is looked for.
        leftovers::auto_remove(&s, &temp.unwrap_or_default(), &jobs);
    });
    // The first look takes minutes on a full disk: made now, `slipway clean` and the Cleanup page have it when somebody asks.
    clean::start(&shared, |_| None);
    lanes::spawn_poller(shared.clone());
    let s = shared.clone();
    std::thread::spawn(move || staging::watch(&s));
    let s = shared.clone();
    std::thread::spawn(move || routine::watch(&s));
    changes::load(&shared);
    let s = shared.clone();
    std::thread::spawn(move || changes::watch(&s));
    let broker_error = Arc::new(Mutex::new(None));
    let (s, err) = (shared.clone(), broker_error.clone());
    std::thread::spawn(move || {
        let fail = |e: String| {
            eprintln!("slipway: {e}");
            *err.lock().unwrap_or_else(|p| p.into_inner()) = Some(e);
        };
        // Two workers serve a loopback broker; one per logical core only costs idle memory.
        let rt = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
        {
            Ok(rt) => rt,
            Err(e) => return fail(format!("cannot start the broker runtime: {e}")),
        };
        rt.block_on(async move {
            match broker::start(s).await {
                Ok(port) => {
                    eprintln!("slipway: listening on 127.0.0.1:{port}");
                    std::future::pending::<()>().await
                }
                Err(e) => fail(format!(
                    "the broker cannot listen: {e:#}. Agents use the file queue until it can."
                )),
            }
        });
    });
    Ok(Core {
        shared,
        history,
        broker_error,
    })
}

impl Drop for Core {
    /// The window said quit: running jobs must not keep limits nobody will lift.
    fn drop(&mut self) {
        self.shared.lift_limits();
    }
}
