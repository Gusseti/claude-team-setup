//! "Other programs" by name: the processes that are in no Testdeck job, grouped as the agents that run them (Claude,
//! Codex, other agent CLIs), the headless browsers agents start, test work without a ticket, then the largest programs
//! by image name, the rest, and Windows. The servers of the test lanes are summed apart: they work for the jobs.
//! `group` is pure; `ProcSampler` reads the process list at most every 5 s. Only fixed group names, image names and the
//! folder name of a checkout leave this module, never a command line, a path or an argument (agents read `/status`).
use crate::scheduler::Secs;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// The process list is read at most this often.
pub const EVERY_SECS: Secs = 5.0;
/// How many ordinary programs get their own line.
const TOP: usize = 4;
const REST: &str = "Everything else";
const BROWSERS: &str = "Agents' browsers";
const TEST_LOOKUP: &str = "Test look-up";
/// Windows itself: the kernel, its interrupts, the services and the programs of the Windows folder.
const WINDOWS: &str = "Windows";
/// The work no read of the process list can name: programs that end before the next read. Measured 2026-12-22: nearly
/// all of them are git, bash and node calls of the agents.
const SHORT: &str = "Short programs (agents, git)";
/// How many lines of test work without a ticket are shown before the others become one.
const UNTRACKED: usize = 4;
/// Parent links followed per process; a longer chain is a reused pid or a loop.
const DEPTH: usize = 64;

/// One agent group: its image names, and the substrings of a `node` command line that mean it runs there.
struct Agent {
    name: &'static str,
    images: &'static [&'static str],
    node_cmd: &'static [&'static str],
}

/// In output order. A process belongs to the nearest ancestor (itself included) that matches one row.
const AGENTS: &[Agent] = &[
    Agent {
        name: "Claude",
        images: &["claude.exe"],
        node_cmd: &["@anthropic-ai/claude-code"],
    },
    Agent {
        name: "Codex",
        images: &["codex.exe", "codex-windows-sandbox-service.exe"],
        node_cmd: &["@openai/codex"],
    },
    Agent {
        name: "Other agents",
        images: &[
            "gemini.exe",
            "opencode.exe",
            "cursor-agent.exe",
            "aider.exe",
            "copilot.exe",
            "t3 code.exe",
            "t3 code (beta).exe",
            "t3code.exe",
        ],
        node_cmd: &[
            "@google/gemini-cli",
            "opencode-ai",
            "@github/copilot",
            "cursor-agent",
        ],
    },
];

#[derive(Clone, Debug, Default)]
pub struct Proc {
    pub pid: u32,
    pub parent: Option<u32>,
    /// Image name, as the OS gives it (`claude.exe`).
    pub name: String,
    /// The command line; only read for the images of `has_details`, so the sampler leaves it empty for the others.
    pub cmd: String,
    /// Folder name of the checkout it runs in; only read for the images of `has_details`.
    pub checkout: String,
    /// Its program file lies in the Windows folder, or Windows does not tell which file it is (the kernel, a service).
    pub windows: bool,
    pub cores: f32,
    pub ram_mb: f32,
    /// Start time in unix seconds (0 = unknown). A parent that started after its child is a reused pid.
    pub start: u64,
}

/// What kind of line a group is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Agent,
    /// Headless and script-driven browsers: the agents'.
    Browsers,
    /// Test work without a ticket.
    Untracked,
    #[default]
    Program,
    /// The programs without a line of their own.
    Rest,
    /// Windows itself.
    Windows,
    /// Programs that ended before they could be read.
    Short,
    /// MySQL and Redis of the test lanes.
    Databases,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Group {
    pub part: Part,
    pub name: String,
    /// Where untracked test work runs: the folder name of its checkout.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    pub cores: f32,
    pub ram_gb: f32,
    /// How many processes; only the window says it.
    #[serde(skip)]
    pub processes: u32,
    /// How many of them are the agent program itself; the others are the shells and tools it started.
    #[serde(skip)]
    pub programs: u32,
}

fn is_node(name: &str) -> bool {
    matches!(name.to_lowercase().as_str(), "node.exe" | "node")
}

/// The browsers whose command line says whether a script drives them.
fn is_browser(name: &str) -> bool {
    matches!(
        name.to_lowercase().as_str(),
        "chrome.exe" | "msedge.exe" | "chromium.exe"
    )
}

/// The images whose command line and folder say what they do; the sampler reads those of these only.
fn has_details(name: &str) -> bool {
    is_node(name) || is_browser(name) || is_cargo(name)
}

fn is_cargo(name: &str) -> bool {
    matches!(name.to_lowercase().as_str(), "cargo.exe" | "rustc.exe")
}

fn agent_of(p: &Proc) -> Option<usize> {
    let name = p.name.to_lowercase();
    let node = is_node(&name);
    let cmd = if node {
        p.cmd.to_lowercase().replace('\\', "/")
    } else {
        String::new()
    };
    AGENTS.iter().position(|a| {
        a.images.contains(&name.as_str()) || (node && a.node_cmd.iter().any(|n| cmd.contains(n)))
    })
}

