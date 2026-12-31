use crate::leftovers::claude_homes;
use crate::state::ProcCtl;
use crate::winproc::WinProc;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const KEEP: Duration = Duration::from_secs(24 * 3600);
const GRACE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Is {
    Running,
    Finished,
    Stopped,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Agent {
    pub name: String,
    pub phase: String,
    pub model: String,
    pub is: Is,
    pub secs: Option<f64>,
    pub tokens: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct Run {
    pub id: String,
    pub name: String,
    pub project: String,
    pub running: bool,
    pub agents: Option<Vec<Agent>>,
    started: SystemTime,
}

#[derive(Deserialize)]
struct Entry {
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "agentId")]
    agent: Option<String>,
    key: Option<String>,
    label: Option<String>,
    phase: Option<String>,
}

struct Started {
    id: String,
    key: Option<String>,
    label: Option<String>,
    phase: Option<String>,
    at: usize,
}

#[derive(Default, Deserialize)]
struct Meta {
    description: Option<String>,
    #[serde(rename = "workflowPhase")]
    phase: Option<String>,
    model: Option<String>,
}

#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    cwd: Option<String>,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    model: Option<String>,
    usage: Option<Usage>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Usage {
    input_tokens: u64,
    cache_creation_input_tokens: u64,
    cache_read_input_tokens: u64,
    output_tokens: u64,
}

#[derive(Deserialize)]
struct Session {
    #[serde(rename = "sessionId")]
    id: String,
    pid: Option<u32>,
    #[serde(rename = "procStart")]
    start: Option<String>,
}

impl Session {
    fn lives(&self) -> bool {
        let Some(pid) = self.pid else {
            return true;
        };
        let born = self.start.as_deref().and_then(|s| s.parse::<u64>().ok());
        let now = WinProc.start_of(pid);
        WinProc.is_alive(pid) && born.zip(now).is_none_or(|(born, now)| born == now)
    }
}

#[derive(Default)]
struct Log {
    read: u64,
    first: Option<f64>,
    last: Option<f64>,
    tokens: Option<u64>,
    model: Option<String>,
    cwd: Option<String>,
}

impl Log {
    fn read_on(&mut self, path: &Path) {
        let Ok(mut file) = File::open(path) else {
            return;
        };
        let Ok(len) = file.metadata().map(|m| m.len()) else {
            return;
        };
        if len < self.read {
            *self = Self::default();
        }
        if len == self.read || file.seek(SeekFrom::Start(self.read)).is_err() {
            return;
        }
        let mut file = BufReader::new(file);
        let mut line = Vec::new();
        while file.read_until(b'\n', &mut line).is_ok() && line.ends_with(b"\n") {
            self.read += line.len() as u64;
            if let Ok(l) = serde_json::from_slice::<Line>(&line) {
                self.take(l);
            }
            line.clear();
        }
    }

    fn take(&mut self, line: Line) {
        if let Some(at) = line.timestamp.as_deref().and_then(unix) {
            self.first = Some(self.first.map_or(at, |first| first.min(at)));
            self.last = Some(self.last.map_or(at, |last| last.max(at)));
        }
        self.cwd = self.cwd.take().or(line.cwd);
        let answer = line.kind.as_deref() == Some("assistant");
        let Some(message) = line.message.filter(|_| answer) else {
            return;
        };
        self.model = message.model.or(self.model.take());
        if let Some(u) = message.usage {
            let sent = u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
            self.tokens = Some(sent + u.output_tokens);
        }
    }
}

#[derive(Default)]
pub struct Reader {
    logs: HashMap<PathBuf, Log>,
    idle: HashSet<PathBuf>,
    read: Option<SystemTime>,
}

pub fn homes(config: Option<PathBuf>, profile: Option<PathBuf>) -> Vec<PathBuf> {
    let mut all = claude_homes(config);
    let found = profile.iter().flat_map(|p| inside(p));
    all.extend(
        found.filter(|p| file_name(p).starts_with(".claude") && p.join("projects").is_dir()),
    );
    let mut seen = HashSet::new();
    all.retain(|p| {
        let path = p.to_string_lossy().replace('\\', "/");
        seen.insert(path.trim_end_matches('/').to_lowercase())
    });
    all
}

