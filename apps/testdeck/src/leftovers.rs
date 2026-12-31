//! Leftovers in the temp folder that are not test folders of a living checkout: jest caches whose worktree is gone, old
//! file maps of jest, the browser profiles that screenshot scripts make on every run, the folders of test runs, and the big
//! files of Claude sessions that have ended. And `auto_remove`, which takes these and the finished worktrees every 30
//! minutes when the owner has switched it on. A link is never entered, and only the names below are looked for.
use crate::folders::{busy_now, cache_names, checkout, from_msys, jt_cache, Busy, JobPath};
use crate::lanes::{setup_value, windows_path};
use crate::removal::{self, is_link, survey, unix, Live, REMOVED};
use crate::state::AppState;
use crate::worktrees::{self, Fail};
use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const HOUR: u64 = 3600;
/// How deep below a session's scratchpad a browser profile is looked for.
const DEEP: usize = 3;
/// The starts of the names of the folders that test runs make in the temp folder and leave there.
const RUN_FOLDERS: [&str; 2] = ["prepush-", "system-map-"];
const RUN: &str = "folder of a test run, not written for 24 hours";
/// A session that is not open has ended when neither its log nor its temp folder was written for this long.
const SESSION_HOURS: u64 = 72;
/// Of an ended session, only the files bigger than this go.
const BIG: u64 = 30 << 20;

#[derive(Clone, Debug)]
pub struct Leftover {
    pub path: PathBuf,
    pub size: u64,
    pub why: &'static str,
    /// The folder of the session it belongs to: what a program or job says about the session keeps it.
    session: Option<PathBuf>,
}

/// The name a run gives its folder: one of these starts, and after the last `-` the six signs that `mkdtemp` adds.
fn run_folder(name: &str) -> bool {
    let six = |end: &str| end.len() == 6 && end.chars().all(|c| c.is_ascii_alphanumeric());
    RUN_FOLDERS.iter().any(|p| name.starts_with(p))
        && name.rsplit_once('-').is_some_and(|(_, end)| six(end))
}

/// The folders in `dir`; a link is not one.
fn dirs(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.metadata().is_ok_and(|m| m.is_dir() && !is_link(&m)))
        .map(|e| e.path())
        .collect()
}

fn name(p: &Path) -> String {
    p.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn is_profile(dir: &Path) -> bool {
    dir.join("Local State").is_file() && dir.join("Default").is_dir()
}

/// The sessions of Claude, by id.
#[derive(Default)]
pub struct Sessions {
    /// The logs below the `projects` folders: the log itself, and the folder beside it with the logs of its subagents.
    logs: HashMap<String, (Vec<PathBuf>, Vec<PathBuf>)>,
    /// The sessions that are open: `<home>/sessions/<pid>.json` names them.
    open: HashSet<String>,
}

/// What is in `dir`; nothing when it is not there.
fn entries(dir: &Path) -> io::Result<Vec<std::fs::DirEntry>> {
    match std::fs::read_dir(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        read => read?.collect(),
    }
}

fn read_sessions(homes: &[PathBuf]) -> io::Result<Sessions> {
    let mut all = Sessions::default();
    for home in homes {
        // A listed home that is not there may be on a drive that is away, with the newer log on it.
        std::fs::metadata(home)?;
        for slug in entries(&home.join("projects"))? {
            // Also through a link: nothing is removed here.
            if !slug.path().is_dir() {
                continue;
            }
            for e in entries(&slug.path())? {
                let name = e.file_name().to_string_lossy().into_owned();
                if e.file_type()?.is_dir() {
                    all.logs.entry(name).or_default().1.push(e.path());
                } else if let Some(id) = name.strip_suffix(".jsonl") {
                    all.logs.entry(id.to_string()).or_default().0.push(e.path());
                }
            }
        }
        // Only the `.json` files: what else lies there is not ours to read.
        let listed = entries(&home.join("sessions"))?.into_iter();
        for file in listed.map(|e| e.path()) {
            if file.extension().is_some_and(|x| x == "json") {
                let said: serde_json::Value = serde_json::from_slice(&std::fs::read(&file)?)?;
                let id = said["sessionId"].as_str();
                let id = id.ok_or_else(|| io::Error::other("an open session without an id"))?;
                all.open.insert(id.to_string());
            }
        }
    }
    Ok(all)
}

/// The sessions of these homes of Claude. When a part cannot be read, none of them is known to have ended.
pub fn sessions(homes: &[PathBuf]) -> Sessions {
    read_sessions(homes).unwrap_or_else(|e| {
        eprintln!("testdeck: files of Claude sessions stay, their logs cannot be read: {e}");
        Sessions::default()
    })
}

impl Sessions {
    /// The last write of the logs of a session that is not open. None without a log, or when a part of them cannot be
    /// read.
    fn newest(&self, id: &str) -> Option<u64> {
        let (files, folders) = self.logs.get(id)?;
        if files.is_empty() || self.open.contains(id) {
            return None;
        }
        let files = files.iter().map(|f| written(f));
        let folders = folders.iter().map(|f| survey(f).ok().map(|s| s.newest()));
        let all: Option<Vec<u64>> = files.chain(folders).collect();
        all?.into_iter().max()
    }
}

fn written(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok()?.modified().ok().map(unix)
}

/// A folder that is there and is no link.
fn real(dir: &Path) -> bool {
    std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && !is_link(&m))
}

