//! Settings, saved to `config.toml` in Testdeck's data folder and applied live.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// The test load slider, lightest first. Each preset sets the four admission limits from this PC's thread count.
pub const LOAD_LEVELS: [&str; 4] = ["Light", "Medium", "High", "Heavy"];

/// Logical CPU threads of this PC.
pub fn threads() -> u32 {
    std::thread::available_parallelism().map_or(1, |n| n.get() as u32)
}

/// The values the settings had before `DEFAULTS_VERSION` 1: a copied config that still holds exactly these gets the
/// new defaults once (a value anybody changed is kept).
const OLD_RAM_PER_WORKER_GB: f32 = 0.75;
const OLD_MAX_WORKERS_PER_JOB: u32 = 8;
/// 1: RAM per worker 0.5 GB and no cap of 8 workers per jest run.
const DEFAULTS_VERSION: u32 = 1;

fn no_defaults_version() -> u32 {
    0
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
    /// Free RAM each worker is expected to need; a grant gets no more workers than free RAM allows. Measured: 4 jest
    /// workers and their parent used 2.07 GB.
    pub ram_per_worker_gb: f32,
    /// RAM a lint, type check or build that was never measured is expected to need.
    pub ram_flat_gb: f32,
    /// RAM a script is expected to need when neither it nor one like it was measured.
    pub ram_script_gb: f32,
    /// Most workers one job gets. A real-database run (`rdb`) that names no number of its own gets at most 8.
    pub max_workers_per_job: u32,
    /// Cores kept for the owner: no job but the gate runs on them, and none reserves them.
    pub cores_reserved: u32,
    /// Cores kept free while the owner uses the PC, when that is more.
    pub cores_reserved_user: u32,
    /// Percent; new jobs wait from this 10 s CPU average.
    pub cpu_threshold: f32,
    /// RAM kept free: a new job's expected RAM must fit above it.
    pub ram_free_min_gb: f32,
    pub auto_user_mode: bool,
    pub idle_minutes: u32,
    pub gate_exclusive: bool,
    pub gate_first: bool,
    pub heartbeat_timeout_secs: u64,
    /// Empty means `%TEMP%\jt-slots`, the dir the bash file queue uses.
    pub mirror_dir: String,
    // Phase 2 (PROMPT.md "Phase 2"). Token savers.
    /// Result cache and dedupe of identical jest runs.
    pub cache_enabled: bool,
    pub cache_ttl_hours: u32,
    /// Suites rerun once alone when they are the only failures.
    pub flaky_suites: Vec<String>,
    // Safety and convenience.
    /// A job with almost no CPU use and no log output for this long is marked stalled.
    pub stall_minutes: u32,
    /// End the processes still running 30 s after their job was released, instead of only listing them.
    pub kill_leftovers: bool,
    /// Start a database lane early when a real-DB job waits in the queue and no lane is free.
    pub lane_prewarm: bool,
    /// Below this free RAM the newest non-gate job is killed and requeued at the head.
    pub ram_kill_free_gb: f32,
    /// Toast when a gate, or any run at least this long, ends.
    pub toast_min_minutes: u32,
    /// Gate requests wait for the night window when this is on.
    pub night_window_enabled: bool,
    /// "HH:MM", local time; the window may cross midnight.
    pub night_start: String,
    pub night_end: String,
    /// In user mode, a toast with Allow / Later asks before a gate starts.
    pub gate_ask_in_user_mode: bool,
    /// The test load preset (index into `LOAD_LEVELS`) the limits match; None = set by hand. Re-applied on start, so a
    /// preset follows the thread count of the PC it runs on.
    pub load_level: Option<u8>,
    /// The Cleanup page warns when jest folders use more than this (GB).
    pub disk_limit_gb: f32,
    /// Remove finished `jt-*` run folders older than 24 hours in the background (every 30 minutes).
    /// On by default; a config.toml that saved `false` keeps it.
    pub disk_auto_clean_jt: bool,
    /// Keep the jest caches under `disk_cache_cap_gb` by deleting the oldest unused cache folder first.
    pub disk_cache_cap_enabled: bool,
    pub disk_cache_cap_gb: f32,
    /// Light, dark, or what Windows uses.
    pub look: Look,
    /// Which set of defaults this file was last upgraded to; a file without the field is from before the numbering,
    /// so 0 (not the current number). Written by `load`; see `DEFAULTS_VERSION`.
    #[serde(default = "no_defaults_version")]
    pub defaults_version: u32,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: 47123,
            ram_per_worker_gb: 0.5,
            ram_flat_gb: 3.0,
            ram_script_gb: 1.0,
            max_workers_per_job: 16,
            cores_reserved: 2,
            cores_reserved_user: 4,
            cpu_threshold: 85.0,
            ram_free_min_gb: 4.0,
            auto_user_mode: true,
            idle_minutes: 5,
            gate_exclusive: true,
            gate_first: true,
            heartbeat_timeout_secs: 30,
            mirror_dir: String::new(),
            cache_enabled: true,
            cache_ttl_hours: 24,
            flaky_suites: Vec::new(),
            stall_minutes: 10,
            kill_leftovers: false,
            lane_prewarm: true,
            ram_kill_free_gb: 2.0,
            toast_min_minutes: 5,
            night_window_enabled: false,
            night_start: "22:00".into(),
            night_end: "07:00".into(),
            gate_ask_in_user_mode: true,
            load_level: None,
            disk_limit_gb: 20.0,
            disk_auto_clean_jt: true,
            disk_cache_cap_enabled: false,
            disk_cache_cap_gb: 10.0,
            look: Look::Windows,
            defaults_version: DEFAULTS_VERSION,
        }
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
        let upgraded = cfg.upgrade_defaults();
        if let Some(level) = cfg.load_level {
            cfg.set_load(level, threads());
        }
        // Written at once, so the upgrade happens once: a value set to the old default by hand afterwards stays.
        if upgraded && path.is_file() {
            if let Err(e) = cfg.save(path) {
                eprintln!(
                    "testdeck: cannot save the upgraded {}: {e:#}",
                    path.display()
                );
            }
        }
        Ok(cfg)
    }

    /// Moves a config from before `DEFAULTS_VERSION` to the new defaults, once: RAM per worker 0.75 -> 0.5 GB and
    /// 8 workers per run -> the new default, each only when it holds exactly the old default. Any other value stays.
    /// Returns whether the file needs saving.
    fn upgrade_defaults(&mut self) -> bool {
        if self.defaults_version >= DEFAULTS_VERSION {
            return false;
        }
        if (self.ram_per_worker_gb - OLD_RAM_PER_WORKER_GB).abs() < 1e-6 {
            self.ram_per_worker_gb = Self::default().ram_per_worker_gb;
        }
        if self.max_workers_per_job == OLD_MAX_WORKERS_PER_JOB {
            self.max_workers_per_job = Self::default().max_workers_per_job;
        }
        self.defaults_version = DEFAULTS_VERSION;
        true
    }

    /// Sets the four admission limits of a test load preset, scaled to `threads` logical CPU threads: cores kept
    /// for the owner, CPU limit for new jobs, RAM reserve and workers per job (the free cores and RAM still decide).
    pub fn set_load(&mut self, level: u8, threads: u32) {
        let t = threads.max(1);
        let (cores, cpu, ram, workers) = match level {
            0 => (t - (t / 4).max(1), 60.0, 6.0, 4),
            1 => (t - (t / 2).max(1), 80.0, 4.0, 8),
            2 => (2.min(t - 1), 95.0, 3.0, 16),
            _ => (0, 100.0, 2.0, 16),
        };
        self.cores_reserved = cores;
        self.cpu_threshold = cpu;
        self.ram_free_min_gb = ram;
        self.max_workers_per_job = workers;
        self.load_level = Some(level.min(3));
    }

    /// The preset these limits match, if any.
    pub fn matching_load(&self, threads: u32) -> Option<u8> {
        let limits = |c: &Self| {
            (
                c.cores_reserved,
                c.cpu_threshold,
                c.ram_free_min_gb,
                c.max_workers_per_job,
            )
        };
        (0..LOAD_LEVELS.len() as u8).find(|&l| {
            let mut c = self.clone();
            c.set_load(l, threads);
            limits(&c) == limits(self)
        })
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
    fn an_old_config_with_the_slot_settings_loads_and_keeps_its_preset() {
        let dir = scratch("old");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        std::fs::write(
            &path,
            "slots = 4\ntsc_slots = 3\nworker_budget = 30\nidle_boost = true\ncpu_cap = false\n\
             workers_user_mode = 2\nworkers_user_mode_idle = false\nload_level = 2\n",
        )
        .unwrap();
        let c = Config::load(&path).unwrap();
        assert_eq!(c.load_level, Some(2));
        assert_eq!((c.cpu_threshold, c.ram_free_min_gb), (95.0, 3.0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_preset_sets_four_limits_and_is_recognised() {
        let mut c = Config::default();
        c.set_load(2, 32);
        assert_eq!(
            (
                c.cores_reserved,
                c.cpu_threshold,
                c.ram_free_min_gb,
                c.max_workers_per_job
            ),
            (2, 95.0, 3.0, 16)
        );
        assert_eq!(c.matching_load(32), Some(2));
        c.max_workers_per_job = 7;
        assert_eq!(c.matching_load(32), None);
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

    /// E5b: the default is 0.5 GB per worker; a copied config that holds exactly the old default 0.75 gets 0.5 once,
    /// any other value stays, and the file says it was upgraded so a later 0.75 set by hand is kept.
    #[test]
    fn e5b_ram_per_worker_is_half_a_gb_and_the_old_default_moves_once() {
        assert_eq!(Config::default().ram_per_worker_gb, 0.5);
        let dir = scratch("ram");
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        let ram = |p: &Path| Config::load(p).unwrap().ram_per_worker_gb;

        std::fs::write(&path, "ram_per_worker_gb = 0.75\nmax_workers_per_job = 8\n").unwrap();
        let c = Config::load(&path).unwrap();
        assert_eq!((c.ram_per_worker_gb, c.max_workers_per_job), (0.5, 16));
        // Once: the file was rewritten as upgraded, and a hand edit back to 0.75 is kept from now on.
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("defaults_version = 1"));
        let mut again = Config::load(&path).unwrap();
        again.ram_per_worker_gb = 0.75;
        again.save(&path).unwrap();
        assert_eq!(ram(&path), 0.75);

        // Any other value is the user's and stays.
        std::fs::write(&path, "ram_per_worker_gb = 0.9\nmax_workers_per_job = 6\n").unwrap();
        let c = Config::load(&path).unwrap();
        assert_eq!((c.ram_per_worker_gb, c.max_workers_per_job), (0.9, 6));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