fn inside(dir: &Path) -> Vec<PathBuf> {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    entries.map(|e| e.path()).collect()
}

fn folders(dir: &Path) -> Vec<PathBuf> {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    let folders = entries.filter(|e| e.file_type().is_ok_and(|t| t.is_dir()));
    folders.map(|e| e.path()).collect()
}

fn file_name(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default();
    name.to_string_lossy().into_owned()
}

fn listed(dir: &Path) -> Vec<(PathBuf, SystemTime)> {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    let timed = entries.filter_map(|e| Some((e.path(), e.metadata().ok()?.modified().ok()?)));
    timed.collect()
}

fn written(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok()?.modified().ok()
}

fn fresh(at: SystemTime, now: SystemTime) -> bool {
    now.duration_since(at).map_or(true, |age| age < KEEP)
}

fn json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn open_sessions(home: &Path) -> Option<HashSet<String>> {
    let entries = std::fs::read_dir(home.join("sessions")).ok()?;
    let files = entries.map(|e| e.ok().map(|e| e.path()));
    let mut open = HashSet::new();
    for file in files {
        let file = file?;
        if file.extension().is_some_and(|e| e == "json") {
            let session = json::<Session>(&file)?;
            if session.lives() {
                open.insert(session.id);
            }
        }
    }
    Some(open)
}

fn project_of(cwd: &str) -> Option<String> {
    let parts: Vec<&str> = cwd.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    let tree = parts.windows(2).position(|w| w == [".claude", "worktrees"]);
    let checkout = &parts[..tree.unwrap_or(parts.len())];
    checkout.last().map(|p| p.to_string())
}

fn unix(stamp: &str) -> Option<f64> {
    let (date, time) = stamp.strip_suffix('Z')?.split_once('T')?;
    let mut date = date.split('-').map(|p| p.parse::<i64>().ok());
    let (year, month, day) = (date.next()??, date.next()??, date.next()??);
    let mut time = time.split(':').map(|p| p.parse::<f64>().ok());
    let (hours, minutes, seconds) = (time.next()??, time.next()??, time.next()??);
    let year = if month <= 2 { year - 1 } else { year };
    let of_era = year.rem_euclid(400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let of_days = of_era * 365 + of_era / 4 - of_era / 100 + of_year;
    let days = year.div_euclid(400) * 146_097 + of_days - 719_468;
    Some(days as f64 * 86_400.0 + hours * 3600.0 + minutes * 60.0 + seconds)
}

struct Look<'a> {
    now: SystemTime,
    before: HashMap<PathBuf, Log>,
    logs: &'a mut HashMap<PathBuf, Log>,
    runs: Vec<Run>,
}