fn quiet(at: u64, now: u64) -> bool {
    now.saturating_sub(at) >= SESSION_HOURS * HOUR
}

/// A git repository, a worktree, or a bare clone.
fn repository(dir: &Path) -> bool {
    let bare =
        || dir.join("HEAD").is_file() && dir.join("objects").is_dir() && dir.join("refs").is_dir();
    dir.join(".git").symlink_metadata().is_ok() || bare()
}

/// The files over `BIG` of a session folder, but those of a repository in it, and the newest write of all of it. An
/// error when a part cannot be read, or the folder, its `scratchpad` or its `tasks` is a repository itself.
fn session_files(session: &Path) -> io::Result<(Vec<(PathBuf, u64)>, u64)> {
    let mut big = Vec::new();
    let mut newest = 0;
    let mut folders = vec![(session.to_path_buf(), false)];
    while let Some((dir, mut kept)) = folders.pop() {
        if repository(&dir) {
            let own = matches!(name(&dir).as_str(), "scratchpad" | "tasks");
            if dir == session || own && dir.parent() == Some(session) {
                return Err(io::Error::other("a git repository"));
            }
            kept = true;
        }
        newest = newest.max(unix(std::fs::symlink_metadata(&dir)?.modified()?));
        for e in std::fs::read_dir(&dir)? {
            let e = e?;
            let md = e.metadata()?;
            if is_link(&md) {
                continue;
            }
            newest = newest.max(unix(md.modified()?));
            if md.is_dir() {
                folders.push((e.path(), kept));
            } else if !kept && md.len() > BIG {
                big.push((e.path(), md.len()));
            }
        }
    }
    Ok((big, newest))
}

/// The big files of the sessions that have ended. Notes and small results stay.
fn ended_sessions(temp: &Path, known: &Sessions, now: u64, out: &mut Vec<Leftover>) {
    let claude = temp.join("claude");
    if !real(&claude) {
        return;
    }
    for session in dirs(&claude).iter().flat_map(|project| dirs(project)) {
        // Without a log nobody knows whether the session has ended.
        if !known
            .newest(&name(&session))
            .is_some_and(|at| quiet(at, now))
        {
            continue;
        }
        let Ok((files, newest)) = session_files(&session) else {
            continue;
        };
        if !quiet(newest, now) {
            continue;
        }
        for (path, size) in files {
            out.push(Leftover {
                path,
                size,
                why: "over 30 MB, of a session that ended 3 days ago",
                session: Some(session.clone()),
            });
        }
    }
}

