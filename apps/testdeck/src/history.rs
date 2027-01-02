//! Job history in SQLite (`history.db` in Slipway's data folder): one row per ended job, one row per failing suite.
use crate::naming;
use crate::scheduler::{EndReason, Kind};
use crate::state::{FinishedJob, JobSink};
use anyhow::Context;
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket INTEGER NOT NULL,
    kind TEXT NOT NULL,
    requester TEXT NOT NULL,
    command TEXT NOT NULL,
    cwd TEXT NOT NULL,
    workers INTEGER NOT NULL,
    started_unix REAL NOT NULL,
    ended_unix REAL NOT NULL,
    duration_secs REAL NOT NULL,
    exit_code INTEGER,
    end_reason TEXT NOT NULL,
    passed INTEGER,
    failed INTEGER,
    suites_total INTEGER,
    failing_suites TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS jobs_command ON jobs (command, id);
CREATE INDEX IF NOT EXISTS jobs_ended ON jobs (ended_unix);
CREATE TABLE IF NOT EXISTS job_suites (
    job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    suite TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_suites_suite ON job_suites (suite);
";

pub fn kind_str(k: Kind) -> &'static str {
    match k {
        Kind::Jest => "jest",
        Kind::Build => "build",
        Kind::Tsc => "tsc",
        Kind::Lint => "lint",
        Kind::Script => "script",
        Kind::Gate => "gate",
    }
}

/// The run uses a real-database lane: the client says so, or (older clients) the command does.
pub fn is_rdb(flag: bool, command: &str) -> bool {
    flag || command.contains(" --rdb")
}

/// How many peaks of a lint, type check or build are kept; the highest of them is what it reserves.
const PEAK_RUNS: usize = 5;

/// Adds a peak (GB) to the last ones of the same work.
pub fn add_peak(peaks: &mut Vec<f32>, gb: f32) {
    peaks.push(gb);
    if peaks.len() > PEAK_RUNS {
        peaks.remove(0);
    }
}

/// How many runs an average goes back to, more or less: the usual time follows the work as it grows.
const USUAL_RUNS: f64 = 20.0;

/// Adds a run to a (seconds, runs) sum, which holds at most `USUAL_RUNS` runs.
pub fn add_run(sum: &mut (f64, f64), secs: f64) {
    if sum.1 >= USUAL_RUNS {
        *sum = (sum.0 - sum.0 / sum.1, sum.1 - 1.0);
    }
    *sum = (sum.0 + secs, sum.1 + 1.0);
}

fn kind_of(s: &str) -> Option<Kind> {
    [
        Kind::Jest,
        Kind::Build,
        Kind::Tsc,
        Kind::Lint,
        Kind::Script,
        Kind::Gate,
    ]
    .into_iter()
    .find(|&k| kind_str(k) == s)
}

fn reason_str(r: EndReason) -> &'static str {
    match r {
        EndReason::Released => "released",
        EndReason::Stale => "stale",
        EndReason::Killed => "killed",
        EndReason::Requeued => "requeued",
    }
}

const REASONS: [EndReason; 4] = [
    EndReason::Released,
    EndReason::Stale,
    EndReason::Killed,
    EndReason::Requeued,
];

pub struct History {
    conn: Mutex<Connection>,
}

impl History {
    /// `history.db` in the folder of the given config file.
    pub fn path_beside(config: &Path) -> PathBuf {
        config.with_file_name("history.db")
    }