impl Look<'_> {
    fn session(&mut self, project: &Path, session: &Path, closed: bool) {
        let ends = session.join("workflows");
        let mut scripts = HashMap::new();
        for script in inside(&ends.join("scripts")) {
            let name = file_name(&script);
            let parts = name.strip_suffix(".js").and_then(|n| n.rsplit_once("-wf_"));
            if let Some((name, id)) = parts {
                scripts.insert(format!("wf_{id}"), (name.to_string(), script));
            }
        }
        let mut gone: HashMap<String, PathBuf> = scripts
            .iter()
            .map(|(id, (_, path))| (id.clone(), path.clone()))
            .collect();
        for result in inside(&ends) {
            let name = file_name(&result);
            if let Some(id) = name.strip_suffix(".json").filter(|n| n.starts_with("wf_")) {
                gone.insert(id.to_string(), result);
            }
        }
        for folder in folders(&session.join("subagents").join("workflows")) {
            let id = file_name(&folder);
            gone.remove(&id);
            let files = listed(&folder);
            let newest = files.iter().map(|f| f.1).max();
            let Some(newest) = newest.or_else(|| written(&folder)) else {
                continue;
            };
            let end = written(&ends.join(format!("{id}.json")));
            if !fresh(end.map_or(newest, |end| end.max(newest)), self.now) {
                continue;
            }
            let ended = closed || end.is_some_and(|end| end + GRACE >= newest);
            let (agents, cwd) = self.agents(&folder, &files, ended);
            let made = std::fs::metadata(&folder).and_then(|m| m.created());
            self.runs.push(Run {
                name: scripts.get(&id).map_or(id.clone(), |s| s.0.clone()),
                project: cwd
                    .as_deref()
                    .and_then(project_of)
                    .unwrap_or_else(|| file_name(project)),
                running: !ended && agents.is_some(),
                agents,
                started: made.unwrap_or(newest),
                id,
            });
        }
        for (id, file) in gone {
            let Some(at) = written(&file).filter(|at| fresh(*at, self.now)) else {
                continue;
            };
            self.runs.push(Run {
                name: scripts.get(&id).map_or(id.clone(), |s| s.0.clone()),
                project: file_name(project),
                running: false,
                agents: None,
                started: at,
                id,
            });
        }
    }

    fn agents(
        &mut self,
        folder: &Path,
        files: &[(PathBuf, SystemTime)],
        ended: bool,
    ) -> (Option<Vec<Agent>>, Option<String>) {
        let Ok(journal) = std::fs::read(folder.join("journal.jsonl")) else {
            return (None, None);
        };
        let mut started: Vec<Started> = Vec::new();
        let mut rows = HashMap::new();
        let mut done = HashSet::new();
        let (mut lines, mut known) = (false, false);
        for (at, line) in journal.split_inclusive(|b| *b == b'\n').enumerate() {
            if !line.ends_with(b"\n") {
                continue;
            }
            lines = true;
            let Ok(entry) = serde_json::from_slice::<Entry>(line) else {
                continue;
            };
            match (entry.kind.as_str(), entry.agent) {
                ("launched", _) => {}
                ("started", Some(id)) => {
                    let row = *rows.entry(id.clone()).or_insert(started.len());
                    let new = Started {
                        id,
                        key: entry.key,
                        label: entry.label,
                        phase: entry.phase,
                        at,
                    };
                    match started.get_mut(row) {
                        Some(old) => *old = new,
                        None => started.push(new),
                    }
                }
                ("result", Some(id)) => {
                    done.insert(id);
                }
                ("started" | "result", None) => return (None, None),
                _ => continue,
            }
            known = true;
        }
        let old = |(file, at): &(PathBuf, SystemTime)| {
            let age = self.now.duration_since(*at).ok();
            file_name(file).starts_with("agent-") && age.is_some_and(|age| age > GRACE)
        };
        if (lines && !known) || (started.is_empty() && files.iter().any(old)) {
            return (None, None);
        }
        let now = self.now.duration_since(UNIX_EPOCH).unwrap_or_default();
        let mut cwd = None;
        let mut agents = Vec::new();
        let logs: Vec<(PathBuf, Log)> = started
            .iter()
            .map(|s| {
                let path = folder.join(format!("agent-{}.jsonl", s.id));
                let mut log = self.before.remove(&path).unwrap_or_default();
                log.read_on(&path);
                (path, log)
            })
            .collect();
        let replaced: Vec<bool> = started
            .iter()
            .zip(&logs)
            .map(|(old, (_, log))| {
                started.iter().zip(&logs).any(|(new, (_, next))| {
                    new.at > old.at
                        && old.key.is_some()
                        && new.key == old.key
                        && next
                            .first
                            .is_some_and(|from| log.last.is_none_or(|last| last <= from))
                })
            })
            .collect();
        for ((s, (path, log)), replaced) in started.into_iter().zip(logs).zip(replaced) {
            let meta: Meta =
                json(&folder.join(format!("agent-{}.meta.json", s.id))).unwrap_or_default();
            let is = match (done.contains(&s.id), ended || replaced) {
                (true, _) => Is::Finished,
                (false, true) => Is::Stopped,
                (false, false) => Is::Running,
            };
            let until = match is {
                Is::Running => Some(now.as_secs_f64()),
                _ => log.last,
            };
            let secs = log.first.zip(until).map(|(from, to)| (to - from).max(0.0));
            agents.push(Agent {
                name: meta.description.or(s.label).unwrap_or_else(|| "-".into()),
                phase: meta.phase.or(s.phase).unwrap_or_default(),
                model: meta.model.or(log.model.clone()).unwrap_or_default(),
                is,
                secs,
                tokens: log.tokens,
            });
            cwd = cwd.or_else(|| log.cwd.clone());
            self.logs.insert(path, log);
        }
        (Some(agents), cwd)
    }
}