/// Asked again right before a file of a session goes: the list takes minutes on a full disk, and a session may have been
/// taken up again since.
fn still_ended(homes: &[PathBuf], session: &Path, file: &Path) -> bool {
    let now = unix(SystemTime::now());
    let old = |at: u64| quiet(at, now);
    // No folder on the way may have become a link.
    let below = file.ancestors().skip(1);
    let mut way = below.take_while(|a| a.starts_with(session));
    let mut above = session.ancestors().skip(1).take(2);
    way.all(real)
        && above.all(real)
        && sessions(homes).newest(&name(session)).is_some_and(old)
        && written(file).is_some_and(old)
}

/// What may go, by name and age. `known` holds the cache names of every checkout that still exists; without it no cache
/// is an orphan. Whether something uses it is asked right before the removal.
pub fn find(
    temp: &Path,
    known: Option<&HashSet<String>>,
    logs: &Sessions,
    now: u64,
) -> Vec<Leftover> {
    let mut out = Vec::new();
    // A relative path would be looked for wherever the app was started.
    if !temp.is_absolute() {
        return out;
    }
    let mut add = |path: PathBuf, hours: u64, why: &'static str| {
        // What cannot be read to the end is in use or not ours.
        let Ok(s) = survey(&path) else { return };
        // A clone or a worktree in the folder of a run may hold work that is nowhere else.
        if why == RUN && !s.repos.is_empty() {
            return;
        }
        if now.saturating_sub(s.newest()) >= hours * HOUR {
            let size = s.size;
            out.push(Leftover {
                path,
                size,
                why,
                session: None,
            });
        }
    };
    let rest = "the rest of a removed folder";
    for d in dirs(temp) {
        let n = name(&d);
        if n.ends_with(REMOVED) {
            add(d, 0, rest);
        } else if jt_cache(&n) && known.is_some_and(|k| !k.contains(&n)) {
            add(d, 2, "test cache of a worktree that is gone");
        } else if is_profile(&d) {
            add(d, 24, "browser profile, not written for 24 hours");
        } else if run_folder(&n) && !repository(&d) {
            add(d, 24, RUN);
        }
    }
    let jest = temp.join("jest");
    let maps = real(&jest).then(|| std::fs::read_dir(&jest).ok()).flatten();
    for e in maps.into_iter().flatten().flatten() {
        let file = e.metadata().is_ok_and(|m| m.is_file() && !is_link(&m));
        if file && e.file_name().to_string_lossy().starts_with("haste-map-") {
            add(e.path(), 6, "file map of jest, not written for 6 hours");
        }
    }
    let claude = temp.join("claude");
    let projects = if real(&claude) {
        dirs(&claude)
    } else {
        Vec::new()
    };
    let mut pads: Vec<(PathBuf, usize)> = projects
        .iter()
        .flat_map(|project| dirs(project))
        .flat_map(|session| dirs(&session))
        .filter(|d| name(d) == "scratchpad")
        .map(|d| (d, DEEP))
        .collect();
    while let Some((dir, deep)) = pads.pop() {
        for d in dirs(&dir) {
            if name(&d).ends_with(REMOVED) {
                add(d, 0, rest);
            } else if is_profile(&d) {
                let why = "browser profile in a scratchpad, not written for 48 hours";
                add(d, 48, why);
            } else if deep > 1 {
                pads.push((d, deep - 1));
            }
        }
    }
    ended_sessions(temp, logs, now, &mut out);
    // What lies inside something else that goes, goes with it.
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out.dedup_by(|b, a| b.path.starts_with(&a.path));
    out
}

/// The cache names of every checkout that is still there: all worktrees of the repository, and where jobs ran.
fn known(s: &AppState, jobs: &[JobPath]) -> Result<HashSet<String>, String> {
    let repo = worktrees::repo(s)?;
    let mut names = HashSet::new();
    for path in repo.checkouts()? {
        names.extend(cache_names(&path));
    }
    // The other projects' too; one that is gone from the disk holds no cache.
    for p in crate::projects::current(s).list() {
        if p.machine || !p.root.join(".git").exists() {
            continue;
        }
        for path in worktrees::repo_of(s, &p)?.checkouts()? {
            names.extend(cache_names(&path));
        }
    }
    let cwds: HashSet<&str> = jobs.iter().map(|j| j.cwd.as_str()).collect();
    for top in cwds.iter().filter_map(|c| checkout(&from_msys(c))) {
        names.extend(cache_names(&top));
    }
    Ok(names)
}