/// A headless or script-driven browser. The browser the owner uses has none of these flags.
fn is_agent_browser(p: &Proc) -> bool {
    let name = p.name.to_lowercase();
    if name.starts_with("chrome-headless-shell") || name.starts_with("headless_shell") {
        return true;
    }
    let cmd = p.cmd.to_lowercase();
    is_browser(&name)
        && ["--headless", "--remote-debugging-pipe", "ms-playwright"]
            .iter()
            .any(|flag| cmd.contains(flag))
}

/// The test tool a process runs, which should have had a ticket.
fn tool_of(p: &Proc) -> Option<&'static str> {
    if is_cargo(&p.name) {
        return Some("cargo");
    }
    if !is_node(&p.name) {
        return None;
    }
    let cmd = p.cmd.to_lowercase().replace('\\', "/");
    let has = |part: &str| cmd.contains(part);
    // Before jest: `next build` runs its workers through its own copy of jest-worker. `next start` and `next dev` are
    // servers, no build.
    let next = ["next/dist/bin/next", "next/dist/compiled/jest-worker"];
    if next.iter().any(|n| has(n)) {
        return (has("next/dist/compiled") || cmd.split([' ', '"']).any(|w| w == "build"))
            .then_some("next build");
    }
    [
        ("jest", "/jest/bin/jest"),
        ("jest", "/jest-cli/"),
        ("jest", "/jest-worker/"),
        ("tsc", "/typescript/bin/tsc"),
        ("tsc", "/typescript/lib/tsc"),
        ("tsc", "/typescript/lib/_tsc"),
        ("eslint", "/eslint/bin/eslint"),
    ]
    .iter()
    .find(|(_, part)| has(part))
    .map(|&(tool, _)| tool)
}

fn lists_tests(p: &Proc) -> bool {
    p.cmd.to_lowercase().contains("--listtests")
}

/// The line a process counts in.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Line {
    Agent(usize),
    Browser,
    /// A test tool that runs without a ticket, and the checkout it runs in.
    Untracked(&'static str, String),
    Program(String),
    Windows,
}

/// Where `p` counts: the line of the nearest ancestor (itself included) that names one, else itself; None when it or an
/// ancestor is in `skip`. The walk ends at a parent that started after its child (a reused pid).
fn owner(p: &Proc, by_pid: &HashMap<u32, &Proc>, skip: &HashSet<u32>) -> Option<Line> {
    let mut seen = HashSet::new();
    let mut at = p;
    for _ in 0..DEPTH {
        if skip.contains(&at.pid) {
            return None;
        }
        if let Some(a) = agent_of(at) {
            return Some(Line::Agent(a));
        }
        if is_agent_browser(at) {
            return Some(Line::Browser);
        }
        if let Some(tool) = tool_of(at) {
            // `jest --listTests` only looks up which files to run, and its workers read files for it: no test runs.
            let parent = at.parent.and_then(|id| by_pid.get(&id));
            if tool == "jest" && (lists_tests(at) || parent.is_some_and(|p| lists_tests(p))) {
                return Some(Line::Program(TEST_LOOKUP.to_string()));
            }
            return Some(Line::Untracked(tool, at.checkout.clone()));
        }
        if !seen.insert(at.pid) {
            break;
        }
        match at.parent.and_then(|id| by_pid.get(&id)) {
            // Windows keeps a dead parent's pid: one that started after its child is another process. A start of 0
            // is unknown (no handle), so that link is followed.
            Some(next) if next.start == 0 || at.start == 0 || next.start <= at.start => at = next,
            Some(_) => break,
            None => break,
        }
    }
    Some(if p.windows {
        Line::Windows
    } else {
        Line::Program(program(&p.name))
    })
}

fn program(name: &str) -> String {
    let lower = name.to_lowercase();
    let base = lower.strip_suffix(".exe").unwrap_or(&lower);
    if base.is_empty() { "unknown" } else { base }.to_string()
}

/// The processes `group` does not count as other programs.
#[derive(Clone, Debug, Default)]
pub struct Known {
    /// Members of the Testdeck jobs, and Testdeck.
    pub jobs: HashSet<u32>,
    /// MySQL and Redis of the test lanes.
    pub databases: HashSet<u32>,
}

/// One read of the process list.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Sample {
    /// Agents first, then their browsers, test work without a ticket, the largest programs, the rest and Windows.
    pub groups: Vec<Group>,
    /// The servers of the test lanes: work of the jobs.
    pub databases: Group,
}

impl Sample {
    /// Cores of the programs that have a name: all but Windows.
    pub fn named_cores(&self) -> f32 {
        let named = self.groups.iter().filter(|g| g.part != Part::Windows);
        named.map(|g| g.cores).sum()
    }

