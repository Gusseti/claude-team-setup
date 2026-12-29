//! Leftovers in the temp folder that are not test folders of a living checkout: jest caches whose worktree is gone, old
//! file maps of jest, and the browser profiles that screenshot scripts make on every run. And `auto_remove`, which takes
//! these and the finished worktrees every 30 minutes when the owner has switched it on.
use crate::folders::{busy_now, cache_names, checkout, from_msys, jt_cache, Busy, JobPath};
use crate::removal::{self, is_link, survey, unix, Live, REMOVED};
use crate::state::AppState;
use crate::worktrees::{self, Fail};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const HOUR: u64 = 3600;
/// How deep below a session's scratchpad a browser profile is looked for.
const DEEP: usize = 3;

#[derive(Clone, Debug)]
pub struct Leftover {
    pub path: PathBuf,
    pub size: u64,
    pub why: &'static str,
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

/// What may go, by name and age. `known` holds the cache names of every checkout that still exists; without it no cache
/// is an orphan. Whether something uses it is asked right before the removal.
pub fn find(temp: &Path, known: Option<&HashSet<String>>, now: u64) -> Vec<Leftover> {
    let mut out = Vec::new();
    let mut add = |path: PathBuf, hours: u64, why: &'static str| {
        // What cannot be read to the end is in use or not ours.
        let Ok(s) = survey(&path) else { return };
        if now.saturating_sub(s.newest()) >= hours * HOUR {
            let size = s.size;
            out.push(Leftover { path, size, why });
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
        }
    }
    for e in std::fs::read_dir(temp.join("jest"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let file = e.metadata().is_ok_and(|m| m.is_file() && !is_link(&m));
        if file && e.file_name().to_string_lossy().starts_with("haste-map-") {
            add(e.path(), 6, "file map of jest, not written for 6 hours");
        }
    }
    let mut pads: Vec<(PathBuf, usize)> = dirs(&temp.join("claude"))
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

/// The leftovers of this PC. Without a list of worktrees the caches are left out.
pub fn list(s: &AppState, temp: &Path, jobs: &[JobPath]) -> Vec<Leftover> {
    let known = known(s, jobs);
    if let Err(e) = &known {
        eprintln!("testdeck: no list of worktrees, so their test caches stay: {e}");
    }
    let now = unix(SystemTime::now());
    find(temp, known.as_ref().ok(), now)
}

/// A job may use this cache, or a program names the file or folder.
pub fn in_use(l: &Leftover, busy: &Busy) -> bool {
    let n = name(&l.path);
    let cache = jt_cache(&n) && (busy.cache_names.contains(&n) || busy.no_checkout);
    let map = n.starts_with("haste-map-") && busy.jest_any;
    cache || map || busy.live.uses(&l.path)
}

/// Removes what nothing uses, each after a fresh look. Returns how many and their bytes.
pub fn clean(s: &AppState, todo: &[Leftover]) -> (usize, u64) {
    let (mut count, mut bytes) = (0, 0);
    let mut look = removal::Look::default();
    for l in todo {
        if in_use(l, &busy_now(s, look.programs())) {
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
        let found = find(&temp, Some(&known), now);
        let mut paths: Vec<_> = found.iter().map(|l| l.path.clone()).collect();
        let mut want = goes.to_vec();
        paths.sort();
        want.sort();
        assert_eq!(paths, want);
        let blind = find(&temp, None, now);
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