/// The homes of Claude: the one the gate folder lies in, and those of the accounts in `TEAM_SECOND_HOMES`.
pub(crate) fn claude_homes(config: Option<PathBuf>) -> Vec<PathBuf> {
    let Some(file) = config else {
        return Vec::new();
    };
    let own = file.parent().and_then(Path::parent).map(Path::to_path_buf);
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    let more = setup_value(&text, "TEAM_SECOND_HOMES").unwrap_or_default();
    let homes = own.into_iter();
    homes
        .chain(more.split_whitespace().map(windows_path))
        .collect()
}

/// The leftovers of this PC. Without a list of worktrees the caches are left out.
pub fn list(s: &AppState, temp: &Path, jobs: &[JobPath]) -> Vec<Leftover> {
    let known = known(s, jobs);
    if let Err(e) = &known {
        eprintln!("testdeck: no list of worktrees, so their test caches stay: {e}");
    }
    let now = unix(SystemTime::now());
    let claude = sessions(&claude_homes(s.lanes.config_file()));
    find(temp, known.as_ref().ok(), &claude, now)
}

/// A job may use this cache, or a program names the file or folder.
pub fn in_use(l: &Leftover, busy: &Busy) -> bool {
    let n = name(&l.path);
    let cache = jt_cache(&n) && (busy.cache_names.contains(&n) || busy.no_checkout);
    let map = n.starts_with("haste-map-") && busy.jest_any;
    let session = l.session.as_ref();
    let session = session.is_some_and(|f| busy.live.uses(f) || busy.live.mentions(&name(f)));
    cache || map || session || busy.live.uses(&l.path)
}

/// Removes what nothing uses, each after a fresh look. Returns how many and their bytes.
pub fn clean(s: &AppState, todo: &[Leftover]) -> (usize, u64) {
    let (mut count, mut bytes) = (0, 0);
    let mut look = removal::Look::default();
    for l in todo {
        if in_use(l, &busy_now(s, look.programs())) {
            continue;
        }
        let homes = || claude_homes(s.lanes.config_file());
        let session = l.session.as_ref();
        if session.is_some_and(|f| !still_ended(&homes(), f, &l.path)) {
            continue;
        }
        match removal::remove(&l.path) {
            Ok(()) => {
                removal::log(s, &l.path, l.size, l.why);
                count += 1;
                bytes += l.size;
            }
            // Held by a program: the next run tries again.
            Err(e) => eprintln!("testdeck: {} stays: {e}", l.path.display()),
        }
    }
    (count, bytes)
}

/// The automatic removal of worktrees and leftovers. Does nothing while the switch is off.
pub fn auto_remove(s: &AppState, temp: &Path, jobs: &[JobPath]) {
    if !s.lock().config.auto_remove {
        return;
    }
    let (count, bytes) = (std::cell::Cell::new(0), std::cell::Cell::new(0));
    if s.lock().removals.stopped.is_none() {
        let log = |path: &Path, size: u64, why: &str| {
            count.set(count.get() + 1);
            bytes.set(bytes.get() + size);
            removal::log(s, path, size, why);
        };
        match worktrees::with_keeper(s, |k| k.auto(&log)) {
            Ok(Ok(said)) => said.iter().for_each(|t| eprintln!("testdeck: {t}")),
            Ok(Err(Fail::Shared(why))) => worktrees::stop(s, &why),
            Ok(Err(Fail::Kept(e))) | Err(e) => eprintln!("testdeck: no worktree removed: {e}"),
        }
    }
    let (n, b) = clean(s, &list(s, temp, jobs));
    let at = crate::winproc::local_minutes();
    s.lock().removals.last = Some((at, count.get() + n, bytes.get() + b));
}

