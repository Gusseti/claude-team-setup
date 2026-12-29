//! Finished git worktrees: which of them may go, why the others stay, and the removal itself.
//!
//! `Keeper::list` only reads, and is the one list of reasons: the window and `slipway clean` show it (`clean.rs`), the
//! automatic removal takes its `Goes`, and `examples/removals.rs` prints it. `Keeper::remove` judges the worktree again
//! before it touches it.
//!
//! The danger is `node_modules`: in a worktree it is a junction to the install every worktree shares, and a delete that
//! follows it empties that install for everybody (`git worktree remove` does). So a removal knows every link before it
//! changes anything, takes away only links of a known kind, and starts to delete when no link is left.
//! The steps: rename the folder (proof that no program holds it), check again, copy the reports, unlink, check the
//! shared install, rename once more (from here a crash is finished later instead of undone), delete, prune, branch.
use crate::lanes::{setup_value, windows_path};
use crate::projects::Project;
use crate::removal::{self, is_link, norm, survey, under, unix, Live, Survey, REMOVED};
use crate::state::AppState;
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, SystemTime};

const HOUR: u64 = 3600;
/// A folder without a merged pull request of its own must be this quiet: a new worktree has no commits yet, so all of
/// its commits are on origin too.
pub const QUIET: u64 = 24 * HOUR;
/// A merged one is left alone this long, for a last look or a last command.
const MERGED_QUIET: u64 = HOUR;
/// The end of the name while the last checks run. A crash leaves the folder whole, and it gets its name back.
const REMOVING: &str = ".testdeck-removing";
/// Written by the gate's `own-prisma-client.sh` into a real `node_modules` whose entries are junctions.
const OWN_CLIENT: &str = ".own-prisma-client";
/// Untracked files below these go to the main checkout before their worktree is deleted.
const KEEP: [&str; 2] = [".claude/agent-memory", ".claude/reports"];
/// Folders and files that builds and test runs write again. Any other file git ignores was written by somebody (a local
/// `.env`, a data file) and exists nowhere else, so it keeps the worktree.
const MADE_DIRS: [&str; 13] = [
    "node_modules",
    ".next",
    "dist",
    "out",
    "coverage",
    ".cache",
    ".eslintcache",
    ".tsbuild",
    ".turbo",
    ".results",
    "test-results",
    "playwright-report",
    // Screenshots and results of browser checks.
    "evidence",
];
const MADE_FILES: [&str; 6] = [
    ".log",
    ".tsbuildinfo",
    ".findings.txt",
    "next-env.d.ts",
    ".ds_store",
    "thumbs.db",
];
const GIT_TIME: Duration = Duration::from_secs(120);

/// One removal at a time, whoever asks.
static REMOVAL: Mutex<()> = Mutex::new(());
/// One look through all worktrees at a time.
static LIST: Mutex<()> = Mutex::new(());

/// Where the worktrees are, from team-setup.env.
#[derive(Clone, Debug)]
pub struct Repo {
    /// The main checkout.
    pub main: PathBuf,
    /// The folder with the worktrees; nothing outside it is looked at.
    pub root: PathBuf,
    /// The worktree that holds the shared install, and the one the full check runs in: never removed.
    pub shared: String,
    pub gate: String,
    /// The branch work is merged into.
    pub base: String,
    /// "owner/name" on GitHub; empty: git's own remote decides.
    pub github: String,
}

impl Repo {
    pub fn read(text: &str) -> Result<Self, String> {
        let get = |key: &str| setup_value(text, key).filter(|v| !v.is_empty());
        let main = get("TEAM_REPO").ok_or("TEAM_REPO is not set in team-setup.env")?;
        let shared = get("TEAM_SHARED_INSTALL_WORKTREE").ok_or(
            "TEAM_SHARED_INSTALL_WORKTREE is not set in team-setup.env, so the shared install cannot be protected",
        )?;
        let folder = |v: &str| {
            let v = v
                .replace("${TEAM_REPO}", &main)
                .replace("$TEAM_REPO", &main);
            PathBuf::from(windows_path(&v).to_string_lossy().replace('/', "\\"))
        };
        let root = get("TEAM_WORKTREES_DIR").unwrap_or("$TEAM_REPO/.claude/worktrees".into());
        Ok(Self {
            main: folder(&main),
            root: folder(&root),
            shared,
            gate: get("TEAM_GATE_WORKTREE").unwrap_or_default(),
            base: get("TEAM_INTEGRATION_BRANCH").unwrap_or_else(|| "staging".into()),
            github: get("TEAM_GH_REPO").unwrap_or_default(),
        })
    }

    /// The repository of a second project, at `main`, from its own settings and the machine's. Its worktrees are in its
    /// own folder, and the machine's names of the shared install and the gate win, as the scripts read them. Without a
    /// name of the shared install it is only looked at, never cleaned.
    pub fn other(main: &Path, project: &str, machine: &str) -> Self {
        let get = |text: &str, key: &str| setup_value(text, key).filter(|v| !v.is_empty());
        let either =
            |first: &str, then: &str, key: &str| get(first, key).or_else(|| get(then, key));
        let name = |key: &str| either(machine, project, key).unwrap_or_default();
        Self {
            main: main.to_path_buf(),
            root: main.join(".claude").join("worktrees"),
            shared: name("TEAM_SHARED_INSTALL_WORKTREE"),
            gate: name("TEAM_GATE_WORKTREE"),
            base: either(project, machine, "TEAM_INTEGRATION_BRANCH")
                .unwrap_or_else(|| "staging".into()),
            github: get(project, "TEAM_GH_REPO").unwrap_or_default(),
        }
    }

    pub fn load(file: &Path) -> Result<Self, String> {
        let text = std::fs::read_to_string(file)
            .map_err(|e| format!("cannot read {}: {e}", file.display()))?;
        Self::read(&text)
    }

    /// The folder of every worktree git knows, the main checkout included, as git writes it.
    pub fn checkouts(&self) -> Result<Vec<PathBuf>, String> {
        Ok(self.entries()?.into_iter().map(|e| e.path).collect())
    }

    pub(crate) fn entries(&self) -> Result<Vec<Entry>, String> {
        let out = git_ok(&self.main, &["worktree", "list", "--porcelain", "-z"])?;
        let mut all: Vec<Entry> = Vec::new();
        for line in out.split('\0') {
            if let Some(p) = line.strip_prefix("worktree ") {
                all.push(Entry {
                    path: PathBuf::from(p.replace('/', "\\")),
                    ..Entry::default()
                });
                continue;
            }
            let Some(e) = all.last_mut() else { continue };
            if let Some(h) = line.strip_prefix("HEAD ") {
                e.head = h.into();
            } else if let Some(b) = line.strip_prefix("branch ") {
                e.branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).into());
            } else if line == "locked" || line.starts_with("locked ") {
                e.locked = true;
            }
        }
        Ok(all)
    }

    /// The last commits of the merged pull requests of `branch`, asked from GitHub. Only those merged into the
    /// integration branch or the main branch count: another branch may never have arrived anywhere.
    pub fn merged_on_github(&self, branch: &str) -> Result<Vec<String>, String> {
        let mut gh = Command::new("gh");
        gh.args(["pr", "list", "--state", "merged", "--head", branch]);
        gh.args(["--json", "headRefOid,baseRefName"]);
        if !self.github.is_empty() {
            gh.args(["--repo", &self.github]);
        }
        gh.current_dir(&self.main).env("GH_PROMPT_DISABLED", "1");
        let (code, out) = run(gh, Duration::from_secs(30))?;
        if code != 0 {
            return Err(format!("gh ended with {code}"));
        }
        let list: Vec<serde_json::Value> =
            serde_json::from_str(&out).map_err(|e| format!("gh: {e}"))?;
        let bases = [self.base.as_str(), "main", "master"];
        Ok(list
            .iter()
            .filter(|p| {
                p["baseRefName"]
                    .as_str()
                    .is_some_and(|b| bases.contains(&b))
            })
            .filter_map(|p| p["headRefOid"].as_str().map(str::to_string))
            .collect())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Finished: the automatic removal takes it.
    Goes,
    /// Holds work, or may be in use: only the owner removes it.
    Stays,
    /// Protected, in use or not understood: nobody removes it here.
    Never,
}

/// A worktree and what is known about it.
#[derive(Clone, Debug)]
pub struct Tree {
    pub path: PathBuf,
    /// The main checkout of its repository.
    pub main: PathBuf,
    pub name: String,
    /// None: no branch, only a commit.
    pub branch: Option<String>,
    pub head: String,
    pub size: u64,
    /// The last write in the folder, or the last commit or branch change.
    pub newest: u64,
    pub verdict: Verdict,
    pub reason: String,
    /// Commits that are not in the integration branch.
    pub unmerged: u64,
    /// Something in it may exist nowhere else: a file that is not committed, or a commit that is not merged.
    pub work: bool,
    /// The links that may be taken away, below `path`.
    links: Vec<PathBuf>,
    /// The last write in the folder to the full precision of the disk: two edits can be in one second.
    last: Option<SystemTime>,
    /// Commit, branch, `git status` and ignored files: a click counts only for the state the owner saw.
    state: String,
}

