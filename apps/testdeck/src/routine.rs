//! The planned work (core tests, history copies) without an agent. Every 5 minutes `routine.mjs tick` in the folder of
//! team-setup.env says what is due and what is wrong; this thread starts the due jobs, toasts a new problem once and
//! keeps the problems for `slipway status`. All rules are in the script.
use crate::state::AppState;
use crate::worktrees::run;
use std::collections::HashMap;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(5 * 60);
const TICK_TIME: Duration = Duration::from_secs(60);
const SCRIPT: &str = "routine.mjs";
const JOBS: [&str; 3] = ["core", "weekly", "daily"];

#[derive(Debug, Default, PartialEq)]
struct Tick {
    due: Vec<&'static str>,
    /// Key and sentence.
    problems: Vec<(String, String)>,
    /// The sentences that are new.
    news: Vec<String>,
}

fn read(out: &str) -> Tick {
    let mut tick = Tick::default();
    for line in out.lines() {
        let parts: Vec<&str> = line.trim_end().splitn(4, '\t').collect();
        match parts[..] {
            ["DUE", job] => tick.due.extend(JOBS.iter().find(|j| **j == job)),
            ["PROBLEM", key, new, text] => {
                tick.problems.push((key.into(), text.into()));
                if new == "new" {
                    tick.news.push(text.into());
                }
            }
            _ => {}
        }
    }
    tick
}

/// Starts a job without a window and does not wait for it; the script keeps a second run of the same job out.
fn start(script: &Path, job: &str) -> std::io::Result<Child> {
    let mut cmd = Command::new("node");
    cmd.arg(script).args(["run", job]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

/// The thread of the planned work; blocks for ever. Off while there is no script beside team-setup.env.
pub fn watch(s: &AppState) {
    let mut running: HashMap<&str, Child> = HashMap::new();
    loop {
        // First the pause: the app is not up yet, and nothing here is urgent.
        std::thread::sleep(Duration::from_secs(30));
        let script = s.lanes.config_file().map(|f| f.with_file_name(SCRIPT));
        if let Some(script) = script.filter(|p| p.is_file()) {
            let mut cmd = Command::new("node");
            cmd.arg(&script).arg("tick");
            let tick = match run(cmd, TICK_TIME) {
                Ok((0, out)) => read(&out),
                other => {
                    let why = other.map_or_else(|e| e, |(code, _)| format!("it ended with {code}"));
                    let text = format!("The planned work cannot be looked at: {why}.");
                    let new = !s.lock().routine.iter().any(|(k, _)| k == "tick");
                    Tick {
                        due: Vec::new(),
                        problems: vec![("tick".into(), text.clone())],
                        news: new.then_some(text).into_iter().collect(),
                    }
                }
            };
            for text in &tick.news {
                crate::notify::toast("Slipway: planned work", text);
            }
            s.lock().routine = tick.problems;
            running.retain(|_, child| matches!(child.try_wait(), Ok(None)));
            for job in tick.due {
                if !running.contains_key(job) {
                    match start(&script, job) {
                        Ok(child) => {
                            running.insert(job, child);
                        }
                        Err(e) => eprintln!("slipway: the {job} job does not start: {e}"),
                    }
                }
            }
        }
        std::thread::sleep(EVERY - Duration::from_secs(30));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tick_names_due_jobs_and_problems() {
        let tick = read(
            "DUE\tcore\r\nDUE\trm\r\nPROBLEM\tcore-red\tnew\tCore tests are red.\r\nPROBLEM\tstale\told\tNo copy.\nnoise\n",
        );
        assert_eq!(tick.due, ["core"]);
        assert_eq!(tick.problems.len(), 2);
        assert_eq!(
            tick.problems[0],
            ("core-red".into(), "Core tests are red.".into())
        );
        assert_eq!(tick.news, ["Core tests are red."]);
    }
}