impl Reader {
    pub fn runs(&mut self, homes: &[PathBuf], now: SystemTime) -> Vec<Run> {
        let away = self
            .read
            .replace(now)
            .and_then(|at| now.duration_since(at).ok());
        if away.is_some_and(|away| away > GRACE) {
            self.idle.clear();
        }
        let before = std::mem::take(&mut self.logs);
        let mut look = Look {
            now,
            before,
            logs: &mut self.logs,
            runs: Vec::new(),
        };
        for home in homes {
            let open = open_sessions(home);
            for project in folders(&home.join("projects")) {
                for session in folders(&project) {
                    let id = file_name(&session);
                    let closed = open.as_ref().is_some_and(|open| !open.contains(&id));
                    // why: a look into every session costs half a second; a closed one with no run gets none.
                    if closed && self.idle.contains(&session) {
                        continue;
                    }
                    let had = look.runs.len();
                    look.session(&project, &session, closed);
                    if closed && look.runs.len() == had {
                        self.idle.insert(session);
                    } else {
                        self.idle.remove(&session);
                    }
                }
            }
        }
        let mut runs = look.runs;
        runs.sort_by(|a, b| {
            let rank = |r: &Run| (!r.running, r.agents.is_some());
            let newest = b.started.cmp(&a.started);
            rank(a).cmp(&rank(b)).then(newest).then(a.id.cmp(&b.id))
        });
        runs
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::removal::tests::scratch;
    use crate::state::ProcCtl;
    use crate::winproc::WinProc;
    use serde_json::{json, Value};
    use std::path::Path;
    use std::time::UNIX_EPOCH;

    const NOON: u64 = 1_798_718_400;

    fn now() -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(NOON)
    }