    pub fn open(path: &Path) -> anyhow::Result<History> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
        }
        let conn = Connection::open(path).with_context(|| format!("open {}", path.display()))?;
        // Foreign keys are per connection; the cascade removes a job's suites with the job.
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.execute_batch(SCHEMA)?;
        // Columns added after the first release; a database that has them already says "duplicate column".
        for column in [
            "label TEXT",
            "rdb INTEGER NOT NULL DEFAULT 0",
            "peak_gb REAL",
        ] {
            if let Err(e) = conn.execute(&format!("ALTER TABLE jobs ADD COLUMN {column}"), []) {
                if !e.to_string().contains("duplicate column") {
                    return Err(e.into());
                }
            }
        }
        Ok(History {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn insert(&self, j: &FinishedJob) -> rusqlite::Result<()> {
        let mut c = self.conn();
        let tx = c.transaction()?;
        let suites = serde_json::to_string(&j.failing_suites).unwrap_or_else(|_| "[]".into());
        tx.execute(
            "INSERT INTO jobs (ticket, kind, requester, command, cwd, workers, started_unix, ended_unix, duration_secs,
                exit_code, end_reason, passed, failed, suites_total, failing_suites, label, rdb, peak_gb)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                j.ticket,
                kind_str(j.kind),
                j.requester,
                j.command,
                j.cwd,
                j.workers,
                j.started_unix,
                j.ended_unix,
                j.duration_secs,
                j.exit_code,
                reason_str(j.end_reason),
                j.passed,
                j.failed,
                j.suites_total,
                suites,
                j.label,
                j.rdb,
                j.peak_gb
            ],
        )?;
        let id = tx.last_insert_rowid();
        for s in &j.failing_suites {
            tx.execute(
                "INSERT INTO job_suites (job_id, suite) VALUES (?1, ?2)",
                params![id, s],
            )?;
        }
        tx.commit()
    }

    /// The jobs that ended since `since_unix`, oldest first, at most the last `limit`: what the window lists as just
    /// finished after a restart.
    pub fn recent(&self, since_unix: f64, limit: usize) -> Vec<FinishedJob> {
        let c = self.conn();
        let run = || -> rusqlite::Result<Vec<FinishedJob>> {
            let mut st = c.prepare_cached(
                "SELECT ticket, kind, requester, command, cwd, workers, started_unix, ended_unix, duration_secs, exit_code,
                    end_reason, passed, failed, suites_total, failing_suites, label, rdb, peak_gb
                 FROM jobs WHERE ended_unix >= ?1 ORDER BY id DESC LIMIT ?2",
            )?;
            let rows = st.query_map(params![since_unix, limit], |r| {
                let reason: String = r.get(10)?;
                let suites: String = r.get(14)?;
                Ok(FinishedJob {
                    ticket: r.get(0)?,
                    kind: true_kind(
                        kind_of(&r.get::<_, String>(1)?).unwrap_or(Kind::Build),
                        &r.get::<_, String>(3)?,
                    ),
                    requester: r.get(2)?,
                    command: r.get(3)?,
                    cwd: r.get(4)?,
                    workers: r.get(5)?,
                    started_unix: r.get(6)?,
                    ended_unix: r.get(7)?,
                    duration_secs: r.get(8)?,
                    exit_code: r.get(9)?,
                    end_reason: REASONS
                        .into_iter()
                        .find(|&e| reason_str(e) == reason)
                        .unwrap_or(EndReason::Released),
                    passed: r.get(11)?,
                    failed: r.get(12)?,
                    suites_total: r.get(13)?,
                    failing_suites: serde_json::from_str(&suites).unwrap_or_default(),
                    label: r.get(15)?,
                    rdb: r.get(16)?,
                    peak_gb: r.get(17)?,
                })
            })?;
            let mut jobs = rows.collect::<rusqlite::Result<Vec<_>>>()?;
            jobs.reverse();
            Ok(jobs)
        };
        log_err("recent", run())
    }

    /// Every folder a job ran in that ended since `since_unix`.
    pub fn cwds_since(&self, since_unix: f64) -> Vec<String> {
        let c = self.conn();
        let run = || -> rusqlite::Result<Vec<String>> {
            let mut st =
                c.prepare_cached("SELECT DISTINCT cwd FROM jobs WHERE ended_unix >= ?1")?;
            let rows = st.query_map([since_unix], |r| r.get(0))?;
            rows.collect()
        };
        log_err("cwds_since", run())
    }

    /// Every distinct cwd with its latest requester, and every distinct command that names a `cacheDirectory`: where
    /// the Cleanup page looks for jest caches.
    pub fn job_paths(&self) -> Vec<crate::folders::JobPath> {
        let c = self.conn();
        let run = || -> rusqlite::Result<Vec<crate::folders::JobPath>> {
            let mut st = c.prepare_cached(
                "SELECT DISTINCT cwd, requester, command FROM jobs
                 WHERE id IN (SELECT MAX(id) FROM jobs GROUP BY cwd) OR command LIKE '%cacheDirectory%'",
            )?;
            let rows = st.query_map([], |r| {
                Ok(crate::folders::JobPath {
                    cwd: r.get(0)?,
                    requester: r.get(1)?,
                    command: r.get(2)?,
                })
            })?;
            rows.collect()
        };
        log_err("job_paths", run())
    }

    /// (seconds, runs) of the released jobs by `naming::usual_key`, oldest first; `lib.rs` reads it into
    /// `Core::job_stats` at start.
    pub fn job_averages(&self) -> HashMap<String, (f64, f64)> {
        let c = self.conn();
        let run = || -> rusqlite::Result<HashMap<String, (f64, f64)>> {
            let mut st = c.prepare_cached(
                "SELECT kind, command, cwd, requester, rdb, duration_secs FROM jobs
                 WHERE end_reason = 'released' ORDER BY id",
            )?;
            let mut rows = st.query([])?;
            let mut sums: HashMap<String, (f64, f64)> = HashMap::new();
            while let Some(r) = rows.next()? {
                if let Some(key) = row_keys(r, naming::usual_key)? {
                    add_run(sums.entry(key).or_default(), r.get(5)?);
                }
            }
            Ok(sums)
        };
        log_err("job_averages", run())
    }

    /// The last peaks (GB) of the released lint, type check, build and script jobs by `naming::peak_keys`.
    pub fn job_peaks(&self) -> HashMap<String, Vec<f32>> {
        let c = self.conn();
        let run = || -> rusqlite::Result<HashMap<String, Vec<f32>>> {
            let mut st = c.prepare_cached(
                "SELECT kind, command, cwd, requester, rdb, peak_gb, workers FROM jobs
                 WHERE end_reason = 'released' AND peak_gb > 0 AND kind IN ('lint', 'tsc', 'build', 'script') ORDER BY id",
            )?;
            let mut rows = st.query([])?;
            let mut peaks: HashMap<String, Vec<f32>> = HashMap::new();
            while let Some(r) = rows.next()? {
                let command: String = r.get(1)?;
                let peak = crate::scheduler::peak_to_learn(&command, r.get(6)?, r.get(5)?);
                for key in row_keys(r, naming::peak_keys)?.unwrap_or_default() {
                    add_peak(peaks.entry(key).or_default(), peak);
                }
            }
            Ok(peaks)
        };
        log_err("job_peaks", run())
    }

    /// The suite count of the newest job of this command that had one (the expected total for progress).
    pub fn last_suite_total(&self, command: &str) -> Option<u32> {
        let c = self.conn();
        let r = c.query_row(
            "SELECT suites_total FROM jobs WHERE command = ?1 AND suites_total > 0 ORDER BY id DESC LIMIT 1",
            params![command],
            |r| r.get::<_, u32>(0),
        );
        match r {
            Ok(n) => Some(n),
            Err(rusqlite::Error::QueryReturnedNoRows) => None,
            Err(e) => {
                eprintln!("slipway: history last_suite_total: {e}");
                None
            }
        }
    }
}

