//! Settings, saved to `config.toml` in Slipway's data folder and applied live.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Logical CPU threads of this PC.
pub fn threads() -> u32 {
    std::thread::available_parallelism().map_or(1, |n| n.get() as u32)
}

/// The colours of the window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    #[default]
    Windows,
    Light,
    Dark,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub port: u16,
    // The limits: Slipway sets them itself (`set_limits`, owner 2026-12-22), so they are not in config.toml and an old
    // file that has them is read without them.
    /// RAM each worker of a run that names its own worker count, and of a gate, is expected to need.
    #[serde(skip)]
    pub ram_per_worker_gb: f32,
    /// RAM a lint, type check or build that was never measured is expected to need.
    #[serde(skip)]
    pub ram_flat_gb: f32,
    /// RAM a script is expected to need when neither it nor one like it was measured.
    #[serde(skip)]
    pub ram_script_gb: f32,
    /// Most workers one job gets. A real-database run (`rdb`) that names no number of its own gets at most 8, and so does
    /// a build or another job that is no jest run; a cargo job gets more when the RAM carries it (`scheduler.rs`).
    #[serde(skip)]
    pub max_workers_per_job: u32,
    /// Cores kept for the owner: no job but the gate runs on them, and none reserves them.
    #[serde(skip)]
    pub cores_reserved: u32,
    /// Cores kept free while "I am using this PC" is on, when that is more.
    #[serde(skip)]
    pub cores_reserved_user: u32,
    /// Percent; new jobs wait from this 10 s CPU average.
    #[serde(skip)]
    pub cpu_threshold: f32,
    /// RAM kept free: a new job's expected RAM must fit above it.
    #[serde(skip)]
    pub ram_free_min_gb: f32,
    /// When free RAM stays below this, the newest job that can start again is stopped and lines up at the head.
    #[serde(skip)]
    pub ram_kill_free_gb: f32,
    /// A job with almost no CPU use and no log output for this long is marked stalled.
    #[serde(skip)]
    pub stall_minutes: u32,
    #[serde(skip)]
    pub heartbeat_timeout_secs: u64,
    pub gate_exclusive: bool,
    pub gate_first: bool,
    /// Empty means `%TEMP%\jt-slots`, the dir the bash file queue uses.
    pub mirror_dir: String,
    // Phase 2 (PROMPT.md "Phase 2"). Token savers.
    /// Result cache and dedupe of identical jest runs.
    pub cache_enabled: bool,
    pub cache_ttl_hours: u32,
    /// Suites rerun once alone when they are the only failures.
    pub flaky_suites: Vec<String>,
    // Safety and convenience.
    /// End the processes still running 30 s after their job was released, instead of only listing them.
    pub kill_leftovers: bool,
    /// Start a database lane early when a real-DB job waits in the queue and no lane is free.
    pub lane_prewarm: bool,
    /// Toast when a gate, or any run at least this long, ends.
    pub toast_min_minutes: u32,
    /// Gate requests wait for the night window when this is on.
    pub night_window_enabled: bool,
    /// "HH:MM", local time; the window may cross midnight.
    pub night_start: String,
    pub night_end: String,
    /// In user mode, a toast with Allow / Later asks before a gate starts.
    pub gate_ask_in_user_mode: bool,
    /// The Cleanup page warns when jest folders use more than this (GB).
    pub disk_limit_gb: f32,
    /// Remove finished `jt-*` run folders older than 24 hours in the background (every 30 minutes).
    /// On by default; a config.toml that saved `false` keeps it.
    pub disk_auto_clean_jt: bool,
    /// Keep the jest caches under `disk_cache_cap_gb` by deleting the oldest unused cache folder first.
    pub disk_cache_cap_enabled: bool,
    pub disk_cache_cap_gb: f32,
    /// Remove finished git worktrees and temp leftovers (`leftovers.rs`) every 30 minutes.
    pub auto_remove: bool,
    /// How many jobs that use the graphics card run at once.
    pub gpu_jobs: u32,
    /// Light, dark, or what Windows uses.
    pub look: Look,
}

impl Default for Config {
    /// The limits are those of a PC with 32 threads and 32 GB; `load` sets those of this one.
    fn default() -> Self {
        let mut c = Self {
            ram_per_worker_gb: 0.0,
            ram_flat_gb: 0.0,
            ram_script_gb: 0.0,
            max_workers_per_job: 0,
            cores_reserved: 0,
            cores_reserved_user: 0,
            cpu_threshold: 0.0,
            ram_free_min_gb: 0.0,
            ram_kill_free_gb: 0.0,
            stall_minutes: 0,
            heartbeat_timeout_secs: 0,
            port: 47123,
            gate_exclusive: true,
            gate_first: true,
            mirror_dir: String::new(),
            cache_enabled: true,
            cache_ttl_hours: 24,
            flaky_suites: Vec::new(),
            kill_leftovers: false,
            lane_prewarm: true,
            toast_min_minutes: 5,
            night_window_enabled: false,
            night_start: "22:00".into(),
            night_end: "07:00".into(),
            gate_ask_in_user_mode: true,
            disk_limit_gb: 20.0,
            disk_auto_clean_jt: true,
            disk_cache_cap_enabled: false,
            disk_cache_cap_gb: 10.0,
            auto_remove: true,
            look: Look::Windows,
            gpu_jobs: 1,
        };
        c.set_limits(32, 32.0);
        c
    }
}

impl Config {
    pub fn default_path() -> PathBuf {
        crate::data_dir().join("config.toml")
    }