    pub(crate) fn put(path: &Path, text: &str, at: SystemTime) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
        let file = std::fs::File::options().write(true).open(path).unwrap();
        file.set_modified(at).unwrap();
    }

    pub(crate) fn lines(values: &[Value]) -> String {
        values.iter().map(|v| format!("{v}\n")).collect()
    }

    pub(crate) fn started(id: &str, label: &str, phase: &str) -> Value {
        json!({"type": "started", "agentId": id, "key": "k", "label": label, "phase": phase})
    }

    fn result(id: &str) -> Value {
        json!({"type": "result", "agentId": id, "key": "k", "result": "SECRET-answer"})
    }

    pub(crate) fn asked(at: &str, cwd: &str) -> Value {
        json!({"type": "user", "timestamp": at, "cwd": cwd,
            "message": {"role": "user", "content": "SECRET-prompt"}})
    }

    pub(crate) fn said(at: &str, tokens: [u64; 4]) -> Value {
        let [input, written, read, output] = tokens;
        json!({"type": "assistant", "timestamp": at, "message": {
            "id": "m", "model": "claude-test-1",
            "content": [{"type": "text", "text": "SECRET-reply"}],
            "usage": {"input_tokens": input, "cache_creation_input_tokens": written,
                "cache_read_input_tokens": read, "output_tokens": output}}})
    }

    pub(crate) fn run_of(home: &Path, project: &str, session: &str, run: &str) -> PathBuf {
        let session = home.join("projects").join(project).join(session);
        session.join("subagents").join("workflows").join(run)
    }

    pub(crate) fn agent(run: &Path, id: &str, meta: Value, log: &[Value], at: SystemTime) {
        let name = |end: &str| run.join(format!("agent-{id}{end}"));
        put(&name(".meta.json"), &meta.to_string(), at);
        put(&name(".jsonl"), &lines(log), at);
    }

    pub(crate) fn meta(label: &str, phase: &str, model: &str) -> Value {
        json!({"description": label, "workflowPhase": phase, "model": model,
            "agentType": "SECRET-type"})
    }

    pub(crate) fn script(home: &Path, project: &str, session: &str, file: &str, at: SystemTime) {
        let session = home.join("projects").join(project).join(session);
        let path = session.join("workflows").join("scripts").join(file);
        put(&path, "const brief = 'SECRET-script'\n", at);
    }

    pub(crate) fn ended(home: &Path, project: &str, session: &str, run: &str, at: SystemTime) {
        let session = home.join("projects").join(project).join(session);
        let path = session.join("workflows").join(format!("{run}.json"));
        let text = json!({"status": "completed", "summary": "SECRET-summary"});
        put(&path, &text.to_string(), at);
    }

    pub(crate) fn saved(home: &Path, at: SystemTime) -> PathBuf {
        let run = run_of(home, "D--work-alpha-shop", "s1", "wf_1");
        let cwd = r"D:\work\alpha-shop\.claude\worktrees\w1";
        let journal = [
            json!({"type": "launched"}),
            started("a1", "build:one", "Build"),
            started("a2", "review:one", "Review"),
            result("a1"),
        ];
        put(&run.join("journal.jsonl"), &lines(&journal), at);
        let first = [
            asked("2026-02-28T23:59:50.000Z", cwd),
            said("2026-02-28T23:59:55.000Z", [1, 2, 3, 4]),
            said("2026-03-01T00:00:20.500Z", [2, 500, 180_000, 1_500]),
        ];
        agent(&run, "a1", meta("build:one", "Build", "opus"), &first, at);
        let second = [
            asked("2026-12-31T11:58:00.000Z", cwd),
            said("2026-12-31T11:59:00.000Z", [2, 0, 900, 48]),
        ];
        let named = meta("review:one", "Review", "sonnet");
        agent(&run, "a2", named, &second, at);
        script(home, "D--work-alpha-shop", "s1", "ship-it-wf_1.js", at);
        run
    }

    fn one(name: &str, phase: &str, model: &str, is: Is, secs: f64, tokens: u64) -> Agent {
        Agent {
            name: name.into(),
            phase: phase.into(),
            model: model.into(),
            is,
            secs: Some(secs),
            tokens: Some(tokens),
        }
    }

    fn read(reader: &mut Reader, home: &Path) -> Vec<Run> {
        reader.runs(&[home.to_path_buf()], now())
    }

    fn agents(run: &Run) -> &[Agent] {
        run.agents.as_deref().expect("the run can be read")
    }

    #[test]
    fn a_saved_run_lists_each_agent_with_the_numbers_of_its_files() {
        let (home, _d) = scratch("wf-saved");
        saved(&home, now());
        let runs = read(&mut Reader::default(), &home);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].name, "ship-it");
        assert_eq!(runs[0].project, "alpha-shop");
        assert!(runs[0].running);
        assert_eq!(
            agents(&runs[0]),
            [
                one("build:one", "Build", "opus", Is::Finished, 30.5, 182_002),
                one("review:one", "Review", "sonnet", Is::Running, 120.0, 950),
            ]
        );
    }

    #[test]
    fn an_ended_run_has_no_running_agent_and_its_time_stops() {
        let (home, _d) = scratch("wf-ended");
        saved(&home, now());
        ended(&home, "D--work-alpha-shop", "s1", "wf_1", now());
        let runs = read(&mut Reader::default(), &home);
        assert!(!runs[0].running);
        let second = &agents(&runs[0])[1];
        assert_eq!((second.is, second.secs), (Is::Stopped, Some(60.0)));
    }

    #[test]
    fn a_run_resumed_after_its_end_runs_again() {
        let (home, _d) = scratch("wf-resumed");
        saved(&home, now());
        let before = now() - Duration::from_secs(600);
        ended(&home, "D--work-alpha-shop", "s1", "wf_1", before);
        assert!(read(&mut Reader::default(), &home)[0].running);
    }

    fn step(id: &str, key: &str) -> Value {
        json!({"type": "started", "agentId": id, "key": key, "label": id, "phase": "Build"})
    }

    fn states(run: &Run) -> Vec<(&str, Is)> {
        agents(run)
            .iter()
            .map(|a| (a.name.as_str(), a.is))
            .collect()
    }

    fn worked(run: &Path, id: &str, from: &str, to: &str) {
        let log = [asked(from, "/work/a"), said(to, [1, 0, 0, 1])];
        agent(run, id, json!({}), &log, now());
    }

    #[test]
    fn a_repeated_started_line_is_one_agent_and_is_not_read_again() {
        let (home, _d) = scratch("wf-repeat");
        let run = run_of(&home, "D--work-alpha-shop", "s1", "wf_1");
        let again = step("a1", "k1");
        let journal = [again.clone(), again.clone(), again];
        put(&run.join("journal.jsonl"), &lines(&journal), now());
        worked(
            &run,
            "a1",
            "2026-12-31T11:58:00.000Z",
            "2026-12-31T11:59:00.000Z",
        );
        let mut reader = Reader::default();
        let runs = read(&mut reader, &home);
        assert_eq!(states(&runs[0]), [("a1", Is::Running)]);
        assert_eq!(agents(&runs[0])[0].tokens, Some(2));
        worked(
            &run,
            "a1",
            "2026-12-31T11:58:00.000Z",
            "2026-12-31T11:59:09.000Z",
        );
        let log = run.join("agent-a1.jsonl");
        let text = std::fs::read_to_string(&log).unwrap();
        let other = text.replace("\"output_tokens\":1", "\"output_tokens\":7");
        assert_ne!(text, other);
        put(&log, &other, now());
        let runs = read(&mut reader, &home);
        assert_eq!(states(&runs[0]), [("a1", Is::Running)]);
        assert_eq!(agents(&runs[0])[0].tokens, Some(2));
    }

    #[test]
    fn an_agent_whose_step_started_again_under_another_id_is_stopped() {
        let (home, _d) = scratch("wf-replaced");
        let run = run_of(&home, "D--work-alpha-shop", "s1", "wf_1");
        let journal = [step("a1", "k1"), step("a2", "k1"), result("a2")];
        put(&run.join("journal.jsonl"), &lines(&journal), now());
        worked(
            &run,
            "a1",
            "2026-12-31T08:00:00.000Z",
            "2026-12-31T08:01:00.000Z",
        );
        worked(
            &run,
            "a2",
            "2026-12-31T08:01:45.000Z",
            "2026-12-31T08:03:00.000Z",
        );
        let runs = read(&mut Reader::default(), &home);
        assert!(runs[0].running);
        assert_eq!(
            states(&runs[0]),
            [("a1", Is::Stopped), ("a2", Is::Finished)]
        );
        assert_eq!(agents(&runs[0])[0].secs, Some(60.0));
    }

    #[test]
    fn agents_of_one_step_that_write_at_the_same_time_all_run() {
        let (home, _d) = scratch("wf-twins");
        let run = run_of(&home, "D--work-alpha-shop", "s1", "wf_1");
        let journal = [step("a1", "k1"), step("a2", "k1")];
        put(&run.join("journal.jsonl"), &lines(&journal), now());
        worked(
            &run,
            "a1",
            "2026-12-31T11:58:00.000Z",
            "2026-12-31T11:59:00.000Z",
        );
        worked(
            &run,
            "a2",
            "2026-12-31T11:58:01.000Z",
            "2026-12-31T11:59:01.000Z",
        );
        let runs = read(&mut Reader::default(), &home);
        assert_eq!(states(&runs[0]), [("a1", Is::Running), ("a2", Is::Running)]);
    }

    #[test]
    fn a_session_file_left_by_a_process_that_is_gone_does_not_keep_a_run_running() {
        let (home, _d) = scratch("wf-left");
        saved(&home, now());
        let own = std::process::id();
        let born = ProcCtl::start_of(&WinProc, own).unwrap();
        let running = |pid: u32, start: u64| {
            let file = home.join("sessions").join("7.json");
            let text = json!({"sessionId": "s1", "pid": pid, "procStart": start.to_string()});
            put(&file, &text.to_string(), now());
            read(&mut Reader::default(), &home)[0].running
        };
        assert!(running(own, born));
        assert!(!running(999_999_999, born));
        assert!(!running(own, born - 1));
    }

    #[test]
    fn a_run_whose_session_is_closed_no_longer_runs() {
        let (home, _d) = scratch("wf-closed");
        saved(&home, now());
        let open = home.join("sessions").join("7.json");
        put(&open, &json!({"sessionId": "s1"}).to_string(), now());
        assert!(read(&mut Reader::default(), &home)[0].running);
        put(&open, &json!({"sessionId": "other"}).to_string(), now());
        let runs = read(&mut Reader::default(), &home);
        assert!(!runs[0].running);
        assert_eq!(agents(&runs[0])[1].is, Is::Stopped);
    }

    #[test]
    fn a_new_run_and_a_new_agent_show_on_the_next_read() {
        let (home, _d) = scratch("wf-new");
        let mut reader = Reader::default();
        assert!(read(&mut reader, &home).is_empty());
        let run = saved(&home, now());
        assert_eq!(agents(&read(&mut reader, &home)[0]).len(), 2);
        let mut journal = std::fs::read_to_string(run.join("journal.jsonl")).unwrap();
        journal += &lines(&[started("a3", "fix:one", "Fix")]);
        put(&run.join("journal.jsonl"), &journal, now());
        agent(&run, "a3", meta("fix:one", "Fix", "opus"), &[], now());
        let other = run_of(&home, "D--work-beta-tool", "s2", "wf_2");
        put(
            &other.join("journal.jsonl"),
            &lines(&[json!({"type": "launched"})]),
            now(),
        );
        let runs = read(&mut reader, &home);
        assert_eq!(runs.len(), 2);
        let all: Vec<&Agent> = runs.iter().flat_map(agents).collect();
        assert_eq!(all.len(), 3);
        let new = all.iter().find(|a| a.name == "fix:one").unwrap();
        assert_eq!((new.is, new.secs, new.tokens), (Is::Running, None, None));
    }

    #[test]
    fn a_session_that_had_no_run_shows_one_once_it_is_open() {
        let (home, _d) = scratch("wf-reopened");
        let open = home.join("sessions").join("7.json");
        put(&open, &json!({"sessionId": "other"}).to_string(), now());
        std::fs::create_dir_all(run_of(&home, "D--work-alpha-shop", "s1", "")).unwrap();
        let mut reader = Reader::default();
        assert!(read(&mut reader, &home).is_empty());
        put(&open, &json!({"sessionId": "s1"}).to_string(), now());
        saved(&home, now());
        assert_eq!(read(&mut reader, &home).len(), 1);
        put(&open, &json!({"sessionId": "other"}).to_string(), now());
        assert_eq!(read(&mut reader, &home).len(), 1);
    }

    #[test]
    fn runs_of_every_folder_and_project_are_listed() {
        let (root, _d) = scratch("wf-homes");
        let (first, second) = (root.join("team"), root.join("profile").join(".claude-two"));
        let third = root.join("profile").join(".claude-three");
        saved(&first, now());
        for (home, project, run) in [
            (&second, "D--work-beta-tool", "wf_2"),
            (&third, "D--work-gamma-app", "wf_3"),
        ] {
            let run = run_of(home, project, "s2", run);
            let journal = [json!({"type": "launched"}), started("b1", "look", "Look")];
            put(&run.join("journal.jsonl"), &lines(&journal), now());
        }
        std::fs::create_dir_all(root.join("profile").join(".claude-empty")).unwrap();
        std::fs::create_dir_all(root.join("profile").join("work").join("projects")).unwrap();
        let config = first.join("gate").join("team-setup.env");
        let text = format!(
            "TEAM_SECOND_HOMES=\"{}\"\n",
            second.to_string_lossy().replace('\\', "/")
        );
        put(&config, &text, now());
        let found = homes(Some(config), Some(root.join("profile")));
        assert_eq!(found.len(), 3, "{found:?}");
        let runs = Reader::default().runs(&found, now());
        let mut projects: Vec<&str> = runs.iter().map(|r| r.project.as_str()).collect();
        projects.sort_unstable();
        assert_eq!(
            projects,
            ["D--work-beta-tool", "D--work-gamma-app", "alpha-shop"]
        );
    }

    #[test]
    fn a_half_written_line_and_unknown_files_are_skipped() {
        let (home, _d) = scratch("wf-half");
        let run = saved(&home, now());
        let journal = std::fs::read_to_string(run.join("journal.jsonl")).unwrap();
        let more = "not json\n{\"type\":\"new-kind\",\"agentId\":\"z\"}\n{\"type\":\"resu";
        put(&run.join("journal.jsonl"), &(journal + more), now());
        put(&run.join("notes.tmp"), "SECRET-other", now());
        put(&run.join("agent-a2.extra.bin"), "\u{0}\u{1}", now());
        let log = run.join("agent-a2.jsonl");
        let whole = std::fs::read_to_string(&log).unwrap();
        let next = said("2026-12-31T11:59:30.000Z", [1, 0, 2000, 99]).to_string();
        let (head, tail) = next.split_at(next.len() / 2);
        put(&log, &format!("{whole}garbage\n{head}"), now());
        let mut reader = Reader::default();
        let runs = read(&mut reader, &home);
        assert_eq!(agents(&runs[0]).len(), 2);
        assert_eq!(agents(&runs[0])[1].is, Is::Running);
        assert_eq!(agents(&runs[0])[1].tokens, Some(950));
        put(&log, &format!("{whole}garbage\n{head}{tail}\n"), now());
        let runs = read(&mut reader, &home);
        assert_eq!(agents(&runs[0])[1].tokens, Some(2100));
    }

    #[test]
    fn nothing_of_the_text_of_the_work_is_kept() {
        let (home, _d) = scratch("wf-text");
        saved(&home, now());
        ended(&home, "D--work-alpha-shop", "s1", "wf_1", now());
        let runs = read(&mut Reader::default(), &home);
        let all = format!("{runs:?}");
        assert!(all.contains("review:one"), "{all}");
        assert!(!all.contains("SECRET"), "{all}");
    }

    #[test]
    fn a_finished_run_stays_for_a_day() {
        let (home, _d) = scratch("wf-day");
        saved(&home, now());
        ended(&home, "D--work-alpha-shop", "s1", "wf_1", now());
        let at = |hours: u64| {
            let later = now() + Duration::from_secs(hours * 3600);
            Reader::default().runs(std::slice::from_ref(&home), later)
        };
        assert_eq!(at(23).len(), 1);
        assert_eq!(at(25).len(), 0);
    }

    type Case = (&'static str, fn(&Path));

    #[test]
    fn a_run_with_an_unknown_layout_says_so() {
        let cases: [Case; 5] = [
            ("no-journal", |run| {
                put(&run.join("events.jsonl"), "{}\n", now());
            }),
            ("other-journal", |run| {
                let text = lines(&[json!({"type": "spawned", "agent": "a1"})]);
                put(&run.join("journal.jsonl"), &text, now());
            }),
            ("no-id", |run| {
                let text = lines(&[json!({"type": "started", "agent_id": "a1"})]);
                put(&run.join("journal.jsonl"), &text, now());
            }),
            ("unnamed-agents", |run| {
                let text = lines(&[json!({"type": "launched"})]);
                put(&run.join("journal.jsonl"), &text, now());
                let before = now() - Duration::from_secs(300);
                agent(run, "a1", meta("x", "y", "z"), &[], before);
            }),
            ("no-folder", |run| {
                let session = run.ancestors().nth(3).unwrap();
                let script = session.join("workflows/scripts/ship-it-wf_1.js");
                put(&script, "x", now());
            }),
        ];
        for (tag, make) in cases {
            let (home, _d) = scratch(tag);
            make(&run_of(&home, "D--work-alpha-shop", "s1", "wf_1"));
            let runs = read(&mut Reader::default(), &home);
            assert_eq!(runs.len(), 1, "{tag}");
            assert_eq!(runs[0].agents, None, "{tag}");
        }
    }
}