    /// The lines to show for `cores` other cores: Windows as measured, and the short programs take what is left, so the
    /// lines add up to the number. No lines before the first read.
    pub fn lines(&self, cores: f32) -> Vec<Group> {
        if self.groups.is_empty() {
            return Vec::new();
        }
        let mut lines: Vec<Group> = self.groups.clone();
        let windows = lines.iter().position(|g| g.part == Part::Windows);
        let mut windows = windows.map_or_else(
            || Group {
                part: Part::Windows,
                name: WINDOWS.into(),
                ..Group::default()
            },
            |i| lines.remove(i),
        );
        let unnamed = (cores - self.named_cores()).max(0.0);
        windows.cores = windows.cores.min(unnamed);
        let short = Group {
            part: Part::Short,
            name: SHORT.into(),
            cores: unnamed - windows.cores,
            ..Group::default()
        };
        lines.extend([windows, short]);
        lines
    }
}

/// Sorts the processes outside the jobs into their lines.
pub fn group(procs: &[Proc], known: &Known, self_pid: u32) -> Sample {
    let mut skip = known.jobs.clone();
    skip.insert(self_pid);
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut lines: HashMap<Line, (f32, f32, u32)> = HashMap::new();
    let mut databases = (0.0_f32, 0.0_f32, 0_u32);
    for p in procs {
        // By name too: the lanes are only polled while a job needs one, so a pid can be an old one.
        let database = known.databases.contains(&p.pid)
            && matches!(program(&p.name).as_str(), "mysqld" | "redis-server");
        let sum = if database {
            &mut databases
        } else {
            match owner(p, &by_pid, &skip) {
                None => continue,
                Some(line) => lines.entry(line).or_default(),
            }
        };
        sum.0 += p.cores;
        sum.1 += p.ram_mb;
        sum.2 += 1;
    }
    let group = |part, name: &str, (cores, ram_mb, processes): (f32, f32, u32)| Group {
        part,
        name: name.to_string(),
        worktree: None,
        cores,
        ram_gb: ram_mb / 1024.0,
        processes,
        programs: 0,
    };
    let mut groups = Vec::new();
    for (i, agent) in AGENTS.iter().enumerate() {
        groups.extend(lines.remove(&Line::Agent(i)).map(|sum| Group {
            programs: procs.iter().filter(|p| agent_of(p) == Some(i)).count() as u32,
            ..group(Part::Agent, agent.name, sum)
        }));
    }
    groups.extend(
        lines
            .remove(&Line::Browser)
            .map(|sum| group(Part::Browsers, BROWSERS, sum)),
    );
    let windows = lines.remove(&Line::Windows);
    let (mut untracked, mut programs) = (Vec::new(), Vec::new());
    for (line, sum) in lines {
        match line {
            Line::Untracked(tool, checkout) => {
                let place = if checkout.is_empty() { "" } else { " in " };
                let name = format!("No ticket: {tool}{place}{checkout}");
                untracked.push(Group {
                    worktree: Some(checkout).filter(|c| !c.is_empty()),
                    ..group(Part::Untracked, &name, sum)
                });
            }
            Line::Program(name) => programs.push(group(Part::Program, &name, sum)),
            _ => {}
        }
    }
    let more = (Part::Untracked, "No ticket: more test work");
    for (mut rows, keep, (part, name)) in [
        (untracked, UNTRACKED, more),
        (programs, TOP, (Part::Rest, REST)),
    ] {
        // By cores in steps of a half, so that idle programs keep their place, then by RAM.
        let halves = |g: &Group| (g.cores * 2.0) as u32;
        rows.sort_by(|a, b| {
            halves(b)
                .cmp(&halves(a))
                .then_with(|| b.ram_gb.total_cmp(&a.ram_gb))
                .then_with(|| a.name.cmp(&b.name))
        });
        let cut = rows.split_off(keep.min(rows.len()));
        groups.extend(rows);
        if !cut.is_empty() {
            groups.push(Group {
                part,
                name: name.into(),
                cores: cut.iter().map(|g| g.cores).sum(),
                ram_gb: cut.iter().map(|g| g.ram_gb).sum(),
                processes: cut.iter().map(|g| g.processes).sum(),
                ..Group::default()
            });
        }
    }
    groups.extend(windows.map(|sum| group(Part::Windows, WINDOWS, sum)));
    Sample {
        groups,
        databases: group(Part::Databases, "Test databases", databases),
    }
}

/// Folder name of the checkout `dir` lies in: the nearest folder that holds a `.git`.
fn checkout_of(dir: &Path) -> Option<String> {
    let top = dir.ancestors().find(|d| d.join(".git").exists())?;
    Some(top.file_name()?.to_string_lossy().into_owned())
}

/// CPU seconds since its start per (pid, start time) of every process; pid 0 stands for the interrupts.
pub type CpuSecs = HashMap<(u32, i64), f64>;

/// The cores per process between two reads.
#[derive(Default)]
struct CpuTimes {
    last: Option<(std::time::Instant, CpuSecs)>,
    cores: HashMap<u32, f32>,
}

impl CpuTimes {
    /// A process that is new since the last read counts with all it used: it started in between.
    fn next(&mut self, secs: CpuSecs, now: std::time::Instant) {
        self.cores.clear();
        if let Some((at, last)) = &self.last {
            let span = (now - *at).as_secs_f64().max(0.001);
            let used = |(key, s): (&(u32, i64), &f64)| {
                let before = last.get(key).copied().unwrap_or(0.0);
                (key.0, ((s - before).max(0.0) / span) as f32)
            };
            self.cores = secs.iter().map(used).collect();
        }
        self.last = Some((now, secs));
    }
}