/// `heavy.sh` and older versions call a script a build.
pub fn true_kind(kind: Kind, command: &str) -> Kind {
    match kind {
        Kind::Build if !naming::is_build(command) => Kind::Script,
        _ => kind,
    }
}

/// The keys of a row that starts with kind, command, cwd, requester, rdb; None for an unknown kind.
fn row_keys<T>(
    r: &rusqlite::Row,
    keys: impl Fn(&naming::Work) -> T,
) -> rusqlite::Result<Option<T>> {
    let Some(kind) = kind_of(&r.get::<_, String>(0)?) else {
        return Ok(None);
    };
    let (command, cwd): (String, String) = (r.get(1)?, r.get(2)?);
    let requester: String = r.get(3)?;
    Ok(Some(keys(&naming::Work {
        kind: true_kind(kind, &command),
        command: &command,
        cwd: &cwd,
        requester: &requester,
        label: None,
        rdb: is_rdb(r.get(4)?, &command),
    })))
}

fn log_err<T: Default>(what: &str, r: rusqlite::Result<T>) -> T {
    r.unwrap_or_else(|e| {
        eprintln!("slipway: history {what}: {e}");
        T::default()
    })
}

impl JobSink for History {
    fn last_suite_total(&self, command: &str) -> Option<u32> {
        History::last_suite_total(self, command)
    }

    fn job_paths(&self) -> Vec<crate::folders::JobPath> {
        History::job_paths(self)
    }