    /// A missing file gives the defaults; a broken one is an error.
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let mut cfg: Self = match std::fs::read_to_string(path) {
            Ok(text) => toml::from_str(&text)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(e) => return Err(e.into()),
        };
        cfg.set_limits(threads(), crate::winproc::ram_gb().unwrap_or(32.0));
        Ok(cfg)
    }

    /// The limits for a PC with so many threads and so much RAM. What a build, type check, lint or script needs is
    /// learned from its last runs; `ram_flat_gb` and `ram_script_gb` count only until one was measured.
    pub fn set_limits(&mut self, threads: u32, ram_gb: f32) {
        // One core is the owner's. "I am using this PC" keeps more.
        self.cores_reserved = 1;
        self.cores_reserved_user = (threads / 8).max(2);
        self.max_workers_per_job = threads.max(1);
        // Only a processor that is full for 10 seconds holds a new job, and for at most 2 minutes. The workers of all jobs are at
        // most 1.5 per core anyway, and the replay of 2026-12-22 waited as long with 85.
        self.cpu_threshold = 100.0;
        // A tenth of the RAM, 3.1 GB on 31 GB: the owner wants more room after the PC froze (#44, cause not proven). It costs
        // waiting: in a replay of 675 jobs on 31 GB, made before this, the median wait was 89 s with 1 GB kept free and 245 s
        // with 2 GB; with 0.5 GB it was 54 s, but no memory was left for 10 minutes instead of 5. 3.1 GB was not replayed.
        self.ram_free_min_gb = (ram_gb / 10.0).clamp(1.0, 4.0);
        self.ram_kill_free_gb = 0.5;
        // Measured: a jest worker and its share of the parent.
        self.ram_per_worker_gb = 0.4;
        self.ram_flat_gb = 3.0;
        self.ram_script_gb = 1.0;
        self.stall_minutes = 10;
        self.heartbeat_timeout_secs = 30;
    }

    /// Round numbers for the tests of the rules, whatever `set_limits` gives.
    #[cfg(test)]
    pub fn round_limits() -> Self {
        Self {
            ram_per_worker_gb: 0.5,
            max_workers_per_job: 16,
            cores_reserved: 2,
            cores_reserved_user: 4,
            cpu_threshold: 85.0,
            ram_free_min_gb: 4.0,
            ram_kill_free_gb: 2.0,
            ..Self::default()
        }
    }

    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // Through a temp file and a rename: a crash mid-write must not leave a broken config.toml (it stops the broker).
        crate::scripts::atomic_write(path, toml::to_string_pretty(self)?.as_bytes())
            .map_err(anyhow::Error::msg)
    }

    pub fn mirror_path(&self) -> PathBuf {
        if self.mirror_dir.is_empty() {
            std::env::temp_dir().join("jt-slots")
        } else {
            PathBuf::from(&self.mirror_dir)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("testdeck-config-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn save_goes_through_a_rename_and_loads_back() {
        let dir = scratch("save");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        let path = dir.join("config.toml");
        let cfg = Config {
            port: 4711,
            ..Config::default()
        };
        cfg.save(&path).unwrap();
        // A crash left a partial temp file from an earlier save: the next save replaces it, the config is whole.
        std::fs::write(dir.join("config.toml.new"), "port = ").unwrap();
        cfg.save(&path).unwrap();
        assert_eq!(Config::load(&path).unwrap().port, 4711);
        assert!(!dir.join("config.toml.new").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn leftovers_are_only_listed_by_default() {
        assert!(!Config::default().kill_leftovers);
    }

    #[test]
    fn old_run_folder_cleanup_is_on_unless_the_saved_config_says_otherwise() {
        assert!(Config::default().disk_auto_clean_jt);
        let dir = scratch("jt");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        std::fs::write(&path, "port = 1\n").unwrap();
        assert!(
            Config::load(&path).unwrap().disk_auto_clean_jt,
            "field missing: the new default"
        );
        std::fs::write(&path, "disk_auto_clean_jt = false\n").unwrap();
        assert!(
            !Config::load(&path).unwrap().disk_auto_clean_jt,
            "saved off stays off"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The owner's file of 2026-12-22 had 0.1 GB per worker and no last resort: such values are neither read nor written.
    #[test]
    fn the_limits_come_from_the_pc_and_never_from_the_file() {
        let dir = scratch("limits");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        let old = "ram_per_worker_gb = 0.1\ncores_reserved = 9\ncpu_threshold = 50.0\nram_kill_free_gb = 0.0\n\
                   auto_user_mode = true\nload_level = 2\nslots = 4\ngate_first = false\n";
        std::fs::write(&path, old).unwrap();
        let c = Config::load(&path).unwrap();
        assert!(!c.gate_first, "a real setting is read");
        let mut pc = Config::default();
        pc.set_limits(threads(), crate::winproc::ram_gb().unwrap());
        pc.gate_first = false;
        assert_eq!(c, pc);
        c.save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        for gone in [
            "ram_per_worker",
            "cores_reserved",
            "cpu_threshold",
            "ram_kill",
            "load_level",
        ] {
            assert!(!text.contains(gone), "{gone} in {text}");
        }
        assert!(text.contains("gate_first = false"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_bigger_pc_gets_more_workers_and_keeps_more_memory_free() {
        let limits = |threads, ram| {
            let mut c = Config::default();
            c.set_limits(threads, ram);
            let cores = (c.cores_reserved, c.cores_reserved_user);
            (cores, c.max_workers_per_job, c.ram_free_min_gb)
        };
        assert_eq!(limits(4, 8.0), ((1, 2), 4, 1.0));
        assert_eq!(limits(8, 16.0), ((1, 2), 8, 1.6));
        assert_eq!(limits(32, 31.0), ((1, 4), 32, 3.1));
        assert_eq!(limits(64, 128.0), ((1, 8), 64, 4.0));
    }
}