type Reader = Box<dyn FnMut() -> Vec<Proc> + Send>;

/// Reads the process list at most every `EVERY_SECS`; `now` comes from the broker clock, so tests drive it.
pub struct ProcSampler {
    read: Reader,
    last: Option<Secs>,
}

impl ProcSampler {
    pub fn new(read: impl FnMut() -> Vec<Proc> + Send + 'static) -> Self {
        Self {
            read: Box::new(read),
            last: None,
        }
    }

    /// The real process list. Cores come from `CpuTimes` (0 on the first read), RAM is the working set. Only the processes of `has_details` get their command line and folder read (a second, small
    /// refresh, once per process).
    pub fn system() -> Self {
        let mut sys = System::new();
        let mut times = CpuTimes::default();
        // Folder of the checkout per process (pid and start), so each one is looked up once.
        let mut checkouts: HashMap<(u32, u64), String> = HashMap::new();
        let windows = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let in_windows = move |exe: &Path| {
            let lower = |p: &Path| p.to_string_lossy().to_lowercase();
            Path::new(&lower(exe)).starts_with(lower(Path::new(&windows)))
        };
        Self::new(move || {
            let kind = ProcessRefreshKind::nothing()
                .with_memory()
                .with_exe(UpdateKind::OnlyIfNotSet);
            sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
            let detailed: Vec<Pid> = sys
                .processes()
                .iter()
                .filter(|(_, p)| has_details(&p.name().to_string_lossy()))
                .map(|(&pid, _)| pid)
                .collect();
            let details = ProcessRefreshKind::nothing()
                .with_cmd(UpdateKind::OnlyIfNotSet)
                .with_cwd(UpdateKind::OnlyIfNotSet);
            sys.refresh_processes_specifics(ProcessesToUpdate::Some(&detailed), false, details);
            times.next(crate::winproc::cpu_times(), std::time::Instant::now());
            let mut seen = HashMap::new();
            let mut procs: Vec<Proc> = sys
                .processes()
                .iter()
                // Pid 0 is the idle process: its "CPU" is the idle time.
                .filter(|(pid, _)| pid.as_u32() != 0)
                .map(|(pid, p)| {
                    let name = p.name().to_string_lossy().into_owned();
                    let (mut cmd, mut checkout) = (String::new(), String::new());
                    if has_details(&name) {
                        let args: Vec<_> = p.cmd().iter().map(|a| a.to_string_lossy()).collect();
                        cmd = args.join(" ");
                        let key = (pid.as_u32(), p.start_time());
                        checkout = checkouts
                            .remove(&key)
                            .or_else(|| checkout_of(p.cwd()?))
                            .unwrap_or_default();
                        seen.insert(key, checkout.clone());
                    }
                    Proc {
                        pid: pid.as_u32(),
                        parent: p.parent().map(|p| p.as_u32()),
                        name,
                        cmd,
                        checkout,
                        windows: p.exe().is_none_or(&in_windows),
                        cores: times.cores.get(&pid.as_u32()).copied().unwrap_or(0.0),
                        ram_mb: p.memory() as f32 / (1024.0 * 1024.0),
                        start: p.start_time(),
                    }
                })
                .collect();
            procs.push(Proc {
                name: "interrupts".into(),
                windows: true,
                cores: times.cores.get(&0).copied().unwrap_or(0.0),
                ..Proc::default()
            });
            checkouts = seen;
            procs
        })
    }

    /// No processes: tests, and runs that never look.
    pub fn fake() -> Self {
        Self::new(Vec::new)
    }