/// One entry of `git worktree list`.
#[derive(Clone, Debug, Default)]
pub(crate) struct Entry {
    pub(crate) path: PathBuf,
    head: String,
    pub(crate) branch: Option<String>,
    locked: bool,
}

/// Why a removal did not happen.
#[derive(Clone, Debug, PartialEq)]
pub enum Fail {
    /// The worktree is as it was.
    Kept(String),
    /// Something is gone from the shared install: no more automatic removals.
    Shared(String),
}

impl Fail {
    pub fn text(&self) -> &str {
        match self {
            Self::Kept(t) | Self::Shared(t) => t,
        }
    }
}

fn kept(why: impl ToString) -> Fail {
    Fail::Kept(why.to_string())
}

/// The repository of this PC's team-setup.env.
pub fn repo(s: &AppState) -> Result<Repo, String> {
    let file = s.lanes.config_file().ok_or("no team-setup.env")?;
    Repo::load(&file)
}

/// The repository of one project, to look at its worktrees.
pub fn repo_of(s: &AppState, project: &Project) -> Result<Repo, String> {
    if project.machine {
        return repo(s);
    }
    let file = s.lanes.config_file();
    let machine = file.and_then(|f| std::fs::read_to_string(f).ok());
    let machine = machine.unwrap_or_default();
    Ok(Repo::other(&project.root, &project.settings(), &machine))
}

/// Runs `f` with the real programs, jobs and GitHub, on the machine's repository. Blocking.
pub fn with_keeper<R>(s: &AppState, f: impl FnOnce(&Keeper) -> R) -> Result<R, String> {
    Ok(keeper(s, repo(s)?, f))
}

/// `with_keeper` on the repository of the project at `main`.
pub fn with_keeper_at<R>(
    s: &AppState,
    main: &Path,
    f: impl FnOnce(&Keeper) -> R,
) -> Result<R, String> {
    let projects = s.lock().projects.clone();
    let Some(project) = projects.at(main).filter(|p| !p.machine) else {
        return with_keeper(s, f);
    };
    let repo = repo_of(s, project)?;
    if repo.shared.is_empty() {
        return Err("TEAM_SHARED_INSTALL_WORKTREE is not set for it, so the shared install cannot be protected".into());
    }
    Ok(keeper(s, repo, f))
}

fn keeper<R>(s: &AppState, repo: Repo, f: impl FnOnce(&Keeper) -> R) -> R {
    let github = repo.clone();
    f(&Keeper {
        repo,
        live: &|| Live::now(s),
        merged: &|branch| github.merged_on_github(branch),
        now: unix(std::time::SystemTime::now()),
    })
}

/// The shared install lost something: no worktree is removed any more, and the owner hears it.
pub fn stop(s: &AppState, why: &str) {
    eprintln!("testdeck: no more worktrees are removed: {why}");
    s.lock().removals.stopped = Some(why.to_string());
    crate::notify::toast("Slipway removes no more worktrees", why);
}

pub struct Keeper<'a> {
    pub repo: Repo,
    /// What the programs and jobs use, read anew at every call.
    pub live: &'a dyn Fn() -> Live,
    /// The last commits of the merged pull requests of a branch.
    pub merged: &'a dyn Fn(&str) -> Result<Vec<String>, String>,
    pub now: u64,
}

/// Runs a program without a window and returns its exit code and output. It is ended after `time`.
pub(crate) fn run(mut cmd: Command, time: Duration) -> Result<(i32, String), String> {
    let name = cmd.get_program().to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{name} does not start: {e}"))?;
    let mut pipe = child.stdout.take().ok_or("no output")?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let read = pipe.read_to_end(&mut out).map(|_| out);
        let _ = tx.send(read);
    });
    let out = rx.recv_timeout(time);
    if out.is_err() {
        let _ = child.kill();
    }
    let code = child.wait().map_err(|e| format!("{name}: {e}"))?.code();
    let out = out
        .map_err(|_| format!("{name} took longer than {} s", time.as_secs()))?
        .map_err(|e| format!("{name}: {e}"))?;
    Ok((
        code.unwrap_or(-1),
        String::from_utf8_lossy(&out).into_owned(),
    ))
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> Result<(i32, String), String> {
    let mut cmd = Command::new("git");
    cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0");
    for var in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_PREFIX",
    ] {
        cmd.env_remove(var);
    }
    run(cmd, GIT_TIME)
}

/// The output of a git command that must succeed.
fn git_ok(dir: &Path, args: &[&str]) -> Result<String, String> {
    match git(dir, args)? {
        (0, out) => Ok(out.trim_end_matches(['\n', '\r']).to_string()),
        (code, _) => Err(format!("git {} ended with {code}", args.join(" "))),
    }
}