/// What `list` finds and nothing uses, for a list that only shows.
pub fn free(s: &AppState, temp: &Path, jobs: &[JobPath]) -> Vec<Leftover> {
    let busy = busy_now(s, Live::processes());
    let mut all = list(s, temp, jobs);
    all.retain(|l| !in_use(l, &busy));
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::removal::tests::{age, file, junction, scratch, Sleeper};
    use crate::state::Deps;

    fn state() -> crate::state::Shared {
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("leftovers"),
            ..Default::default()
        };
        AppState::new(config, None, Deps::fake())
    }

    /// The PC whose gate folder lies in the Claude home `home`.
    struct Home(PathBuf);

    impl crate::lanes::Host for Home {
        fn gate(&self) -> Option<PathBuf> {
            Some(self.0.join("gate"))
        }
        fn probe(&self, _: u16, _: &str) -> crate::lanes::Port {
            crate::lanes::Port::Closed
        }
        fn mysqld(&self, _: u16) -> Option<crate::lanes::Mysqld> {
            None
        }
        fn start(&self, _: &Path, _: usize) -> Result<i32, String> {
            Err("no lanes".to_string())
        }
        fn stop_idle(&self) -> Result<i32, String> {
            Err("no lanes".to_string())
        }
    }

    fn state_with(home: &Path) -> crate::state::Shared {
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("leftovers-home"),
            ..Default::default()
        };
        let deps = Deps {
            lanes: std::sync::Arc::new(Home(home.to_path_buf())),
            ..Deps::fake()
        };
        AppState::new(config, None, deps)
    }

    fn profile(dir: &Path, hours: u64) -> PathBuf {
        file(&dir.join("Local State"), "{}");
        file(&dir.join("Default").join("Cookies"), "x");
        age(dir, hours * HOUR);
        dir.to_path_buf()
    }

    fn cache(temp: &Path, name: &str, hours: u64) -> PathBuf {
        let dir = temp.join(name);
        file(&dir.join("haste-map-x"), "x");
        age(&dir, hours * HOUR);
        dir
    }

    #[test]
    fn old_profiles_maps_and_orphan_caches_go_and_the_rest_stays() {
        let (t, _guard) = scratch("left");
        let outside = t.join("outside");
        let far = profile(&outside.join("far"), 100);
        let temp = t.join("temp");
        let pad = temp.join("claude").join("p").join("s").join("scratchpad");
        let live = temp.join("tree");
        let gone = "jest-cache-jt-0123456789ab";
        let known: HashSet<String> = cache_names(&live).into_iter().collect();
        let own = known.iter().next().unwrap().clone();
        let map = temp.join("jest").join("haste-map-old");
        file(&map, "x");
        age(&map, 7 * HOUR);
        let goes = [
            profile(&temp.join("shots"), 25),
            profile(&pad.join("a").join("b").join("profile"), 49),
            cache(&temp, gone, 3),
            map,
            cache(&temp, "jt-1-2.testdeck-removed", 0),
        ];
        let stays = [
            profile(&temp.join("young"), 23),
            profile(&pad.join("young"), 47),
            profile(&pad.join("a").join("b").join("c").join("too-deep"), 99),
            profile(&temp.join("claude").join("p").join("s").join("other"), 99),
            cache(&temp, &own, 99),
            cache(&temp, "jest-cache-jt-ba9876543210", 1),
            cache(&temp, "work-of-somebody", 99),
            cache(&pad, "notes", 99),
        ];
        file(&temp.join("jest").join("haste-map-new"), "x");
        junction(&temp.join("linked"), &far);
        let now = unix(SystemTime::now());
        let found = find(&temp, Some(&known), &Sessions::default(), now);
        let mut paths: Vec<_> = found.iter().map(|l| l.path.clone()).collect();
        let mut want = goes.to_vec();
        paths.sort();
        want.sort();
        assert_eq!(paths, want);
        let blind = find(&temp, None, &Sessions::default(), now);
        assert!(blind.iter().all(|l| !l.path.ends_with(gone)), "no list");

        // One is held by a program; the others go.
        let s = state();
        let program = Sleeper::within(&goes[0].join("Default"));
        assert_eq!(clean(&s, &found).0, 4);
        assert!(goes[0].join("Default").join("Cookies").exists());
        drop(program);
        assert_eq!(clean(&s, &found[..]).0, 1);
        assert!(goes.iter().all(|p| !p.exists()));
        assert!(stays.iter().all(|p| p.exists()));
        assert!(far.join("Default").join("Cookies").exists());
        assert!(temp.join("jest").join("haste-map-new").exists());
    }

    fn big(path: &Path, mb: u64) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::File::create(path)
            .unwrap()
            .set_len(mb << 20)
            .unwrap();
    }

    fn found(temp: &Path, known: &Sessions) -> Vec<PathBuf> {
        let found = find(temp, None, known, unix(SystemTime::now()));
        let mut paths: Vec<_> = found.into_iter().map(|l| l.path).collect();
        paths.sort();
        paths
    }

    #[test]
    fn a_run_folder_of_the_test_scripts_goes_after_a_day() {
        let (t, _guard) = scratch("runs");
        let temp = t.join("temp");
        let shared = t.join("shared");
        file(&shared.join("precious"), "x");
        let run = |name: &str, hours: u64| {
            let dir = temp.join(name);
            file(&dir.join("sub").join("a"), "x");
            age(&dir, hours * HOUR);
            dir
        };
        let goes = [
            run("prepush-a1B2c3", 25),
            run("system-map-findings-a1B2c3", 25),
        ];
        junction(&goes[0].join("node_modules"), &shared);
        age(&goes[0], 25 * HOUR);
        // A clone, a worktree and a mirror may hold work that is nowhere else.
        let repo = |name: &str, inside: &[&str]| {
            let dir = run(name, 99);
            inside.iter().for_each(|f| file(&dir.join(f), "x"));
            age(&dir, 99 * HOUR);
            dir
        };
        let stays = [
            run("prepush-young1", 23),
            run("prepush", 99),
            run("prepush-notes", 99),
            run("system-map-fix", 99),
            run("my-prepush-a1B2c3", 99),
            run("e2e-local-a1B2c3", 99),
            run("somebody-else", 99),
            repo("prepush-cloned", &[".git/HEAD"]),
            repo("prepush-nested", &["wt/.git"]),
            repo("system-map-mirror", &["HEAD", "objects/a", "refs/a"]),
        ];
        // A link with such a name is no run folder.
        junction(&temp.join("prepush-link01"), &shared);
        assert_eq!(found(&temp, &Sessions::default()), goes);

        let s = state();
        let now = unix(SystemTime::now());
        let all = find(&temp, None, &Sessions::default(), now);
        let program = Sleeper::within(&goes[1]);
        assert_eq!(clean(&s, &all).0, 1);
        assert!(
            goes[1].join("sub").join("a").exists(),
            "a program works in it"
        );
        drop(program);
        assert_eq!(clean(&s, &all).0, 1);
        assert!(goes.iter().all(|p| !p.exists()));
        assert!(stays.iter().all(|p| p.exists()));
        assert!(temp.join("prepush-link01").exists() && shared.join("precious").exists());
    }

    #[test]
    fn only_big_files_of_an_ended_session_go() {
        let (t, _guard) = scratch("sessions");
        let temp = t.join("temp");
        let home = t.join("home");
        let projects = home.join("projects");
        let shared = t.join("shared");
        big(&shared.join("precious"), 40);
        // A session folder and its log, each last written so many days ago.
        // A program that says a session's id keeps it, so these are ids no other program says.
        let id_of = |name: &str| format!("{name}-9f27c4e1");
        let log_of = |name: &str| projects.join("slug").join(format!("{}.jsonl", id_of(name)));
        let session = |name: &str, folder: u64, log: Option<u64>| {
            let dir = temp.join("claude").join("hash").join(id_of(name));
            big(&dir.join("scratchpad").join("big.bin"), 31);
            if let Some(days) = log {
                file(&log_of(name), "{}");
                age(&log_of(name), days * 24 * HOUR);
            }
            age(&dir, folder * 24 * HOUR);
            dir
        };
        let ended = session("ended", 4, Some(4));
        let pad = ended.join("scratchpad");
        big(&pad.join("dir").join("c"), 31);
        big(&pad.join("dir").join("half"), 16);
        file(&pad.join("dir").join("notes"), "x");
        big(&ended.join("tasks").join("big.output"), 31);
        big(&ended.join("loose.bin"), 31);
        big(&pad.join("small.bin"), 30);
        big(&pad.join("clone").join(".git").join("pack"), 31);
        big(&pad.join("clone").join("built"), 31);
        big(&pad.join("mirror").join("objects").join("pack"), 31);
        file(&pad.join("mirror").join("HEAD"), "x");
        file(&pad.join("mirror").join("refs").join("a"), "x");
        junction(&pad.join("dir").join("node_modules"), &shared);
        junction(&pad.join("linked"), &shared);
        age(&ended, 4 * 24 * HOUR);
        let young_log = session("young-log", 4, Some(2));
        let young_folder = session("young-folder", 2, Some(4));
        let no_log = session("no-log", 99, None);
        let child = session("child", 4, Some(4));
        let below = projects.join("slug").join(id_of("child"));
        file(&below.join("subagents").join("a.jsonl"), "{}");
        let repo = session("repo", 4, Some(4));
        file(&repo.join("scratchpad").join(".git").join("HEAD"), "x");
        age(&repo, 4 * 24 * HOUR);
        // Open in a terminal and left alone: only Claude's own list of them says so.
        let open = session("open", 4, Some(4));
        let listed = format!("{{\"pid\":1,\"sessionId\":\"{}\"}}", id_of("open"));
        file(&home.join("sessions").join("1.json"), &listed);
        file(&home.join("sessions").join("1.key"), "not read");

        let homes = [home.clone()];
        let known = sessions(&homes);
        let goes = [
            ended.join("loose.bin"),
            pad.join("big.bin"),
            pad.join("dir").join("c"),
            ended.join("tasks").join("big.output"),
        ];
        assert_eq!(found(&temp, &known), goes);
        // A home that is not there, or a list of open sessions that cannot be read: nothing has ended.
        let away = [home.clone(), t.join("away")];
        assert!(found(&temp, &sessions(&away)).is_empty());
        file(&home.join("sessions").join("2.json"), "{");
        assert!(found(&temp, &sessions(&homes)).is_empty());
        std::fs::remove_file(home.join("sessions").join("2.json")).unwrap();

        // A program that works in the session, or names it, keeps all of it.
        let now = unix(SystemTime::now());
        let all = find(&temp, None, &known, now);
        let mut busy = Busy::default();
        busy.live
            .add(&format!("claude --resume {}", id_of("ended")));
        assert!(all.iter().all(|l| in_use(l, &busy)), "named");
        let s = state_with(&home);
        let program = Sleeper::within(&pad.join("dir"));
        assert_eq!(clean(&s, &all).0, 0);
        drop(program);
        // Taken up again since the list was made.
        file(&log_of("ended"), "{}\n{}");
        assert_eq!(clean(&s, &all).0, 0);
        age(&log_of("ended"), 4 * 24 * HOUR);
        // A file a program holds open stays.
        let held = std::fs::File::open(&goes[1]).unwrap();
        assert_eq!(clean(&s, &all).0, 3);
        drop(held);
        assert!(goes[1].exists());
        assert_eq!(clean(&s, &all).0, 1);
        assert!(goes.iter().all(|p| !p.exists()));
        assert!(pad.join("small.bin").exists() && pad.join("dir").join("half").exists());
        assert!(pad.join("dir").join("notes").exists());
        assert!(pad.join("clone").join("built").exists());
        assert!(pad.join("mirror").join("objects").join("pack").exists());
        assert!(pad.join("linked").exists() && shared.join("precious").exists());
        for kept in [young_log, young_folder, no_log, child, repo, open] {
            assert!(
                kept.join("scratchpad").join("big.bin").exists(),
                "{}",
                kept.display()
            );
        }
    }

    #[test]
    fn a_session_folder_reached_through_a_link_is_not_looked_at() {
        let (t, _guard) = scratch("sessions-link");
        let home = t.join("home");
        let log = home
            .join("projects")
            .join("slug")
            .join("far-9f27c4e1.jsonl");
        file(&log, "{}");
        age(&log, 99 * HOUR);
        let far = t.join("far");
        let dir = far.join("hash").join("far-9f27c4e1");
        big(&dir.join("big.bin"), 31);
        age(&far, 99 * HOUR);
        let temp = t.join("temp");
        junction(&temp.join("claude"), &far);
        let known = sessions(std::slice::from_ref(&home));
        assert!(found(&temp, &known).is_empty());
        // The same session in a folder that is no link would be looked at.
        std::fs::remove_dir(temp.join("claude")).unwrap();
        std::fs::rename(&far, temp.join("claude")).unwrap();
        assert_eq!(found(&temp, &known).len(), 1);
    }

    #[test]
    fn the_accounts_listed_for_this_pc_hold_session_logs_too() {
        let (t, _guard) = scratch("homes");
        let config = t.join("own").join("gate").join("team-setup.env");
        let second = t.join("second").to_string_lossy().replace('\\', "/");
        file(&config, &format!("TEAM_SECOND_HOMES=\"{second}\"\n"));
        assert_eq!(
            claude_homes(Some(config)),
            [t.join("own"), t.join("second")]
        );
        assert!(claude_homes(None).is_empty());
    }

    #[test]
    fn a_temp_folder_nobody_named_is_not_cleaned() {
        use crate::removal::temp_folder;
        let set = |v: &str| Some(std::ffi::OsString::from(v));
        assert_eq!(temp_folder(None, None), None);
        assert_eq!(temp_folder(set(""), set("")), None);
        assert_eq!(temp_folder(set("relative"), None), None);
        assert_eq!(temp_folder(set(r"C:\"), None), None);
        assert_eq!(
            temp_folder(set(""), set(r"C:\t")),
            Some(PathBuf::from(r"C:\t"))
        );
        assert_eq!(
            temp_folder(set(r"C:\a"), set(r"C:\t")),
            Some(PathBuf::from(r"C:\a"))
        );
        // A relative one would be looked for wherever the app was started.
        let here = Path::new("target").join(format!("leftovers-{}", std::process::id()));
        profile(&here.join("shots"), 99);
        let found = find(&here, None, &Sessions::default(), unix(SystemTime::now()));
        let none = find(
            Path::new(""),
            None,
            &Sessions::default(),
            unix(SystemTime::now()),
        );
        std::fs::remove_dir_all(&here).unwrap();
        assert!(found.is_empty() && none.is_empty(), "{found:?} {none:?}");
    }

    #[test]
    fn the_switch_turns_it_off() {
        let (t, _guard) = scratch("switch");
        let old = profile(&t.join("temp").join("shots"), 99);
        let s = state();
        assert!(s.lock().config.auto_remove, "on by default");
        s.lock().config.auto_remove = false;
        auto_remove(&s, &t.join("temp"), &[]);
        assert!(old.exists() && s.lock().removals.last.is_none());
        s.lock().config_path = Some(t.join("config.toml"));
        s.lock().config.auto_remove = true;
        auto_remove(&s, &t.join("temp"), &[]);
        assert!(!old.exists());
        assert_eq!(s.lock().removals.last.map(|l| (l.1, l.2)), Some((1, 3)));
        let log = std::fs::read_to_string(t.join("removed.log")).unwrap();
        let shown = old.display().to_string();
        assert!(
            log.contains(&shown) && log.contains("browser profile"),
            "{log}"
        );
        assert_eq!(log.lines().count(), 1);
    }
}