    /// The sample when a read was due, else None. `known` is only built for a read.
    pub fn sample(
        &mut self,
        now: Secs,
        self_pid: u32,
        known: impl FnOnce() -> Known,
    ) -> Option<Sample> {
        if self.last.is_some_and(|t| now - t < EVERY_SECS) {
            return None;
        }
        self.last = Some(now);
        let procs = (self.read)();
        Some(group(&procs, &known(), self_pid))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn p(pid: u32, parent: Option<u32>, name: &str, cmd: &str, cores: f32, ram_mb: f32) -> Proc {
        Proc {
            pid,
            parent,
            name: name.into(),
            cmd: cmd.into(),
            cores,
            ram_mb,
            ..Proc::default()
        }
    }

    fn none() -> HashSet<u32> {
        HashSet::new()
    }

    /// The lines without the databases.
    fn group(procs: &[Proc], skip: &HashSet<u32>, self_pid: u32) -> Vec<Group> {
        let known = Known {
            jobs: skip.clone(),
            ..Known::default()
        };
        super::group(procs, &known, self_pid).groups
    }

    fn get<'a>(groups: &'a [Group], name: &str) -> &'a Group {
        groups
            .iter()
            .find(|g| g.name == name)
            .unwrap_or_else(|| panic!("no group {name} in {groups:?}"))
    }

    fn names(groups: &[Group]) -> Vec<&str> {
        groups.iter().map(|g| g.name.as_str()).collect()
    }

    #[test]
    fn e1_claude_exe_and_a_node_running_claude_code_count_with_their_descendants_as_claude() {
        let procs = [
            p(1, Some(900), "claude.exe", "", 0.5, 1024.0),
            p(2, Some(1), "cmd.exe", "", 0.25, 512.0),
            p(3, Some(2), "git.exe", "", 0.25, 512.0),
            p(
                4,
                Some(900),
                "node.exe",
                r"node C:\Users\x\node_modules\@anthropic-ai\claude-code\cli.js",
                1.0,
                1024.0,
            ),
            p(5, Some(4), "rg.exe", "", 0.5, 1024.0),
            // A node that does something else is no agent.
            p(6, Some(900), "node.exe", "node server.js", 0.5, 1024.0),
        ];
        let g = group(&procs, &none(), 999);
        assert_eq!(g[0].name, "Claude");
        assert_eq!((g[0].cores, g[0].ram_gb), (2.5, 4.0));
        assert_eq!(get(&g, "node").ram_gb, 1.0);
    }

    #[test]
    fn e2_codex_exe_and_a_node_running_openai_codex_count_with_their_descendants_as_codex() {
        let procs = [
            p(1, None, "codex.exe", "", 0.5, 1024.0),
            p(2, Some(1), "pwsh.exe", "", 0.5, 1024.0),
            p(
                3,
                None,
                "node",
                "node /usr/lib/@openai/codex/bin.js",
                1.0,
                2048.0,
            ),
            p(4, Some(3), "rg.exe", "", 1.0, 1024.0),
        ];
        let g = group(&procs, &none(), 999);
        assert_eq!(names(&g), ["Codex"]);
        assert_eq!((g[0].cores, g[0].ram_gb), (3.0, 5.0));
    }

    #[test]
    fn e3_other_agent_clis_and_hosts_count_as_other_agents_and_the_nearest_ancestor_wins() {
        let procs = [
            p(10, None, "T3 Code (Beta).exe", "", 0.5, 1024.0),
            p(11, Some(10), "claude.exe", "", 1.0, 1024.0),
            p(12, Some(11), "node.exe", "node mcp.js", 0.5, 1024.0),
            p(13, Some(10), "codex.exe", "", 0.25, 1024.0),
            p(20, None, "gemini.exe", "", 0.25, 1024.0),
            p(21, Some(20), "tsc.exe", "", 0.25, 1024.0),
            p(
                22,
                None,
                "node.exe",
                "node @google/gemini-cli/index.js",
                0.25,
                1024.0,
            ),
            p(23, None, "aider.exe", "", 0.25, 1024.0),
            p(24, None, "opencode.exe", "", 0.25, 1024.0),
            p(25, None, "cursor-agent.exe", "", 0.25, 1024.0),
            p(26, None, "copilot.exe", "", 0.25, 1024.0),
        ];
        let g = group(&procs, &none(), 999);
        assert_eq!(names(&g), ["Claude", "Codex", "Other agents"]);
        // Claude started by T3 Code counts as Claude, with its child.
        assert_eq!(
            (get(&g, "Claude").cores, get(&g, "Claude").ram_gb),
            (1.5, 2.0)
        );
        assert_eq!(get(&g, "Codex").ram_gb, 1.0);
        // T3 Code, gemini + child, gemini node, aider, opencode, cursor agent, copilot.
        assert_eq!(
            (
                get(&g, "Other agents").cores,
                get(&g, "Other agents").ram_gb
            ),
            (2.25, 8.0)
        );
    }

    #[test]
    fn job_members_their_children_and_testdeck_itself_are_in_no_group() {
        let procs = [
            p(30, Some(1), "node.exe", "node jest", 4.0, 2048.0),
            p(31, Some(30), "node.exe", "node jest-worker", 2.0, 2048.0),
            p(50, Some(1), "testdeck.exe", "", 0.5, 100.0),
            p(51, Some(50), "webview.exe", "", 0.5, 100.0),
            p(60, None, "notepad.exe", "", 0.25, 1024.0),
            // Claude started the job: its own process stays, the job's child does not.
            p(1, None, "claude.exe", "", 0.25, 1024.0),
        ];
        let skip: HashSet<u32> = [30].into();
        let g = group(&procs, &skip, 50);
        assert_eq!(names(&g), ["Claude", "notepad"]);
        assert_eq!(get(&g, "Claude").cores, 0.25);
        assert_eq!(get(&g, "notepad").ram_gb, 1.0);
    }

    #[test]
    fn e5_programs_group_by_image_name_the_four_largest_get_a_line_the_rest_is_one() {
        let mut procs = vec![
            p(1, None, "msedge.exe", "", 0.5, 1024.0),
            p(2, None, "MSEdge.exe", "", 0.5, 1024.0),
            p(3, None, "msedge.exe", "", 0.5, 1024.0),
        ];
        for (i, (name, mb)) in [
            ("a", 2048.0),
            ("b", 512.0),
            ("c", 256.0),
            ("d", 128.0),
            ("e", 64.0),
        ]
        .into_iter()
        .enumerate()
        {
            procs.push(p(10 + i as u32, None, &format!("{name}.exe"), "", 0.25, mb));
        }
        let g = group(&procs, &none(), 999);
        assert_eq!(names(&g), ["msedge", "a", "b", "c", "Everything else"]);
        assert_eq!((g[0].cores, g[0].ram_gb), (1.5, 3.0));
        // d and e: 192 MB, 0.5 cores.
        assert_eq!((g[4].cores, g[4].ram_gb), (0.5, 0.1875));
    }

    #[test]
    fn four_programs_or_fewer_leave_no_everything_else_line() {
        let procs = [
            p(1, None, "a.exe", "", 0.0, 1.0),
            p(2, None, "b.exe", "", 0.0, 2.0),
        ];
        assert_eq!(names(&group(&procs, &none(), 999)), ["b", "a"]);
        assert!(group(&[], &none(), 999).is_empty());
    }

    #[test]
    fn a_parent_pid_reused_by_a_younger_claude_does_not_make_its_child_claude() {
        let old = Proc {
            start: 100,
            ..p(2, Some(1), "child.exe", "", 0.5, 1024.0)
        };
        // Pid 1 was the child's launcher; it died and a newer claude.exe got the pid.
        let reused = Proc {
            start: 200,
            ..p(1, None, "claude.exe", "", 0.5, 1024.0)
        };
        let g = group(&[old.clone(), reused.clone()], &none(), 999);
        assert_eq!(names(&g), ["Claude", "child"]);
        assert_eq!(get(&g, "Claude").cores, 0.5);
        // A parent that started first still owns it.
        let parent = Proc {
            start: 50,
            ..reused
        };
        assert_eq!(
            names(&group(&[old.clone(), parent], &none(), 999)),
            ["Claude"]
        );
        // A reused pid of a job member does not drop the child either.
        let member = Proc {
            start: 200,
            ..p(1, None, "x.exe", "", 0.5, 1024.0)
        };
        let g = group(&[old, member], &[1].into(), 999);
        assert_eq!(names(&g), ["child"]);
    }

    #[test]
    fn an_unknown_start_follows_the_parent_link() {
        // Start 0: sysinfo had no handle to read it, so the child still counts under its parent.
        let child = p(2, Some(1), "child.exe", "", 0.5, 1024.0);
        let claude = Proc {
            start: 200,
            ..p(1, None, "claude.exe", "", 0.5, 1024.0)
        };
        assert_eq!(names(&group(&[child, claude], &none(), 999)), ["Claude"]);
    }

    #[test]
    fn a_parent_cycle_or_a_self_parent_ends_and_counts_by_image_name() {
        let procs = [
            p(1, Some(2), "a.exe", "", 0.5, 1024.0),
            p(2, Some(1), "b.exe", "", 0.5, 1024.0),
            p(3, Some(3), "c.exe", "", 0.5, 1024.0),
        ];
        let g = group(&procs, &none(), 999);
        assert_eq!(g.len(), 3);
        assert_eq!(g.iter().map(|g| g.cores).sum::<f32>(), 1.5);
    }

    #[test]
    fn a_deep_chain_of_parents_stops_at_the_depth_limit_without_looping() {
        // 200 processes in a line, the root a Claude: the far end is past the limit and counts by name.
        let mut procs = vec![p(1, None, "claude.exe", "", 0.0, 0.0)];
        for i in 2..=200 {
            procs.push(p(i, Some(i - 1), "x.exe", "", 1.0, 0.0));
        }
        let g = group(&procs, &none(), 999);
        assert_eq!(get(&g, "Claude").cores, 63.0);
        assert_eq!(get(&g, "x").cores, 136.0);
    }

    #[test]
    fn the_groups_hold_no_command_line_path_or_argument() {
        let secret = "sk-ant-SECRET123";
        let procs = [
            p(
                1,
                None,
                "node.exe",
                &format!(r"node C:\u\x.js --token {secret}"),
                1.0,
                1.0,
            ),
            p(
                2,
                None,
                "claude.exe",
                &format!("claude --key {secret}"),
                1.0,
                1.0,
            ),
        ];
        let json = serde_json::to_string(&group(&procs, &none(), 999)).unwrap();
        assert!(!json.contains(secret) && !json.contains("x.js"), "{json}");
    }

    #[test]
    fn the_system_reader_lists_this_process_with_a_start_and_no_command_line_but_for_node() {
        let mut s = ProcSampler::system();
        let first = (s.read)();
        let me = first.iter().find(|p| p.pid == std::process::id()).unwrap();
        assert!(
            me.ram_mb > 0.0 && me.start > 0 && me.cmd.is_empty(),
            "{me:?}"
        );
        assert!(first.iter().all(|p| p.pid != 0 || p.name == "interrupts"));
        assert!(first
            .iter()
            .all(|p| has_details(&p.name) || (p.cmd.is_empty() && p.checkout.is_empty())));
        // Every Windows PC runs these; the test itself is no part of Windows.
        assert!(!me.windows && first.iter().any(|p| p.windows));
    }

    #[test]
    fn e9_two_samples_within_five_seconds_read_the_process_list_once() {
        let reads = Arc::new(AtomicUsize::new(0));
        let seen = reads.clone();
        let mut s = ProcSampler::new(move || {
            seen.fetch_add(1, Ordering::Relaxed);
            vec![p(1, None, "a.exe", "", 1.0, 1024.0)]
        });
        let skip_built = AtomicUsize::new(0);
        let mut go = |now: Secs| {
            s.sample(now, 999, || {
                skip_built.fetch_add(1, Ordering::Relaxed);
                Known::default()
            })
        };
        assert_eq!(go(0.0).map(|s| s.groups.len()), Some(1));
        assert!(go(1.0).is_none());
        assert!(go(4.9).is_none());
        assert_eq!(reads.load(Ordering::Relaxed), 1);
        assert_eq!(skip_built.load(Ordering::Relaxed), 1);
        assert!(go(5.0).is_some());
        assert_eq!(reads.load(Ordering::Relaxed), 2);
    }

    const JEST: &str = r"node D:\w\node_modules\jest\bin\jest.js --findRelatedTests a.ts";

    fn at(checkout: &str, p: Proc) -> Proc {
        Proc {
            checkout: checkout.into(),
            ..p
        }
    }

    #[test]
    fn a_test_look_up_is_no_test_without_a_ticket() {
        let worker = r"node C:\w\tests\node_modules\jest-worker\build\workers\processChild.js";
        let procs = [
            p(
                1,
                None,
                "node.exe",
                &format!("{JEST} --listTests"),
                1.0,
                0.0,
            ),
            p(2, Some(1), "node.exe", worker, 1.0, 0.0),
        ];
        let g = group(&procs, &[].into(), 999);
        assert_eq!(names(&g), ["Test look-up"]);
    }

    #[test]
    fn e3_headless_browsers_are_the_agents_line_and_the_owners_browser_keeps_its_name() {
        let procs = [
            p(1, None, "claude.exe", "", 0.5, 0.0),
            // Started through Git Bash, so the parent link is gone; and one whose link to Claude is whole.
            p(2, Some(77), "chrome-headless-shell.exe", "", 1.0, 1024.0),
            p(3, Some(1), "chrome-headless-shell.exe", "", 1.0, 1024.0),
            p(
                4,
                None,
                "chrome.exe",
                "chrome.exe --headless=new",
                0.5,
                1024.0,
            ),
            p(
                5,
                Some(4),
                "chrome.exe",
                "chrome.exe --type=renderer",
                1.5,
                1024.0,
            ),
            p(6, None, "chrome.exe", "chrome.exe", 0.5, 1024.0),
            p(
                7,
                Some(6),
                "chrome.exe",
                "chrome.exe --type=renderer",
                0.5,
                1024.0,
            ),
        ];
        let g = group(&procs, &none(), 999);
        assert_eq!(names(&g), ["Claude", BROWSERS, "chrome"]);
        assert_eq!((g[1].cores, g[1].ram_gb), (4.0, 4.0));
        assert_eq!(get(&g, "chrome").cores, 1.0);
    }

    #[test]
    fn e4_test_work_without_a_ticket_is_named_with_its_tool_and_checkout() {
        let next = r"node C:\w\node_modules\next\dist\bin\next";
        let procs = [
            p(1, None, "claude.exe", "", 0.5, 0.0),
            at("b1002-p2", p(2, Some(1), "node.exe", JEST, 1.0, 1024.0)),
            // Its worker, and a child of that, count with it.
            at(
                "b1002-p2",
                p(3, Some(2), "node.exe", "node x/jest-worker/y.js", 1.0, 0.0),
            ),
            p(4, Some(3), "git.exe", "", 0.5, 0.0),
            at(
                "wB9",
                p(
                    5,
                    None,
                    "node.exe",
                    &format!("{next} build --webpack"),
                    1.0,
                    0.0,
                ),
            ),
            at(
                "wB9",
                p(
                    6,
                    Some(99),
                    "node.exe",
                    r"node C:\w\next\dist\compiled\jest-worker\processChild.js",
                    2.0,
                    0.0,
                ),
            ),
            at(
                "wB7",
                p(7, None, "node.exe", "node a/typescript/bin/tsc", 1.0, 0.0),
            ),
            p(
                8,
                None,
                "node.exe",
                "node a/eslint/bin/eslint.js .",
                0.5,
                0.0,
            ),
            // A server is no build, and a job's jest has a ticket.
            p(
                9,
                Some(1),
                "node.exe",
                &format!("{next} start -p 3912"),
                0.25,
                0.0,
            ),
            p(10, None, "node.exe", JEST, 8.0, 0.0),
        ];
        let g = group(&procs, &[10].into(), 999);
        assert_eq!(
            names(&g),
            [
                "Claude",
                "No ticket: next build in wB9",
                "No ticket: jest in b1002-p2",
                "No ticket: tsc in wB7",
                "No ticket: eslint"
            ]
        );
        let places: Vec<_> = g.iter().map(|g| (g.part, g.worktree.as_deref())).collect();
        assert_eq!(
            places[..2],
            [(Part::Agent, None), (Part::Untracked, Some("wB9"))]
        );
        assert_eq!(places[4], (Part::Untracked, None));
        let cores: Vec<f32> = g.iter().map(|g| g.cores).collect();
        assert_eq!(cores, [0.75, 3.0, 2.5, 1.0, 0.5]);
        // A fifth place folds the smallest ones into one line.
        let many: Vec<Proc> = (1..=6)
            .map(|i| {
                at(
                    &format!("w{i}"),
                    p(i, None, "node.exe", JEST, i as f32, 0.0),
                )
            })
            .collect();
        let g = group(&many, &none(), 999);
        assert_eq!(g.len(), 5);
        assert_eq!(
            (g[0].name.as_str(), g[4].name.as_str(), g[4].cores),
            (
                "No ticket: jest in w6",
                "No ticket: more test work",
                1.0 + 2.0
            )
        );
    }

    #[test]
    fn a_program_that_started_since_the_last_read_counts_with_all_it_used() {
        let start = std::time::Instant::now();
        let mut t = CpuTimes::default();
        t.next([((1, 10), 100.0), ((2, 10), 7.0)].into(), start);
        assert!(t.cores.is_empty(), "one read gives no interval");
        let later = start + std::time::Duration::from_secs(5);
        // Pid 2 ended, and its number went to another program; pid 3 is new.
        t.next(
            [((1, 10), 110.0), ((2, 99), 5.0), ((3, 99), 2.5)].into(),
            later,
        );
        assert_eq!(t.cores, [(1, 2.0), (2, 1.0), (3, 0.5)].into());
    }

    #[test]
    fn e4_the_lines_add_up_to_the_number_shown_and_short_programs_take_the_rest() {
        let windows = |pid, parent, name: &str, cores| Proc {
            windows: true,
            ..p(pid, parent, name, "", cores, 1024.0)
        };
        let procs = [
            p(1, None, "claude.exe", "", 1.0, 1024.0),
            // A Windows program an agent runs is the agent's.
            windows(2, Some(1), "cmd.exe", 0.5),
            windows(3, None, "svchost.exe", 0.5),
            windows(4, None, "dwm.exe", 0.25),
            // Windows starts the owner's programs; they are not Windows.
            windows(5, None, "explorer.exe", 0.0),
            p(6, Some(5), "game.exe", "", 6.0, 1024.0),
        ];
        let sample = super::group(&procs, &Known::default(), 999);
        assert_eq!(names(&sample.groups), ["Claude", "game", WINDOWS]);
        assert_eq!(sample.named_cores(), 7.5);
        let lines = sample.lines(12.0);
        assert_eq!(names(&lines), ["Claude", "game", WINDOWS, SHORT]);
        assert_eq!((lines[2].cores, lines[2].ram_gb), (0.75, 3.0));
        assert_eq!((lines[3].part, lines[3].cores), (Part::Short, 3.75));
        assert_eq!(lines.iter().map(|g| g.cores).sum::<f32>(), 12.0);
        // Nothing of Windows was measured: the line is there all the same.
        let bare = super::group(&procs[..1], &Known::default(), 999).lines(3.0);
        assert_eq!(
            (names(&bare), bare[1].cores, bare[2].cores),
            (vec!["Claude", WINDOWS, SHORT], 0.0, 2.0)
        );
        // Less is left than Windows was measured with (the readings are not of the same seconds): never below zero.
        let tight = sample.lines(8.0);
        assert_eq!((tight[2].cores, tight[3].cores), (0.5, 0.0));
        assert!(
            Sample::default().lines(3.0).is_empty(),
            "nothing read yet, no lines"
        );
    }

    #[test]
    fn e5_mysqld_and_redis_of_the_lanes_are_summed_apart_and_a_reused_pid_is_not() {
        let known = Known {
            databases: [40, 41, 42].into(),
            ..Known::default()
        };
        let procs = [
            p(40, None, "mysqld.exe", "", 1.5, 1024.0),
            p(41, None, "redis-server.exe", "", 0.25, 1024.0),
            p(42, None, "game.exe", "", 3.0, 1024.0),
            p(43, None, "mysqld.exe", "", 0.5, 512.0),
        ];
        let s = super::group(&procs, &known, 999);
        assert_eq!((s.databases.cores, s.databases.ram_gb), (1.75, 2.0));
        assert_eq!(names(&s.groups), ["game", "mysqld"]);
        assert_eq!(get(&s.groups, "mysqld").cores, 0.5);
    }

    #[test]
    fn the_checkout_is_the_nearest_folder_with_a_git_entry() {
        let root = std::env::temp_dir().join(format!("td-others-{}", std::process::id()));
        let _scratch = crate::mirror::Scratch(root.clone());
        let tests = root.join("wB12").join("tests");
        std::fs::create_dir_all(&tests).unwrap();
        std::fs::write(root.join("wB12").join(".git"), "gitdir: x").unwrap();
        assert_eq!(checkout_of(&tests).as_deref(), Some("wB12"));
    }
}