    fn record(&self, job: &FinishedJob) {
        if let Err(e) = self.insert(job) {
            eprintln!(
                "slipway: history record failed for ticket {}: {e}",
                job.ticket
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(command: &str, secs: f64, label: Option<&str>) -> FinishedJob {
        FinishedJob {
            ticket: 1,
            kind: Kind::Jest,
            requester: "test".into(),
            command: command.into(),
            cwd: String::new(),
            workers: 1,
            started_unix: 0.0,
            ended_unix: secs,
            duration_secs: secs,
            exit_code: Some(0),
            end_reason: EndReason::Released,
            passed: None,
            failed: None,
            suites_total: None,
            failing_suites: Vec::new(),
            label: label.map(Into::into),
            rdb: false,
            peak_gb: None,
        }
    }

    #[test]
    fn durations_are_averaged_by_command_and_recent_jobs_come_back_from_an_old_database_too() {
        let path = std::env::temp_dir().join(format!("td-history-{}.db", std::process::id()));
        let _scratch_path = crate::mirror::Scratch(path.clone());
        let _ = std::fs::remove_file(&path);
        // A database of an earlier release has no label and rdb columns; the second open finds them added.
        Connection::open(&path)
            .unwrap()
            .execute_batch(SCHEMA)
            .unwrap();
        History::open(&path).unwrap();
        let h = History::open(&path).unwrap();
        // Another checkout's copy of the script is the same work.
        h.record(&job("bash /a/jt.sh --rdb db/a.test.ts", 10.0, None));
        h.record(&job("bash /b/jt.sh --rdb db/a.test.ts", 30.0, None));
        let mut failed = job("npx jest", 100.0, Some("all"));
        (failed.exit_code, failed.end_reason) = (None, EndReason::Killed);
        failed.failing_suites = vec!["a.test.ts".into()];
        h.record(&failed);
        let avg: Vec<f64> = h.job_averages().values().map(|a| a.0 / a.1).collect();
        assert_eq!(avg, [20.0], "a killed run is no usual time");

        let recent = h.recent(20.0, 5);
        let ended: Vec<f64> = recent.iter().map(|j| j.duration_secs).collect();
        assert_eq!(
            ended,
            [30.0, 100.0],
            "oldest first, the first one is too old"
        );
        assert_eq!(recent[1].failing_suites, ["a.test.ts"]);
        assert_eq!(recent[1].end_reason, EndReason::Killed);
        assert_eq!(h.recent(0.0, 1).len(), 1);

        // Old runs fade: after many runs of 40 s the first ones hardly count.
        let mut sum = (1000.0, 1.0);
        (0..100).for_each(|_| add_run(&mut sum, 40.0));
        assert!((sum.0 / sum.1 - 40.0).abs() < 1.0, "{sum:?}");
        drop(h);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn e8_the_peak_ram_of_a_check_is_kept_and_an_old_database_gets_the_column() {
        let path = std::env::temp_dir().join(format!("td-peaks-{}.db", std::process::id()));
        let _scratch_path = crate::mirror::Scratch(path.clone());
        let _ = std::fs::remove_file(&path);
        Connection::open(&path)
            .unwrap()
            .execute_batch(SCHEMA)
            .unwrap();
        let h = History::open(&path).unwrap();
        let lint = |command: &str, peak_gb| FinishedJob {
            kind: Kind::Lint,
            peak_gb,
            ..job(command, 10.0, None)
        };
        // Six runs from two checkouts: the last five count.
        for (i, gb) in [20.0, 1.0, 11.5, 2.0, 3.0, 4.0].into_iter().enumerate() {
            let command = format!("bash /{i}/heavy.sh npm run lint");
            h.record(&lint(&command, Some(gb)));
        }
        h.record(&lint("npm run lint", None));
        h.record(&FinishedJob {
            end_reason: EndReason::Killed,
            ..lint("npm run lint", Some(30.0))
        });
        h.record(&FinishedJob {
            peak_gb: Some(6.0),
            ..job("npx jest", 10.0, None)
        });
        let peaks: Vec<Vec<f32>> = h.job_peaks().into_values().collect();
        assert_eq!(peaks, [vec![1.0, 11.5, 2.0, 3.0, 4.0]]);
        assert_eq!(h.recent(0.0, 1)[0].peak_gb, Some(6.0));
        drop(h);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_peak_of_a_cargo_job_with_extra_threads_is_learned_as_with_8() {
        let path = std::env::temp_dir().join(format!("td-wide-{}.db", std::process::id()));
        let _scratch_path = crate::mirror::Scratch(path.clone());
        let _ = std::fs::remove_file(&path);
        let h = History::open(&path).unwrap();
        for (command, workers, gb) in [("cargo build", 15, 15.0), ("npm run build", 8, 6.0)] {
            h.record(&FinishedJob {
                kind: Kind::Build,
                workers,
                peak_gb: Some(gb),
                ..job(&format!("bash /c/x/heavy.sh {command}"), 10.0, None)
            });
        }
        let mut peaks: Vec<Vec<f32>> = h.job_peaks().into_values().collect();
        peaks.sort_by(|a, b| a[0].total_cmp(&b[0]));
        assert_eq!(peaks, [vec![6.0], vec![8.0]]);
    }

    #[test]
    fn e1_scripts_of_older_versions_teach_what_a_new_one_of_their_folder_needs() {
        let path = std::env::temp_dir().join(format!("td-family-{}.db", std::process::id()));
        let _scratch_path = crate::mirror::Scratch(path.clone());
        let _ = std::fs::remove_file(&path);
        let h = History::open(&path).unwrap();
        for (command, gb) in [
            ("node a1.mjs", 0.9),
            ("node a2.mjs x", 1.4),
            ("npm run build", 6.0),
        ] {
            h.record(&FinishedJob {
                kind: Kind::Build,
                cwd: r"D:\hunt".into(),
                peak_gb: Some(gb),
                ..job(&format!("bash /c/x/heavy.sh {command}"), 10.0, None)
            });
        }
        assert_eq!(h.recent(0.0, 9)[0].kind, Kind::Script);
        assert_eq!(h.recent(0.0, 9)[2].kind, Kind::Build);
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("family"),
            ..Default::default()
        };
        let s = crate::state::AppState::new(config, None, crate::state::Deps::fake());
        let mut c = s.lock();
        c.job_peaks = h.job_peaks();
        for (command, cwd, want) in [
            ("node a2.mjs y", r"D:\hunt", Some(1.4)),
            ("node a2.mjs y", r"D:\else", Some(1.4)),
            ("node a3.mjs", r"D:\hunt", Some(1.4)),
            ("node a3.mjs", r"D:\else", None),
            ("npm run build", r"D:\hunt", Some(6.0)),
        ] {
            let mut req: crate::scheduler::Request = serde_json::from_value(serde_json::json!({
                "kind": "build", "cwd": cwd, "command": format!("bash /c/x/heavy.sh {command}"),
                "requester": "test", "priority": 0
            }))
            .unwrap();
            c.prepare(&mut req);
            assert_eq!(req.ram_gb, want, "{command} in {cwd}");
        }
    }

    #[test]
    fn a_new_script_borrows_from_runs_with_the_same_first_word_before_other_runs_of_its_file() {
        let path = std::env::temp_dir().join(format!("td-word-{}.db", std::process::id()));
        let _scratch_path = crate::mirror::Scratch(path.clone());
        let _ = std::fs::remove_file(&path);
        let h = History::open(&path).unwrap();
        for (command, gb) in [
            ("node /d/a/apps.mjs server", 1.3),
            ("node /d/a/apps.mjs client", 10.75),
            ("bash /d/a/run.sh 59 test -p game", 9.0),
            ("bash /d/a/run.sh 59 check -p game", 2.0),
            ("node /d/a/shot.mjs", 0.5),
            ("node /d/a/shot.mjs all", 7.0),
        ] {
            h.record(&FinishedJob {
                kind: Kind::Script,
                cwd: r"D:\a".into(),
                peak_gb: Some(gb),
                ..job(&format!("bash /c/x/heavy.sh {command}"), 10.0, None)
            });
        }
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("word"),
            ..Default::default()
        };
        let s = crate::state::AppState::new(config, None, crate::state::Deps::fake());
        let mut c = s.lock();
        c.job_peaks = h.job_peaks();
        for (command, want) in [
            ("node /d/b/apps.mjs server", 1.3),
            ("bash -c \"node /d/b/apps.mjs 'server'; echo done\"", 1.3),
            ("node /d/b/apps.mjs --fast 2 client", 10.75),
            ("node /d/b/apps.mjs admin", 10.75),
            ("node /d/b/apps.mjs", 10.75),
            ("bash /d/b/run.sh 141 check -p game --tests", 2.0),
            ("bash /d/b/run.sh 141 test -p ui", 9.0),
            ("node /d/b/shot.mjs 2>&1 | tail all", 0.5),
            ("node /d/a/apps.mjs client", 10.75),
            // The file twice: the word of its first call says nothing about the second.
            (
                "bash -c \"node /d/b/apps.mjs server && node /d/b/apps.mjs client\"",
                10.75,
            ),
            (
                "bash /d/b/run.sh 99 check && bash /d/b/run.sh 99 test -p zz",
                9.0,
            ),
        ] {
            let mut req: crate::scheduler::Request = serde_json::from_value(serde_json::json!({
                "kind": "script", "cwd": r"D:\b", "command": format!("bash /c/x/heavy.sh {command}"),
                "requester": "test", "priority": 0
            }))
            .unwrap();
            c.prepare(&mut req);
            assert_eq!(req.ram_gb, Some(want), "{command}");
        }
    }
}