/// What a link points to, as a plain absolute path.
fn target(link: &Path) -> Option<PathBuf> {
    let t = std::fs::read_link(link).ok()?;
    let text = t.to_string_lossy();
    let plain = text
        .strip_prefix(r"\\?\")
        .or_else(|| text.strip_prefix(r"\??\"))
        .unwrap_or(&text);
    let t = PathBuf::from(plain);
    Some(if t.is_absolute() {
        t
    } else {
        link.parent()?.join(t)
    })
}

/// The `node_modules` of a checkout: at its top and in its first level of folders.
fn module_dirs(top: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![top.join("node_modules")];
    for e in std::fs::read_dir(top).into_iter().flatten().flatten() {
        if e.metadata().is_ok_and(|m| m.is_dir() && !is_link(&m)) && e.file_name() != "node_modules"
        {
            dirs.push(e.path().join("node_modules"));
        }
    }
    dirs.retain(|d| std::fs::symlink_metadata(d).is_ok());
    dirs
}

/// Whether the link `rel` of the worktree `top` is one a removal may take away: a `node_modules` junction, an entry of
/// a worktree's own Prisma client, or a link to something else in the same worktree.
fn known_link(top: &Path, rel: &Path) -> bool {
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
        .collect();
    let at = parts.iter().position(|p| p == "node_modules");
    let Some(at) = at else {
        // The target as written: `..` could lead out of the worktree.
        return target(&top.join(rel)).is_some_and(|t| {
            let up = t.components().any(|c| c == Component::ParentDir);
            !up && norm(&t) != norm(top) && under(&t, top)
        });
    };
    if at > 1 {
        return false;
    }
    let below = &parts[at + 1..];
    let own = || {
        let modules: PathBuf = rel.components().take(at + 1).collect();
        top.join(modules).join(OWN_CLIENT).is_file()
    };
    match below {
        [] => true,
        [_] => own(),
        [scope, _] => scope.starts_with('@') && own(),
        _ => false,
    }
}

/// Whether the ignored file `rel` (with `/`, as git writes it) is one that is made again or copied before the delete.
fn made(rel: &str) -> bool {
    // Git takes upper and lower case apart when it lists the reports to copy.
    let copied = KEEP.iter().any(|k| rel.starts_with(&format!("{k}/")));
    let rel = rel.to_lowercase();
    let mut dirs: Vec<&str> = rel.split('/').collect();
    let name = dirs.pop().unwrap_or_default();
    dirs.iter().any(|d| MADE_DIRS.contains(d))
        || MADE_FILES.iter().any(|end| name.ends_with(end))
        || copied
}

/// The files at or below `rel` that are not `made`. Links are taken away on their own and lead elsewhere.
fn written(top: &Path, rel: &str, out: &mut Vec<String>) -> std::io::Result<()> {
    let rel = rel.trim_end_matches('/');
    let path = top.join(rel);
    let md = std::fs::symlink_metadata(&path)?;
    if is_link(&md) || made(&format!("{rel}{}", if md.is_dir() { "/" } else { "" })) {
        return Ok(());
    }
    if !md.is_dir() {
        out.push(rel.to_string());
        return Ok(());
    }
    for e in std::fs::read_dir(&path)? {
        let name = e?.file_name();
        written(top, &format!("{rel}/{}", name.to_string_lossy()), out)?;
    }
    Ok(())
}

fn mtime(p: &Path) -> u64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .map_or(0, unix)
}

/// When the last commit or branch change in a worktree happened, from the last line of its log. Not the time of that
/// file: `git gc` writes the logs of all worktrees again.
fn last_move(git_dir: &Path) -> u64 {
    let log = std::fs::read(git_dir.join("logs").join("HEAD")).unwrap_or_default();
    let log = String::from_utf8_lossy(&log);
    // `<old> <new> <name> <<mail>> <seconds> <zone>\t<message>`
    let line = log.lines().last().unwrap_or_default();
    let who = line.split('\t').next().unwrap_or_default();
    who.rsplit(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
}

/// Renames a folder nobody works in. A virus scanner or the search index can hold a file in it for a moment.
fn rename_patiently(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last = removal::rename(from, to);
    for _ in 0..20 {
        if last.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
        last = removal::rename(from, to);
    }
    last
}

fn plural(n: usize, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

/// A worktree's own git folder and the folder its files are in; the second one moves during a removal.
struct At<'a> {
    git: &'a Path,
    files: &'a Path,
}

/// What a worktree holds beside its commits.
struct State {
    /// All of it, to compare.
    text: String,
    status: String,
    ignored: Vec<String>,
}

impl At<'_> {
    /// Git with both named: left to find them, it writes the moved folder's name into the repository.
    fn git(&self, args: &[&str]) -> Result<String, String> {
        let (g, f) = (
            format!("--git-dir={}", self.git.display()),
            format!("--work-tree={}", self.files.display()),
        );
        let mut all = vec![g.as_str(), f.as_str()];
        all.extend(args);
        git_ok(self.files, &all)
    }

    /// The ignored files somebody wrote. Only their names are read.
    fn ignored(&self) -> Result<Vec<String>, String> {
        // `--directory` names a folder that is ignored as a whole and does not enter it, so no link is followed.
        let args = ["ls-files", "--others", "--ignored", "--exclude-standard"];
        let found = self.git(&[&args[..], &["--directory", "-z"]].concat())?;
        let mut out = Vec::new();
        for rel in found.split('\0').filter(|r| !r.is_empty()) {
            written(self.files, rel, &mut out).map_err(|e| format!("{rel}: {e}"))?;
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// Commit, branch, `git status` and the ignored files somebody wrote.
    fn state(&self) -> Result<State, String> {
        let head = std::fs::read_to_string(self.git.join("HEAD")).map_err(|e| e.to_string())?;
        let commit = self.git(&["rev-parse", "HEAD"])?;
        let status = self.git(&["status", "--porcelain=v1", "-z", "--untracked-files=all"])?;
        let ignored = self.ignored()?;
        let names = ignored.join("\0");
        Ok(State {
            text: format!("{commit}\n{}\n{status}\n{names}", head.trim()),
            status,
            ignored,
        })
    }
}

impl Keeper<'_> {
    fn main(&self, args: &[&str]) -> Result<String, String> {
        git_ok(&self.repo.main, args)
    }

    /// Exit code 0 is yes and 1 is no; the rest is an error.
    fn asks(&self, args: &[&str]) -> Result<bool, String> {
        match git(&self.repo.main, args)? {
            (0, _) => Ok(true),
            (1, _) => Ok(false),
            (code, _) => Err(format!("git {} ended with {code}", args.join(" "))),
        }
    }

    fn base(&self) -> String {
        format!("origin/{}", self.repo.base)
    }

    /// The names in every `node_modules` of the shared install. An error when there are none.
    fn shared(&self) -> Result<BTreeMap<PathBuf, BTreeSet<OsString>>, String> {
        let top = self.repo.root.join(&self.repo.shared);
        let mut all = BTreeMap::new();
        for dir in module_dirs(&top) {
            // Names with a dot come and go (`.cache`, npm's own folders).
            let names: BTreeSet<OsString> = std::fs::read_dir(&dir)
                .map_err(|e| format!("cannot read {}: {e}", dir.display()))?
                .flatten()
                .map(|e| e.file_name())
                .filter(|n| !n.to_string_lossy().starts_with('.'))
                .collect();
            if !names.is_empty() {
                all.insert(dir, names);
            }
        }
        if all.is_empty() {
            return Err(format!(
                "The shared install in {} is missing or empty, so nothing is removed",
                top.display()
            ));
        }
        Ok(all)
    }

    fn shared_whole(&self, before: &BTreeMap<PathBuf, BTreeSet<OsString>>) -> Result<(), Fail> {
        for (dir, names) in before {
            let lost = names.iter().find(|n| !dir.join(n).exists());
            if let Some(lost) = lost {
                return Err(Fail::Shared(format!(
                    "{} is gone from the shared install",
                    dir.join(lost).display()
                )));
            }
        }
        Ok(())
    }

    /// Every worktree directly in the worktrees folder, with its verdict. Reads only. Blocking: git, GitHub and a walk
    /// through every folder.
    pub fn list(&self) -> Result<Vec<Tree>, String> {
        let _one = LIST.lock().unwrap_or_else(|e| e.into_inner());
        self.shared()?;
        let live = (self.live)();
        let entries = self.repo.entries()?;
        Ok(entries
            .iter()
            .filter(|e| self.mine(e))
            .map(|e| self.judge(e, &entries, &live).0)
            .collect())
    }

    fn mine(&self, e: &Entry) -> bool {
        let parent = e.path.parent().map(norm);
        parent == Some(norm(&self.repo.root)) && std::fs::symlink_metadata(&e.path).is_ok()
    }

    /// The verdict, and the worktree's own git folder when git could tell it.
    fn judge(&self, e: &Entry, entries: &[Entry], live: &Live) -> (Tree, PathBuf) {
        let mut t = Tree {
            path: e.path.clone(),
            main: self.repo.main.clone(),
            name: e
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            branch: e.branch.clone(),
            head: e.head.clone(),
            size: 0,
            newest: 0,
            verdict: Verdict::Never,
            reason: String::new(),
            unmerged: 0,
            work: false,
            links: Vec::new(),
            last: None,
            state: String::new(),
        };
        let mut git_dir = PathBuf::new();
        (t.verdict, t.reason) = match self.never(e, entries, live, &mut t) {
            Err(why) => (Verdict::Never, why),
            Ok(found) => match self.work(&found, &mut t, &mut git_dir) {
                Err(why) => (Verdict::Never, format!("Git cannot be asked: {why}")),
                Ok(Err(why)) => (Verdict::Stays, why),
                Ok(Ok(why)) => (Verdict::Goes, why),
            },
        };
        (t, git_dir)
    }

    /// The reasons nobody may remove it. Fills in the size and the links.
    fn never(
        &self,
        e: &Entry,
        entries: &[Entry],
        live: &Live,
        t: &mut Tree,
    ) -> Result<Survey, String> {
        let is = |name: &str| !name.is_empty() && t.name.eq_ignore_ascii_case(name);
        if is(&self.repo.shared) {
            return Err("The install every worktree shares".into());
        }
        if is(&self.repo.gate) {
            return Err("The full check runs here".into());
        }
        let found = survey(&e.path).map_err(|e| format!("Cannot be read: {e}"))?;
        (t.size, t.newest, t.last) = (found.size, found.newest(), found.last);
        if e.locked {
            return Err("Locked in git".into());
        }
        if live.uses(&e.path) {
            return Err("A program or a job uses it".into());
        }
        for link in &found.links {
            let rel = link.strip_prefix(&e.path).map_err(|e| e.to_string())?;
            if rel.as_os_str().is_empty() || !known_link(&e.path, rel) {
                return Err(format!(
                    "Holds a link of an unknown kind: {}",
                    rel.display()
                ));
            }
            t.links.push(rel.to_path_buf());
        }
        let user = entries
            .iter()
            .filter(|o| norm(&o.path) != norm(&e.path))
            .find(|o| {
                module_dirs(&o.path)
                    .iter()
                    .any(|d| target(d).is_some_and(|to| under(&to, &e.path)))
            });
        if let Some(o) = user {
            return Err(format!("{} uses its node_modules", o.path.display()));
        }
        Ok(found)
    }

    /// `Ok(Ok)`: finished, and why. `Ok(Err)`: the work or the use that keeps it.
    fn work(
        &self,
        found: &Survey,
        t: &mut Tree,
        git_dir: &mut PathBuf,
    ) -> Result<Result<String, String>, String> {
        *git_dir = PathBuf::from(git_ok(&t.path, &["rev-parse", "--absolute-git-dir"])?);
        let at = At {
            git: git_dir,
            files: &t.path,
        };
        t.newest = t.newest.max(mtime(&git_dir.join("HEAD")));
        t.newest = t.newest.max(last_move(git_dir));
        let State {
            text,
            status,
            ignored,
        } = at.state()?;
        t.state = text;
        let base = self.base();
        let count = |args: &[&str]| -> Result<u64, String> {
            self.main(args)?.parse().map_err(|_| "no number".into())
        };
        t.unmerged = count(&["rev-list", "--count", &t.head, "--not", &base])?;

        let mut why: Vec<String> = Vec::new();
        let new = status.split('\0').filter(|l| l.starts_with("?? ")).count();
        let all = status.split('\0').filter(|l| is_status(l)).count();
        if all > new {
            why.push(format!(
                "{} not committed",
                plural(all - new, "changed file")
            ));
        }
        if new > 0 {
            why.push(format!("{} git does not know", plural(new, "file")));
        }
        if why.is_empty() && !status.is_empty() {
            why.push("changes that are not committed".into());
        }
        let open = [
            "rebase-merge",
            "rebase-apply",
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "BISECT_LOG",
        ];
        if open.iter().any(|f| git_dir.join(f).exists()) {
            why.push("a merge or rebase is not finished".into());
        }
        // Git reports no change in a file marked "assume unchanged" or "skip worktree".
        let marked = at.git(&["ls-files", "-v"])?;
        if marked
            .lines()
            .any(|l| l.starts_with(|c: char| c.is_ascii_lowercase() || c == 'S'))
        {
            why.push("git was told not to look at some files".into());
        }
        if let Some(r) = found.repos.first() {
            let rel = r.strip_prefix(&t.path).unwrap_or(r);
            why.push(format!("another repository in {}", rel.display()));
        } else if let Some(first) = ignored.first() {
            why.push(match ignored.len() {
                1 => format!("a file git ignores: {first}"),
                n => format!("{n} files git ignores, the first is {first}"),
            });
        }
        t.work = !why.is_empty();
        let quiet = self.now.saturating_sub(t.newest);
        let contained = t.unmerged == 0 || self.only_clean_merges(&t.head)?;
        if contained && quiet >= QUIET {
            if why.is_empty() {
                return Ok(Ok(format!(
                    "All its commits are in {base}, and nothing was written in it for {} hours",
                    quiet / HOUR
                )));
            }
            return Ok(Err(sentence(&why)));
        }
        let merged = match &t.branch {
            Some(b) if why.is_empty() || !contained => (self.merged)(b),
            _ => Ok(Vec::new()),
        };
        let by_pr = merged.as_ref().is_ok_and(|m| m.contains(&t.head));
        if by_pr {
            if quiet < MERGED_QUIET {
                why.push("merged, and used in the last hour".into());
            }
            if why.is_empty() {
                return Ok(Ok("Its pull request is merged with this last commit".into()));
            }
            return Ok(Err(sentence(&why)));
        }
        if contained {
            why.push("no merged pull request, and used in the last 24 hours".into());
        } else {
            t.work = true;
            let lost = count(&["rev-list", "--count", &t.head, "--not", "--remotes=origin"])?;
            let mut text = format!("{} not in {base}", plural(t.unmerged as usize, "commit"));
            if lost > 0 {
                text.push_str(&format!(", {lost} of them only on this PC"));
            }
            why.push(text);
        }
        if let Err(e) = merged {
            why.push(format!("GitHub did not answer ({e})"));
        }
        Ok(Err(sentence(&why)))
    }

    /// Every commit the integration branch lacks is git's own merge of two commits it has: nothing in it is new. The
    /// "merge with staging" at the end of a branch is one.
    fn only_clean_merges(&self, head: &str) -> Result<bool, String> {
        let base = self.base();
        let list = self.main(&["rev-list", "--parents", head, "--not", &base])?;
        for line in list.lines() {
            let ids: Vec<&str> = line.split(' ').collect();
            let [merge, a, b] = ids[..] else {
                return Ok(false);
            };
            for p in [a, b] {
                if !self.asks(&["merge-base", "--is-ancestor", p, &base])? {
                    return Ok(false);
                }
            }
            // Exit code 1 is a conflict: somebody solved it by hand.
            let (code, auto) = git(&self.repo.main, &["merge-tree", "--write-tree", a, b])?;
            let tree = self.main(&["rev-parse", &format!("{merge}^{{tree}}")])?;
            if code != 0 || auto.lines().next() != Some(tree.as_str()) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Removes the worktree `shown` when it is still as it was shown. The owner's click may remove one that `Stays`;
    /// nothing removes a `Never`. `log` gets the path, the size and the reason. Returns what to tell the owner.
    pub fn remove(
        &self,
        shown: &Tree,
        by_owner: bool,
        log: &dyn Fn(&Path, u64, &str),
    ) -> Result<String, Fail> {
        let _one = REMOVAL.lock().unwrap_or_else(|e| e.into_inner());
        self.finish_earlier(log);
        let shared = self.shared().map_err(kept)?;
        let entries = self.repo.entries().map_err(kept)?;
        let entry = entries
            .iter()
            .find(|e| norm(&e.path) == norm(&shown.path) && self.mine(e))
            .ok_or_else(|| kept("The worktree is not there any more"))?;
        let (tree, git_dir) = self.judge(entry, &entries, &(self.live)());
        match tree.verdict {
            Verdict::Goes => {}
            Verdict::Stays if by_owner => {}
            _ => return Err(kept(&tree.reason)),
        }
        // A second edit of a changed file leaves `git status` as it was, so the time counts too.
        if tree.state != shown.state || tree.last != shown.last {
            return Err(kept("It changed since you looked. Look again"));
        }
        let end = |name: &str| self.repo.root.join(format!("{}{name}", tree.name));
        let (moved, gone) = (end(REMOVING), end(REMOVED));
        if gone.exists() || moved.exists() {
            return Err(kept(format!(
                "What is left of an earlier {} is still there",
                tree.name
            )));
        }
        removal::rename(&tree.path, &moved)
            .map_err(|e| kept(format!("A program holds the folder: {e}")))?;
        let ready = self
            .empty_of_links(&tree, &git_dir, &moved)
            .map_err(kept)
            .and_then(|()| self.shared_whole(&shared))
            .and_then(|()| rename_patiently(&moved, &gone).map_err(kept));
        if let Err(why) = ready {
            return Err(self.put_back(&moved, &tree.path, why));
        }

        // From here on it is removed: what stays behind is deleted later.
        let whole = delete(&gone);
        let mut notes = Vec::new();
        if let Err(e) = &whole {
            notes.push(format!("a part is deleted later ({e})"));
        }
        if let Err(e) = self.prune() {
            notes.push(format!("git still lists it ({e})"));
        }
        notes.push(self.drop_branch(&tree));
        let who = if by_owner {
            "removed by you"
        } else {
            "worktree"
        };
        let notes = notes.join("; ");
        log(
            &tree.path,
            tree.size,
            &format!("{who}: {}; {notes}", tree.reason),
        );
        self.shared_whole(&shared)?;
        Ok(format!("Removed {}: {notes}.", tree.name))
    }

    /// The last checks on the folder that nobody holds any more, the copies, and the links. An error leaves it whole,
    /// but for links already taken away.
    fn empty_of_links(&self, tree: &Tree, git_dir: &Path, moved: &Path) -> Result<(), String> {
        let at = At {
            git: git_dir,
            files: moved,
        };
        if at.state()?.text != tree.state {
            return Err("It changed at the last moment".into());
        }
        let found = survey(moved).map_err(|e| e.to_string())?;
        if found.last > tree.last {
            return Err("Something was written in it at the last moment".into());
        }
        let links = found.links;
        let rel = |l: &PathBuf| l.strip_prefix(moved).map(Path::to_path_buf).ok();
        if links
            .iter()
            .map(rel)
            .ne(tree.links.iter().cloned().map(Some))
        {
            return Err("Its links changed at the last moment".into());
        }
        self.copy_reports(&at, &tree.name)?;
        for link in &links {
            removal::unlink(link).map_err(|e| format!("{}: {e}", link.display()))?;
        }
        match survey(moved).map_err(|e| e.to_string())?.links.first() {
            Some(left) => Err(format!("{} is still a link", left.display())),
            None => Ok(()),
        }
    }

    /// Copies the reports and notes git does not know to the main checkout. One that is there with other words gets the
    /// worktree's name.
    fn copy_reports(&self, at: &At, name: &str) -> Result<(), String> {
        let mut args = vec!["ls-files", "--others", "-z", "--"];
        args.extend(KEEP);
        for rel in at.git(&args)?.split('\0').filter(|r| !r.is_empty()) {
            let (from, to) = (at.files.join(rel), self.repo.main.join(rel));
            let fail = |e: std::io::Error| format!("{rel} cannot be copied: {e}");
            let bytes = std::fs::read(&from).map_err(fail)?;
            let stem = to.file_stem().unwrap_or_default().to_string_lossy();
            let ext = to
                .extension()
                .map_or(String::new(), |e| format!(".{}", e.to_string_lossy()));
            let names = (0..100).map(|n| match n {
                0 => to.clone(),
                1 => to.with_file_name(format!("{stem}.{name}{ext}")),
                _ => to.with_file_name(format!("{stem}.{name}-{n}{ext}")),
            });
            let mut done = false;
            for to in names {
                if to.exists() {
                    done = std::fs::read(&to).is_ok_and(|b| b == bytes);
                } else {
                    std::fs::create_dir_all(to.parent().unwrap_or(&to)).map_err(fail)?;
                    std::fs::copy(&from, &to).map_err(fail)?;
                    done = std::fs::read(&to).map_err(fail)? == bytes;
                }
                if done {
                    break;
                }
            }
            if !done {
                return Err(format!("{rel} cannot be copied"));
            }
        }
        Ok(())
    }

    fn put_back(&self, moved: &Path, path: &Path, why: Fail) -> Fail {
        if rename_patiently(moved, path).is_ok() {
            return why;
        }
        let text = format!(
            "{}. The folder is now called {} and gets its name back later",
            why.text(),
            moved.display()
        );
        match why {
            Fail::Kept(_) => Fail::Kept(text),
            Fail::Shared(_) => Fail::Shared(text),
        }
    }

    /// Lets git forget the worktrees whose folder is gone. Not while one waits for its name: git would forget that one
    /// too, with its index and the only reference to a commit without a branch.
    fn prune(&self) -> Result<(), String> {
        let waits = std::fs::read_dir(&self.repo.root)
            .map_err(|e| e.to_string())?
            .flatten()
            .any(|e| e.file_name().to_string_lossy().ends_with(REMOVING));
        if waits {
            return Err("another folder waits for its name".into());
        }
        self.main(&["worktree", "prune"]).map(drop)
    }

    /// What a crash or a held file left: a folder whose checks had not ended gets its name back, one that was already
    /// removed is deleted.
    fn finish_earlier(&self, log: &dyn Fn(&Path, u64, &str)) {
        let all: Vec<(PathBuf, String)> = std::fs::read_dir(&self.repo.root)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| (e.path(), e.file_name().to_string_lossy().into_owned()))
            .collect();
        let mut changed = false;
        for (from, name) in &all {
            if let Some(first) = name.strip_suffix(REMOVING) {
                let path = self.repo.root.join(first);
                if !path.exists() {
                    changed |= removal::rename(from, &path).is_ok();
                }
            }
        }
        for (path, name) in &all {
            if name.ends_with(REMOVED) {
                // A link in it was never there when the name was given: then it is not ours to delete.
                let Ok(found) = survey(path) else {
                    continue;
                };
                if found.links.is_empty() && delete(path).is_ok() {
                    log(path, found.size, "the rest of a removed worktree");
                    changed = true;
                }
            }
        }
        // A folder that waited kept git from forgetting the ones removed meanwhile.
        if changed {
            let _ = self.prune();
        }
    }

    /// Deletes the local branch of a removed worktree when every commit in it is safe, and says what happened.
    fn drop_branch(&self, t: &Tree) -> String {
        let Some(b) = &t.branch else {
            return format!("it stood at {}", t.head);
        };
        let stays = |why: &str| format!("branch {b} stays at {} ({why})", t.head);
        if [self.repo.base.as_str(), "main", "master"].contains(&b.as_str()) {
            return stays("a main branch");
        }
        if t.unmerged > 0 && t.verdict != Verdict::Goes {
            return stays("it holds commits that are not merged");
        }
        match self.repo.entries() {
            Ok(all) if all.iter().any(|e| e.branch.as_ref() == Some(b)) => {
                return stays("a worktree uses it");
            }
            Err(e) => return stays(&e),
            Ok(_) => {}
        }
        // Only when the branch still ends where the check saw it.
        let name = format!("refs/heads/{b}");
        match self.main(&["update-ref", "-d", &name, &t.head]) {
            Ok(_) => {
                let _ = self.main(&["config", "--remove-section", &format!("branch.{b}")]);
                format!("branch {b} deleted, it was {}", t.head)
            }
            Err(e) => stays(&e),
        }
    }

    /// Removes everything that `Goes`, and finishes what an earlier run left.
    pub fn auto(&self, log: &dyn Fn(&Path, u64, &str)) -> Result<Vec<String>, Fail> {
        {
            let _one = REMOVAL.lock().unwrap_or_else(|e| e.into_inner());
            self.shared().map_err(kept)?;
            self.finish_earlier(log);
        }
        let mut out = Vec::new();
        for t in self.list().map_err(kept)? {
            if t.verdict != Verdict::Goes {
                continue;
            }
            match self.remove(&t, false, log) {
                Ok(text) => out.push(text),
                Err(Fail::Kept(why)) => out.push(format!("Kept {}: {why}.", t.name)),
                Err(broken) => return Err(broken),
            }
        }
        Ok(out)
    }
}

/// `XY path`; the old name of a renamed file is a part of its own without the two letters.
fn is_status(l: &str) -> bool {
    let b = l.as_bytes();
    b.len() > 3 && b[2] == b' ' && b[..2].iter().all(|c| b" MADRCUT?!".contains(c))
}

/// "3 changed files not committed; 1 commit not in origin/x", with a capital letter.
fn sentence(parts: &[String]) -> String {
    let text = parts.join("; ");
    let mut c = text.chars();
    c.next()
        .map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}

/// A program that scans new names (a virus scanner, the search index) can hold a file for a moment.
fn delete(path: &Path) -> std::io::Result<()> {
    let mut last = Ok(());
    for _ in 0..5 {
        last = std::fs::remove_dir_all(path);
        if last.is_ok() || !path.exists() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(400));
    }
    last
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::removal::tests::{age, file, junction, scratch, Sleeper};
    use std::cell::RefCell;
    use std::time::UNIX_EPOCH;

    const DAY: u64 = 24 * HOUR;

    /// A throwaway origin, a main checkout and its worktrees folder with a shared install.
    pub(crate) struct Yard {
        top: PathBuf,
        pub(crate) repo: Repo,
        _guard: crate::mirror::Scratch,
    }

    /// A PC whose team-setup.env names the repository of a test.
    pub(crate) struct Pc(PathBuf);
    impl crate::lanes::Host for Pc {
        fn gate(&self) -> Option<PathBuf> {
            None
        }
        fn config_file(&self) -> Option<PathBuf> {
            Some(self.0.clone())
        }
        fn probe(&self, _port: u16, _version: &str) -> crate::lanes::Port {
            crate::lanes::Port::Closed
        }
        fn mysqld(&self, _port: u16) -> Option<crate::lanes::Mysqld> {
            None
        }
        fn start(&self, _lock: &Path, _lane: usize) -> Result<i32, String> {
            Err("no lanes".into())
        }
        fn stop_idle(&self) -> Result<i32, String> {
            Err("no lanes".into())
        }
    }

    pub(crate) fn g(dir: &Path, args: &[&str]) -> String {
        let mut all = vec!["-c", "user.name=t", "-c", "user.email=t"];
        all.extend(["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"]);
        all.extend(args);
        git_ok(dir, &all).unwrap()
    }

    impl Yard {
        pub(crate) fn new(tag: &str) -> Self {
            let (top, guard) = scratch(tag);
            let main = top.join("main");
            g(
                &top,
                &["init", "-q", "--bare", "-b", "staging", "origin.git"],
            );
            g(&top, &["init", "-q", "-b", "staging", "main"]);
            // Absolute: a worktree reads a relative one from its own folder.
            let origin = top.join("origin.git");
            g(
                &main,
                &["remote", "add", "origin", origin.to_str().unwrap()],
            );
            file(&main.join(".gitignore"), "node_modules\n.claude/\n*.log\n");
            file(&main.join("CLAUDE.md"), "rules\n");
            file(&main.join("server").join("a.js"), "1\n");
            file(&main.join("tests").join("a.test.js"), "1\n");
            g(&main, &["add", "-A"]);
            g(&main, &["commit", "-qm", "first"]);
            g(&main, &["push", "-q", "origin", "staging"]);
            let root = main.join(".claude").join("worktrees");
            let yard = Self {
                repo: Repo {
                    main,
                    root,
                    shared: "wShared".into(),
                    gate: "wGate".into(),
                    base: "staging".into(),
                    github: String::new(),
                },
                top,
                _guard: guard,
            };
            for name in ["wShared", "wGate"] {
                let w = yard.root().join(name);
                g(
                    yard.main(),
                    &["worktree", "add", "-q", "--detach", w.to_str().unwrap()],
                );
            }
            for package in ["typescript", "@prisma/client", "jest"] {
                for dir in ["server", "tests"] {
                    let p = yard.install(dir).join(package).join("index.js");
                    file(&p, "precious");
                }
            }
            yard
        }

        pub(crate) fn main(&self) -> &Path {
            &self.repo.main
        }

        fn root(&self) -> &Path {
            &self.repo.root
        }

        fn install(&self, dir: &str) -> PathBuf {
            self.root().join("wShared").join(dir).join("node_modules")
        }

        /// A new worktree with its own branch, linked to the shared install as new-worktree.sh does it.
        pub(crate) fn tree(&self, name: &str) -> PathBuf {
            let w = self.root().join(name);
            let branch = format!("batch/{name}");
            let args = ["worktree", "add", "-q", "-b", &branch, w.to_str().unwrap()];
            g(self.main(), &[&args[..], &["origin/staging"]].concat());
            for dir in ["server", "tests"] {
                junction(&w.join(dir).join("node_modules"), &self.install(dir));
            }
            w
        }

        /// A worktree nobody touched for five days.
        pub(crate) fn idle(&self, name: &str) -> PathBuf {
            let w = self.tree(name);
            let git_dir = self.main().join(".git").join("worktrees").join(name);
            let log = git_dir.join("logs").join("HEAD");
            let text = std::fs::read_to_string(&log).unwrap();
            let (now, made) = (unix(std::time::SystemTime::now()), last_move(&git_dir));
            assert!(made + HOUR > now && made <= now, "{text}");
            let old = (now - 5 * DAY).to_string();
            std::fs::write(&log, text.replace(&made.to_string(), &old)).unwrap();
            age(&w, 5 * DAY);
            age(&git_dir, 5 * DAY);
            w
        }

        /// The team-setup.env of a PC with this repository.
        pub(crate) fn pc(&self) -> Pc {
            let path = self.top.join("team-setup.env");
            let main = self.main().display();
            let text = format!("TEAM_REPO=\"{main}\"\nTEAM_SHARED_INSTALL_WORKTREE=\"wShared\"\nTEAM_GATE_WORKTREE=\"wGate\"\n");
            file(&path, &text);
            Pc(path)
        }

        /// A commit in the worktree, pushed.
        pub(crate) fn commit(&self, w: &Path, name: &str) -> String {
            file(&w.join(name), name);
            g(w, &["add", name]);
            g(w, &["commit", "-qm", name]);
            g(w, &["push", "-q", "origin", "HEAD"]);
            g(w, &["rev-parse", "HEAD"])
        }

        /// Merges the branch of `w` into origin/staging.
        fn merge(&self, w: &Path) {
            let branch = g(w, &["branch", "--show-current"]);
            g(
                self.main(),
                &["merge", "-q", "--no-ff", "-m", "merge", &branch],
            );
            g(self.main(), &["push", "-q", "origin", "staging"]);
        }

        fn intact(&self) {
            for dir in ["server", "tests"] {
                for package in ["typescript", "@prisma/client", "jest"] {
                    let p = self.install(dir).join(package).join("index.js");
                    assert_eq!(std::fs::read_to_string(p).unwrap(), "precious");
                }
            }
        }

        /// Runs `f` with a keeper for whom GitHub knows `merged` and the clock is `later` seconds ahead.
        fn keeper<R>(&self, merged: &[String], later: u64, f: impl FnOnce(&Keeper) -> R) -> R {
            let live = Live::processes;
            let merged = |_: &str| Ok(merged.to_vec());
            f(&Keeper {
                repo: self.repo.clone(),
                live: &live,
                merged: &merged,
                now: unix(std::time::SystemTime::now()) + later,
            })
        }

        /// The verdict and reason of one worktree.
        fn verdict(&self, name: &str, merged: &[String], later: u64) -> (Verdict, String) {
            let t = self.tree_of(name, merged, later);
            (t.verdict, t.reason)
        }

        fn tree_of(&self, name: &str, merged: &[String], later: u64) -> Tree {
            let all = self.keeper(merged, later, |k| k.list().unwrap());
            all.into_iter().find(|t| t.name == name).unwrap()
        }

        /// Removes `name` as the automatic removal (or the owner) does; the result and the log.
        fn remove(
            &self,
            name: &str,
            merged: &[String],
            later: u64,
            by_owner: bool,
        ) -> (Result<String, Fail>, Vec<String>) {
            let lines = RefCell::new(Vec::new());
            let log = |p: &Path, size: u64, why: &str| {
                let name = p.file_name().unwrap().to_string_lossy();
                lines
                    .borrow_mut()
                    .push(format!("{name}|{}|{why}", size > 0));
            };
            let t = self.tree_of(name, merged, later);
            let out = self.keeper(merged, later, |k| k.remove(&t, by_owner, &log));
            (out, lines.into_inner())
        }

        fn has_branch(&self, name: &str) -> bool {
            let name = format!("refs/heads/batch/{name}");
            git(self.main(), &["rev-parse", "-q", "--verify", &name])
                .unwrap()
                .0
                == 0
        }

        fn listed(&self, w: &Path) -> bool {
            let out = g(self.main(), &["worktree", "list", "--porcelain"]);
            norm(Path::new(&out))
                .to_string_lossy()
                .contains(&*norm(w).to_string_lossy())
        }
    }

    #[track_caller]
    fn is(got: (Verdict, String), verdict: Verdict, part: &str) {
        assert!(
            got.0 == verdict && got.1.contains(part),
            "{got:?}, not {verdict:?} {part:?}"
        );
    }

    #[test]
    fn a_second_projects_names_are_read_as_the_scripts_read_them() {
        let project = "TEAM_SHARED_INSTALL_WORKTREE=\"mine\"\nTEAM_GATE_WORKTREE=\"gate\"\n\
                       TEAM_INTEGRATION_BRANCH=\"next\"\nTEAM_WORKTREES_DIR=\"C:/elsewhere\"\n";
        let machine = "TEAM_SHARED_INSTALL_WORKTREE=\"wShared\"\nTEAM_GH_REPO=\"o/first\"\n";
        let r = Repo::other(Path::new("C:\\two"), project, machine);
        assert_eq!((r.shared.as_str(), r.gate.as_str()), ("wShared", "gate"));
        assert_eq!((r.base.as_str(), r.github.as_str()), ("next", ""));
        assert_eq!(r.root, Path::new("C:\\two\\.claude\\worktrees"));
    }

    #[test]
    fn a_new_worktree_without_commits_stays() {
        let y = Yard::new("new");
        let w = y.tree("w1");
        is(
            y.verdict("w1", &[], 0),
            Verdict::Stays,
            "used in the last 24 hours",
        );
        is(
            y.verdict("w1", &[], DAY - 600),
            Verdict::Stays,
            "used in the last 24 hours",
        );
        let (out, log) = y.remove("w1", &[], 0, false);
        assert!(out.is_err() && log.is_empty());
        let removed = y.keeper(&[], 0, |k| k.auto(&|_, _, _| panic!("removed something")));
        assert_eq!(removed.unwrap(), Vec::<String>::new());
        assert!(w.join("server/node_modules/typescript/index.js").exists());
        // An old checkout whose last file was written now is in use as well.
        age(&w, 3 * DAY);
        file(&w.join("server").join("run.log"), "x");
        is(
            y.verdict("w1", &[], 0),
            Verdict::Stays,
            "used in the last 24 hours",
        );
        // Nobody touched it for a day: it is a finished one.
        is(
            y.verdict("w1", &[], DAY + 60),
            Verdict::Goes,
            "All its commits are in origin/staging",
        );
    }

    #[test]
    fn a_merged_worktree_goes_and_the_shared_install_stays() {
        let y = Yard::new("merged");
        let w = y.tree("w1");
        let head = y.commit(&w, "b.js");
        let merged = [head.clone()];
        file(&w.join(".claude/reports/found.md"), "found");
        file(&w.join(".claude/reports/both.md"), "from the worktree");
        file(
            &y.main().join(".claude/reports/both.md"),
            "from the main checkout",
        );
        file(&w.join(".claude/agent-memory/x/note.md"), "note");
        file(&w.join("server/run.log"), "ignored");
        is(
            y.verdict("w1", &[], HOUR + 60),
            Verdict::Stays,
            "1 commit not in origin/staging",
        );
        is(
            y.verdict("w1", &merged, 60),
            Verdict::Stays,
            "used in the last hour",
        );
        assert!(y.tree_of("w1", &[], HOUR + 60).work);
        assert!(!y.tree_of("w1", &merged, 60).work, "its work is merged");
        is(
            y.verdict("w1", &merged, HOUR + 60),
            Verdict::Goes,
            "pull request is merged",
        );
        let other = y.commit(&w, "c.js");
        is(
            y.verdict("w1", &merged, HOUR + 60),
            Verdict::Stays,
            "2 commits not in",
        );
        let (out, log) = y.remove("w1", std::slice::from_ref(&other), HOUR + 60, false);
        let text = out.unwrap();
        assert!(
            text.contains(&format!("branch batch/w1 deleted, it was {other}")),
            "{text}"
        );
        assert_eq!(log.len(), 1);
        assert!(
            log[0].starts_with("w1|true|worktree: Its pull request is merged"),
            "{log:?}"
        );
        assert!(!w.exists() && !y.listed(&w) && !y.has_branch("w1"));
        let left: Vec<_> = std::fs::read_dir(y.root()).unwrap().flatten().collect();
        assert_eq!(left.len(), 2, "{left:?}");
        y.intact();
        let read = |rel: &str| std::fs::read_to_string(y.main().join(".claude").join(rel)).unwrap();
        assert_eq!(read("reports/found.md"), "found");
        assert_eq!(read("reports/both.md"), "from the main checkout");
        assert_eq!(read("reports/both.w1.md"), "from the worktree");
        assert_eq!(read("agent-memory/x/note.md"), "note");
    }

    #[test]
    fn unsaved_work_stays_and_goes_only_with_the_owners_click() {
        let y = Yard::new("unsaved");
        let late = 3 * DAY;
        let w = y.tree("edited");
        file(&w.join("server/a.js"), "2\n");
        is(
            y.verdict("edited", &[], late),
            Verdict::Stays,
            "1 changed file not committed",
        );
        let w = y.tree("rules");
        file(&w.join("CLAUDE.md"), "mine\n");
        is(
            y.verdict("rules", &[], late),
            Verdict::Stays,
            "1 changed file not committed",
        );
        let w = y.tree("new-file");
        file(&w.join("server/new.js"), "x");
        file(&w.join("server/deep/new.js"), "x");
        is(
            y.verdict("new-file", &[], late),
            Verdict::Stays,
            "2 files git does not know",
        );
        let w = y.tree("hidden");
        g(&w, &["update-index", "--assume-unchanged", "server/a.js"]);
        file(&w.join("server/a.js"), "2\n");
        is(
            y.verdict("hidden", &[], late),
            Verdict::Stays,
            "not to look",
        );
        let w = y.tree("ignored");
        file(&y.main().join(".git/info/exclude"), ".env\n*.dat\ndist\n");
        file(&w.join("server/dist/a.js"), "made");
        file(&w.join("server/run.log"), "made");
        file(&w.join(".claude/reports/r.md"), "copied");
        is(y.verdict("ignored", &[], late), Verdict::Goes, "");
        file(&w.join("server/.env"), "by hand");
        is(
            y.verdict("ignored", &[], late),
            Verdict::Stays,
            "A file git ignores: server/.env",
        );
        file(&w.join(".claude/deep/x.md"), "in a folder git ignores");
        let shown = y.tree_of("ignored", &[], late);
        assert!(shown
            .reason
            .contains("2 files git ignores, the first is .claude/deep/x.md"));
        // One more since the owner looked: the click does not count.
        file(&w.join("server/late.dat"), "by hand");
        let out = y.keeper(&[], late, |k| k.remove(&shown, true, &|_, _, _| ()));
        assert!(out.unwrap_err().text().contains("changed since you looked"));
        assert!(w.join("server/.env").exists());
        // Git does not find it below `.claude/reports`, so nothing would copy it.
        let w = y.tree("spelled");
        file(&w.join(".claude/Reports/r.md"), "x");
        is(
            y.verdict("spelled", &[], late),
            Verdict::Stays,
            "A file git ignores: .claude/Reports/r.md",
        );
        let w = y.tree("inner");
        g(&w, &["init", "-q", "x.log"]);
        is(
            y.verdict("inner", &[], late),
            Verdict::Stays,
            "Another repository in x.log",
        );
        let w = y.tree("local");
        file(&w.join("d.js"), "x");
        g(&w, &["add", "d.js"]);
        g(&w, &["commit", "-qm", "d"]);
        let head = g(&w, &["rev-parse", "HEAD"]);
        is(
            y.verdict("local", &[], late),
            Verdict::Stays,
            "1 of them only on this PC",
        );

        let done = y.keeper(&[], late, |k| {
            k.auto(&|_, _, _| panic!("removed something"))
        });
        assert!(done.unwrap().is_empty());
        // A click removes the folder; the branch with the only copy of a commit stays.
        let (out, log) = y.remove("local", &[], late, true);
        assert!(out.unwrap().contains("branch batch/local stays"));
        assert!(
            log[0].contains("removed by you") && log[0].contains(&head),
            "{log:?}"
        );
        assert!(!w.exists() && y.has_branch("local"));
        // A click counts only for what the owner saw.
        let shown = y.tree_of("new-file", &[], late);
        let w = y.root().join("new-file");
        file(&w.join("server/later.js"), "x");
        let quiet = |_: &Path, _: u64, _: &str| {};
        let out = y.keeper(&[], late, |k| k.remove(&shown, true, &quiet));
        assert!(out.unwrap_err().text().contains("changed since you looked"));
        assert!(w.join("server/later.js").exists());
        y.intact();
    }

    #[test]
    fn protected_locked_used_and_strange_worktrees_are_never_removed() {
        let y = Yard::new("never");
        let late = 3 * DAY;
        let never = |name: &str, part: &str| {
            is(y.verdict(name, &[], late), Verdict::Never, part);
            let (out, log) = y.remove(name, &[], late, true);
            assert!(
                matches!(out, Err(Fail::Kept(_))) && log.is_empty(),
                "{name}: {out:?}"
            );
            assert!(y.root().join(name).join("CLAUDE.md").exists());
        };
        never("wShared", "every worktree shares");
        never("wGate", "full check");
        let w = y.tree("locked");
        g(y.main(), &["worktree", "lock", w.to_str().unwrap()]);
        never("locked", "Locked");
        let w = y.tree("busy");
        let program = Sleeper::within(&w.join("server"));
        never("busy", "A program or a job uses it");
        drop(program);
        let w = y.tree("strange");
        let outside = y.top.join("outside");
        file(&outside.join("precious"), "x");
        junction(&w.join("server/linked.log"), &outside);
        never("strange", "unknown kind: server\\linked.log");
        let w = y.tree("deep");
        junction(&w.join("server/x.log/node_modules"), &outside);
        never("deep", "unknown kind");
        let w = y.tree("used");
        file(&w.join("node_modules/pkg/index.js"), "x");
        junction(
            &y.tree("user").join("node_modules"),
            &w.join("node_modules"),
        );
        never("used", "uses its node_modules");
        assert!(outside.join("precious").exists());
        y.intact();
        // Outside the folder of the worktrees nothing is even listed.
        let far = y.top.join("far");
        g(
            y.main(),
            &["worktree", "add", "-q", "--detach", far.to_str().unwrap()],
        );
        let all = y.keeper(&[], late, |k| k.list().unwrap());
        assert!(all.iter().all(|t| t.name != "far" && t.name != "main"));
        // No shared install to check against: nothing at all.
        std::fs::rename(y.root().join("wShared"), y.top.join("away")).unwrap();
        let list = y.keeper(&[], late, |k| k.list());
        assert!(list.unwrap_err().contains("missing or empty"));
        assert!(Repo::read("TEAM_REPO=\"D:/x\"\n")
            .unwrap_err()
            .contains("SHARED_INSTALL"));
    }

    #[test]
    fn a_file_held_open_keeps_the_whole_worktree() {
        let y = Yard::new("open");
        let w = y.tree("w1");
        let open = std::fs::File::open(w.join("server/a.js")).unwrap();
        let (out, log) = y.remove("w1", &[], 2 * DAY, false);
        assert!(out.unwrap_err().text().contains("holds the folder") && log.is_empty());
        assert!(
            w.join("server/node_modules/typescript").exists(),
            "still linked"
        );
        assert!(g(&w, &["status", "--porcelain"]).is_empty());
        drop(open);
        assert!(y.remove("w1", &[], 2 * DAY, false).0.is_ok());
        y.intact();
    }

    /// A scanner that finds `file` as soon as it is there and holds it for `ms`.
    fn hold(file: PathBuf, ms: u64) -> std::thread::JoinHandle<bool> {
        std::thread::spawn(move || {
            let start = std::time::Instant::now();
            // Long: the removals of all tests take turns.
            while start.elapsed() < Duration::from_secs(180) {
                if let Ok(open) = std::fs::File::open(&file) {
                    std::thread::sleep(Duration::from_millis(ms));
                    drop(open);
                    return true;
                }
            }
            false
        })
    }

    #[test]
    fn git_gc_is_no_use_of_a_worktree() {
        let y = Yard::new("gc");
        let w = y.idle("w1");
        let log = y.main().join(".git/worktrees/w1/logs/HEAD");
        let now = unix(std::time::SystemTime::now());
        g(y.main(), &["reflog", "expire", "--expire=never", "--all"]);
        assert!(mtime(&log) + HOUR > now, "git wrote the log again");
        is(y.verdict("w1", &[], 0), Verdict::Goes, "for 120 hours");
        // A commit or a branch change is one.
        g(&w, &["commit", "-q", "--allow-empty", "-m", "x"]);
        assert!(y.tree_of("w1", &[], 0).newest + HOUR > now);
    }

    #[test]
    fn an_edit_after_the_owner_looked_makes_the_click_void() {
        let y = Yard::new("late");
        let w = y.tree("w1");
        file(&w.join("server/a.js"), "2\n");
        age(&w, HOUR);
        let shown = y.tree_of("w1", &[], 0);
        file(&w.join("server/a.js"), "newer work\n");
        let out = y.keeper(&[], 0, |k| k.remove(&shown, true, &|_, _, _| ()));
        assert!(out.unwrap_err().text().contains("changed since you looked"));
        let text = std::fs::read_to_string(w.join("server/a.js")).unwrap();
        assert_eq!(text, "newer work\n");
    }

    #[test]
    fn an_edit_in_the_same_second_counts_too() {
        let y = Yard::new("second");
        let w = y.tree("w1");
        let a = w.join("server/a.js");
        // Later than every folder of the worktree, so that only this file decides.
        let first = UNIX_EPOCH + Duration::from_secs(unix(SystemTime::now()) + 60);
        let write = |text: &str, ms: u64| {
            file(&a, text);
            let f = std::fs::File::options().write(true).open(&a).unwrap();
            f.set_modified(first + Duration::from_millis(ms)).unwrap();
        };
        write("2\n", 100);
        let shown = y.tree_of("w1", &[], 0);
        write("3\n", 200);
        assert_eq!(shown.newest, y.tree_of("w1", &[], 0).newest);
        let out = y.keeper(&[], 0, |k| k.remove(&shown, true, &|_, _, _| ()));
        assert!(out.unwrap_err().text().contains("changed since you looked"));
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "3\n");

        // The same between the last look and the rename.
        let shown = y.tree_of("w1", &[], 0);
        write("4\n", 300);
        let moved = y.root().join("w1.testdeck-removing");
        std::fs::rename(&w, &moved).unwrap();
        let git_dir = y.main().join(".git/worktrees/w1");
        let out = y.keeper(&[], 0, |k| k.empty_of_links(&shown, &git_dir, &moved));
        assert!(out.unwrap_err().contains("written in it at the last"));
        assert!(moved.join("server/node_modules/typescript").exists());
        y.intact();
    }

    #[test]
    fn a_scanner_that_holds_a_file_for_a_moment_does_not_stop_the_removal() {
        let y = Yard::new("scanner");
        let w = y.tree("w1");
        let held = hold(y.root().join("w1.testdeck-removing/server/a.js"), 1500);
        let (out, log) = y.remove("w1", &[], 2 * DAY, false);
        assert!(held.join().unwrap(), "the test held nothing");
        assert!(out.is_ok() && log.len() == 1 && !w.exists(), "{out:?}");
        y.intact();
    }

    #[test]
    fn a_folder_that_waits_for_its_name_stays_known_to_git() {
        let y = Yard::new("waits");
        let w = y.tree("w1");
        y.tree("w2");
        let waits = y.root().join("w1.testdeck-removing");
        std::fs::rename(&w, &waits).unwrap();
        // Held for longer than the removal of the other one takes.
        let open = std::fs::File::open(waits.join("server/a.js")).unwrap();
        let (out, _) = y.remove("w2", &[], 2 * DAY, false);
        assert!(out.unwrap().contains("another folder waits for its name"));
        drop(open);
        y.keeper(&[], 0, |k| k.auto(&|_, _, _| ())).unwrap();
        assert!(w.exists() && y.listed(&w));
        assert!(
            !y.listed(&y.root().join("w2")),
            "its name can be used again"
        );
        assert!(g(&w, &["status", "--porcelain"]).is_empty());
        y.intact();
    }

    #[test]
    fn a_job_in_a_worktree_keeps_it() {
        let y = Yard::new("job");
        let w = y.tree("w1");
        let config = crate::config::Config {
            mirror_dir: y.top.join("mirror").to_string_lossy().into_owned(),
            ..Default::default()
        };
        let s = AppState::new(config, None, crate::state::Deps::fake());
        s.set_paused(true);
        let request = serde_json::json!({
            "kind": "jest", "cwd": w.join("tests"), "command": "bash jt.sh a", "requester": "",
            "priority": 0
        });
        s.acquire(serde_json::from_value(request).unwrap());
        let keeper = Keeper {
            repo: y.repo.clone(),
            live: &|| Live::now(&s),
            merged: &|_| Ok(Vec::new()),
            now: unix(std::time::SystemTime::now()) + 2 * DAY,
        };
        let all = keeper.list().unwrap();
        let t = all.iter().find(|t| t.name == "w1").unwrap();
        is(
            (t.verdict, t.reason.clone()),
            Verdict::Never,
            "A program or a job uses it",
        );
        is(y.verdict("w1", &[], 2 * DAY), Verdict::Goes, "");
    }

    #[test]
    fn a_loss_in_the_shared_install_ends_the_run() {
        let y = Yard::new("loss");
        let (w1, w2) = (y.tree("w1"), y.tree("w2"));
        let calls = std::cell::Cell::new(0);
        // The second look is the one inside the removal: the install was counted right before it.
        let live = || {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                std::fs::remove_dir_all(y.install("tests").join("jest")).unwrap();
            }
            Live::processes()
        };
        let keeper = Keeper {
            repo: y.repo.clone(),
            live: &live,
            merged: &|_| Ok(Vec::new()),
            now: unix(std::time::SystemTime::now()) + 2 * DAY,
        };
        match keeper.auto(&|_, _, _| panic!("removed something")) {
            Err(Fail::Shared(why)) => assert!(why.contains("jest"), "{why}"),
            other => panic!("{other:?}"),
        }
        assert!(w1.join("server/a.js").exists() && w2.join("server/a.js").exists());
    }

    #[test]
    fn a_failed_step_puts_the_worktree_back() {
        let y = Yard::new("back");
        let w = y.tree("w1");
        file(&w.join(".claude/reports/r.md"), "x");
        // The place for the copy is a file: the report cannot be saved.
        file(&y.main().join(".claude/reports"), "in the way");
        let (out, log) = y.remove("w1", &[], 2 * DAY, false);
        assert!(out.unwrap_err().text().contains("cannot be copied") && log.is_empty());
        assert!(
            w.join("server/node_modules/typescript").exists(),
            "still linked"
        );
        assert!(y.listed(&w) && y.has_branch("w1"));
        // Git knows it under its own name, also after a clean up of its list.
        g(y.main(), &["worktree", "prune"]);
        assert!(g(&w, &["status", "--porcelain"]).is_empty() && y.listed(&w));
        y.intact();
    }

    #[test]
    fn a_crash_is_finished_or_undone_at_the_next_run() {
        let y = Yard::new("crash");
        let w = y.tree("w1");
        std::fs::rename(&w, y.root().join("w1.testdeck-removing")).unwrap();
        file(&y.root().join("w2.testdeck-removed/server/a.js"), "x");
        // Not in the state in which that name is given: left alone.
        junction(
            &y.root().join("w3.testdeck-removed/node_modules"),
            &y.install("tests"),
        );
        let log = RefCell::new(Vec::new());
        let note = |p: &Path, _: u64, why: &str| {
            log.borrow_mut().push(format!("{} {why}", p.display()));
        };
        assert!(y.keeper(&[], 0, |k| k.auto(&note)).unwrap().is_empty());
        assert!(w.join("server/a.js").exists());
        assert!(!y.root().join("w2.testdeck-removed").exists());
        assert!(y
            .root()
            .join("w3.testdeck-removed/node_modules/jest")
            .exists());
        assert_eq!(log.borrow().len(), 1);
        y.intact();
    }

    #[test]
    fn a_merge_by_git_alone_is_nothing_new_and_one_solved_by_hand_is() {
        let y = Yard::new("merges");
        let clean = y.tree("clean");
        y.commit(&clean, "b.js");
        let solved = y.tree("solved");
        file(&solved.join("server/a.js"), "solved\n");
        g(&solved, &["commit", "-qam", "solved"]);
        g(&solved, &["push", "-q", "origin", "HEAD"]);
        y.merge(&clean);
        y.merge(&solved);
        // Staging moves on; both branches take it in again.
        file(&y.main().join("server/a.js"), "staging\n");
        g(y.main(), &["commit", "-qam", "staging"]);
        g(y.main(), &["push", "-q", "origin", "staging"]);
        for w in [&clean, &solved] {
            g(
                w,
                &["merge", "-q", "--no-ff", "-m", "sync", "origin/staging"],
            );
        }
        file(&solved.join("server/a.js"), "by hand\n");
        g(&solved, &["commit", "-q", "-a", "--amend", "-m", "sync"]);
        is(
            y.verdict("clean", &[], 2 * DAY),
            Verdict::Goes,
            "All its commits",
        );
        is(
            y.verdict("solved", &[], 2 * DAY),
            Verdict::Stays,
            "not in origin/staging",
        );
        assert!(y.remove("clean", &[], 2 * DAY, false).0.is_ok());
        assert!(!y.has_branch("clean"));
        y.intact();
    }

    #[test]
    fn an_own_prisma_client_is_unlinked_entry_by_entry() {
        let y = Yard::new("prisma");
        let w = y.tree("w1");
        let modules = w.join("server/node_modules");
        removal::unlink(&modules).unwrap();
        for name in ["typescript", "jest"] {
            junction(&modules.join(name), &y.install("server").join(name));
        }
        junction(
            &modules.join("@prisma/engines"),
            &y.install("server").join("@prisma"),
        );
        file(&modules.join("@prisma/client/index.js"), "own");
        is(
            y.verdict("w1", &[], 2 * DAY),
            Verdict::Never,
            "unknown kind",
        );
        file(&modules.join(OWN_CLIENT), "shared=x");
        is(y.verdict("w1", &[], 2 * DAY), Verdict::Goes, "");
        assert!(y.remove("w1", &[], 2 * DAY, false).0.is_ok());
        assert!(!w.exists());
        y.intact();
    }

    #[test]
    fn the_setup_file_names_the_folders() {
        let text = "TEAM_REPO=\"D:/Work/app\"\nTEAM_GH_REPO=\"o/app\"\nTEAM_SHARED_INSTALL_WORKTREE=\"wS\"\n\
                    TEAM_WORKTREES_DIR=\"$TEAM_REPO/trees\"\n";
        let r = Repo::read(text).unwrap();
        assert_eq!(r.main, Path::new(r"D:\Work\app"));
        assert_eq!(r.root, Path::new(r"D:\Work\app\trees"));
        assert_eq!(
            (&*r.shared, &*r.base, &*r.github),
            ("wS", "staging", "o/app")
        );
        let text = text.replace("TEAM_WORKTREES_DIR", "#");
        assert!(Repo::read(&text)
            .unwrap()
            .root
            .ends_with(r"app\.claude\worktrees"));
    }
}
