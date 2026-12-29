//! The projects of this PC: the one the machine's team-setup.env names (`TEAM_REPO`) and every other checkout a job ran in
//! that has its own `.claude/team-setup.env`. There is no list to keep: the jobs name their folders.
use crate::lanes::{setup_value, windows_path};
use crate::state::AppState;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

/// A project's own settings, below its main checkout.
pub const FILE: &str = ".claude/team-setup.env";
/// How far back the job history is read for projects.
pub const REMEMBERED_SECS: f64 = 14.0 * 24.0 * 3600.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Project {
    /// The main checkout.
    pub root: PathBuf,
    /// Its folder's name, as its jobs are labelled.
    pub name: String,
    /// "owner/name" on GitHub; empty when it is not said.
    pub github: String,
    /// The one the machine's team-setup.env names.
    pub machine: bool,
}

impl Project {
    fn new(root: PathBuf, github: String, machine: bool) -> Self {
        let name = root.file_name().unwrap_or_default();
        let name = name.to_string_lossy().into_owned();
        Self {
            root,
            name,
            github,
            machine,
        }
    }

    /// The text of the project's own settings file; empty without one.
    pub fn settings(&self) -> String {
        std::fs::read_to_string(self.root.join(FILE)).unwrap_or_default()
    }
}

#[derive(Clone, Debug, Default)]
pub struct Projects {
    /// By the key of the root.
    found: BTreeMap<String, Project>,
    /// The key of the project of every job folder that lies in one.
    of_cwd: HashMap<String, String>,
    /// The job folders in a second checkout of a project: read again, as the first one may have been moved away.
    second: HashSet<String>,
    /// The roots a project was moved away from, and its repository: one moved back may lack its settings file.
    former: HashMap<String, String>,
    /// The key of the temp folder: a checkout in there is a throwaway, not a project of its own.
    temp: Option<String>,
}

/// The checkout a job folder lies in, as read from the disk. Read it outside the app's lock: a drive that does not
/// answer must not hold the queue.
pub struct Found {
    root: PathBuf,
    /// The text of its settings file, when it has one.
    settings: Option<String>,
    /// The key of the project of this repository whose checkout is no longer there.
    gone: Option<String>,
    /// Without a settings file: the repository its `origin` names.
    origin: Option<String>,
}

/// One folder, however it is written: `/d/a`, `D:\a\` and `d:/a` are the same.
fn key(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    text.trim_end_matches('\\').to_lowercase()
}

/// A path as `Path` wants it, from any of the ways a script writes it.
fn folder(text: &str) -> PathBuf {
    let path = windows_path(text).to_string_lossy().replace('/', "\\");
    PathBuf::from(path.trim_end_matches('\\'))
}

/// The main checkout `from` lies in. A linked worktree names it in its `.git` file; a removed worktree is found through
/// the folders above it.
fn main_checkout(from: &Path) -> Option<PathBuf> {
    let dot = from
        .ancestors()
        .map(|a| a.join(".git"))
        .find(|g| g.symlink_metadata().is_ok())?;
    let below = dot.parent()?;
    if dot.is_dir() {
        return Some(below.to_path_buf());
    }
    // "gitdir: <main>/.git/worktrees/<name>"
    let text = std::fs::read_to_string(&dot).ok()?;
    let git = folder(text.trim().strip_prefix("gitdir:")?.trim());
    let git = plain(&below.join(git));
    // A submodule in a subfolder has its git folder deeper: "<main>/.git/modules/<a>/<b>".
    let common = git
        .ancestors()
        .skip(1)
        .find(|a| a.file_name().is_some_and(|n| n == ".git"))?;
    common.parent().map(Path::to_path_buf)
}

/// `path` without its `..` and `.`: a submodule and a relative worktree name their git folder with them.
fn plain(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            _ => out.push(part),
        }
    }
    out
}

/// "owner/name" of the GitHub repository that `origin` of the checkout at `root` names, when it says one.
fn origin(root: &Path) -> Option<String> {
    let config = std::fs::read_to_string(root.join(".git/config")).ok()?;
    let url = config
        .lines()
        .map(str::trim)
        .skip_while(|l| *l != "[remote \"origin\"]")
        .skip(1)
        .take_while(|l| !l.starts_with('['))
        .find_map(|l| l.strip_prefix("url")?.trim_start().strip_prefix('='))?;
    let (_, path) = url.split_once("github.com")?;
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.rsplit(['/', ':']);
    let (name, owner) = (parts.next()?, parts.next()?);
    Some(format!("{owner}/{name}"))
}

/// Whether `origin` names a repository, and not `github`.
fn another(origin: Option<&str>, github: &str) -> bool {
    origin.is_some_and(|o| !o.eq_ignore_ascii_case(github))
}

/// The checkout `cwd` lies in, if any.
fn find(cwd: &str) -> Option<Found> {
    let from = folder(cwd);
    if !from.is_absolute() {
        return None;
    }
    let root = main_checkout(&from)?;
    let file = root.join(FILE);
    let settings = file
        .is_file()
        .then(|| std::fs::read_to_string(file).unwrap_or_default());
    let origin = settings.is_none().then(|| origin(&root)).flatten();
    Some(Found {
        root,
        settings,
        gone: None,
        origin,
    })
}

impl Projects {
    /// The machine's project, from the text of its team-setup.env. Without `TEAM_REPO` there is none.
    pub fn machine(&mut self, text: &str) {
        self.found.retain(|_, p| !p.machine);
        let Some(root) = setup_value(text, "TEAM_REPO").filter(|v| !v.is_empty()) else {
            return;
        };
        let root = folder(&root);
        // The project's own name of it wins, as the scripts read it.
        let own = std::fs::read_to_string(root.join(FILE)).unwrap_or_default();
        let github = setup_value(&own, "TEAM_GH_REPO")
            .or_else(|| setup_value(text, "TEAM_GH_REPO"))
            .unwrap_or_default();
        let k = key(&root);
        // Another checkout of its repository that was seen before is this project.
        if !github.is_empty() {
            self.found
                .retain(|_, p| !p.github.eq_ignore_ascii_case(&github));
        }
        self.found.insert(k, Project::new(root, github, true));
        self.of_cwd.retain(|_, k| self.found.contains_key(k));
    }

    /// Where throwaway checkouts are made.
    pub fn ignore(&mut self, temp: &Path) {
        // Its long name, as the jobs' folders are written.
        let long = std::fs::canonicalize(temp).unwrap_or_else(|_| temp.to_path_buf());
        let long = long.to_string_lossy();
        let long = long.strip_prefix(r"\\?\").unwrap_or(&long);
        self.temp = Some(key(Path::new(long)));
    }

    /// Whether `see` has nothing to learn from this folder.
    pub fn knows(&self, cwd: &str) -> bool {
        self.of_cwd.contains_key(cwd) && !self.second.contains(cwd)
    }

    /// A job ran or runs in `cwd`.
    pub fn see(&mut self, cwd: &str) {
        if self.knows(cwd) {
            return;
        }
        if let Some(found) = self.find(cwd) {
            self.store(cwd, found);
        }
    }

    /// What the disk says about `cwd`. Like `find`, to be read outside the app's lock.
    pub fn find(&self, cwd: &str) -> Option<Found> {
        let mut found = find(cwd)?;
        // A folder the project had before is read as its own, also without the settings file.
        if found.settings.is_none() {
            let before = self.former.get(&key(&found.root));
            found.settings = before
                .filter(|g| !another(found.origin.as_deref(), g))
                .filter(|g| {
                    self.by_github(g)
                        .is_some_and(|p| !p.root.join(".git").exists())
                })
                .map(|g| format!("TEAM_GH_REPO={g}\n"));
        }
        let text = found.settings.as_deref().unwrap_or_default();
        let github = setup_value(text, "TEAM_GH_REPO").unwrap_or_default();
        found.gone = self
            .by_github(&github)
            .filter(|p| !p.machine && key(&p.root) != key(&found.root))
            // Not the settings file: a branch without it is still checked out there.
            .filter(|p| !p.root.join(".git").exists())
            .map(|p| key(&p.root));
        Some(found)
    }

    /// What `find` read for `cwd`.
    pub fn store(&mut self, cwd: &str, found: Found) {
        let Found {
            root,
            settings,
            gone,
            origin,
        } = found;
        let mut k = key(&root);
        // A checkout that was moved, or cloned anew, takes over from the one that is gone.
        if let Some(old) = gone.filter(|_| !self.temporary(&k)) {
            // The insert below adds the new one, as `by_github` does not find the old one any more.
            if let Some(moved) = self.found.remove(&old) {
                self.former.insert(old.clone(), moved.github);
                for (at, of) in self.of_cwd.iter_mut().filter(|(_, of)| **of == old) {
                    of.clone_from(&k);
                    // Read again from now on: the checkout may be moved back.
                    self.second.insert(at.clone());
                }
            }
        }
        self.second.remove(cwd);
        if !self.found.contains_key(&k) {
            let Some(text) = settings else {
                // A folder that has a project is read again; another repository in it is not that project.
                let other =
                    |p: &Project| !p.github.is_empty() && another(origin.as_deref(), &p.github);
                if self.of(cwd).is_some_and(other) {
                    self.of_cwd.remove(cwd);
                } else if self.of_cwd.contains_key(cwd) {
                    self.second.insert(cwd.to_string());
                }
                return;
            };
            let github = setup_value(&text, "TEAM_GH_REPO").unwrap_or_default();
            // A second checkout of a known repository is that project.
            if let Some(known) = self.by_github(&github) {
                k = key(&known.root);
                self.second.insert(cwd.to_string());
            } else if self.temporary(&k) {
                return;
            } else {
                self.found
                    .insert(k.clone(), Project::new(root, github, false));
            }
        }
        self.of_cwd.insert(cwd.to_string(), k);
    }

    fn temporary(&self, key: &str) -> bool {
        let below = |t: &String| key.strip_prefix(t.as_str());
        let below = self.temp.as_ref().and_then(below);
        below.is_some_and(|rest| rest.starts_with('\\'))
    }

    /// Whether finished worktrees of the project at `main` go by themselves when that is on: the machine's only.
    pub fn by_itself(&self, main: &Path) -> bool {
        self.at(main).is_none_or(|p| p.machine)
    }

    /// The machine's first, then the others by their path.
    pub fn list(&self) -> Vec<Project> {
        let mut all: Vec<Project> = self.found.values().cloned().collect();
        all.sort_by_key(|p| !p.machine);
        all
    }

    /// The project of a job's folder.
    pub fn of(&self, cwd: &str) -> Option<&Project> {
        self.found.get(self.of_cwd.get(cwd)?)
    }

    /// The project of a main checkout.
    pub fn at(&self, root: &Path) -> Option<&Project> {
        self.found.get(&key(root))
    }

    pub fn by_github(&self, repo: &str) -> Option<&Project> {
        let same = |p: &&Project| !repo.is_empty() && p.github.eq_ignore_ascii_case(repo);
        self.found.values().find(same)
    }

    /// With one project nothing has to say which.
    pub fn several(&self) -> bool {
        self.found.len() > 1
    }

    /// `who` with the project's name in front of it, when there is more than one project.
    pub fn named(&self, project: Option<&Project>, who: &str) -> String {
        match project {
            Some(p) if self.several() && p.name.eq_ignore_ascii_case(who) => p.name.clone(),
            Some(p) if self.several() && who.is_empty() => p.name.clone(),
            Some(p) if self.several() => format!("{} · {who}", p.name),
            _ => who.to_string(),
        }
    }

    /// `named` of a job's folder and the name of its worktree.
    pub fn label(&self, cwd: &str, who: &str) -> String {
        self.named(self.of(cwd), who)
    }
}

/// The projects, with the machine's read anew: its team-setup.env may have changed.
pub fn current(s: &AppState) -> Arc<Projects> {
    let file = s.lanes.config_file();
    let text = file.and_then(|f| std::fs::read_to_string(f).ok());
    let mut c = s.lock();
    // A file that cannot be read this time keeps what was read before.
    if let Some(text) = text {
        Arc::make_mut(&mut c.projects).machine(&text);
    }
    c.projects.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::removal::tests::{file, scratch};

    /// A main checkout with a `.git` folder, and a linked worktree of it outside it.
    fn checkout(at: &Path, settings: Option<&str>) -> (PathBuf, PathBuf) {
        let main = at.join("main");
        std::fs::create_dir_all(main.join(".git/worktrees/w1")).unwrap();
        if let Some(text) = settings {
            file(&main.join(FILE), text);
        }
        let tree = at.join("w1");
        let gitdir = main.join(".git/worktrees/w1");
        let gitdir = gitdir.to_string_lossy().replace('\\', "/");
        file(&tree.join(".git"), &format!("gitdir: {gitdir}\n"));
        (main, tree)
    }

    fn text(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn a_throwaway_checkout_is_no_project_of_its_own() {
        let (dir, _scratch) = scratch("projects-clones");
        let repo = Some("TEAM_GH_REPO=o/one\n");
        let (one, _) = checkout(&dir.join("z"), repo);
        let (clone, _) = checkout(&dir.join("a"), repo);
        let (temp, _) = checkout(&dir.join("temp/t"), Some("TEAM_GH_REPO=o/other\n"));
        let mut p = Projects::default();
        p.ignore(&dir.join("temp"));
        // Seen before the machine's settings were read: it is taken back.
        p.see(&text(&clone));
        p.machine(&format!(
            "TEAM_REPO=\"{}\"\n",
            text(&one).replace('\\', "/")
        ));
        assert!(!p.several());
        p.see(&text(&clone));
        p.see(&text(&temp));
        assert!(!p.several(), "one project, as before");
        assert_eq!(
            p.of(&text(&clone)).map(|p| p.root.clone()),
            Some(one.clone())
        );
        assert_eq!(p.by_github("o/one").map(|p| p.root.clone()), Some(one));
        assert!(p.of(&text(&temp)).is_none());
    }

    #[test]
    fn a_relative_gitdir_names_the_same_checkout() {
        let (dir, _scratch) = scratch("projects-relative");
        let (main, _) = checkout(&dir, Some(""));
        let sub = main.join("vendor/sub");
        file(&sub.join(".git"), "gitdir: ../../.git/modules/sub\n");
        let of = |p: &Path| find(&text(p)).map(|f| key(&f.root));
        assert_eq!(of(&sub), Some(key(&main)), "its superproject's");
        let tree = main.join(".claude/worktrees/w2");
        file(&tree.join(".git"), "gitdir: ../../../.git/worktrees/w2\n");
        assert_eq!(of(&tree), Some(key(&main)));
        // A submodule in a subfolder keeps its git folder below a folder of the same name, and may have worktrees.
        let deep = main.join("vendor/deep/sub");
        file(
            &deep.join(".git"),
            "gitdir: ../../../.git/modules/vendor/deep/sub\n",
        );
        assert_eq!(of(&deep), Some(key(&main)));
        let its = dir.join("its-tree");
        let gitdir = main.join(".git/modules/vendor/deep/sub/worktrees/t");
        file(
            &its.join(".git"),
            &format!("gitdir: {}\n", text(&gitdir).replace('\\', "/")),
        );
        assert_eq!(of(&its), Some(key(&main)));
    }

    #[test]
    fn a_moved_or_newly_cloned_second_project_is_followed_to_its_new_folder() {
        let (dir, _scratch) = scratch("projects-moved");
        let repo = Some("TEAM_GH_REPO=o/two\n");
        let (one, _) = checkout(&dir.join("one"), None);
        let (old, _) = checkout(&dir.join("old"), repo);
        let mut p = Projects::default();
        p.ignore(&dir.join("temp"));
        p.machine(&format!(
            "TEAM_REPO=\"{}\"\n",
            text(&one).replace('\\', "/")
        ));
        p.see(&text(&old));
        // Cloned anew while the old one still stands: the one seen first stays the project, also on a branch without
        // its settings file.
        let (new, _) = checkout(&dir.join("new"), repo);
        std::fs::remove_file(old.join(FILE)).unwrap();
        p.see(&text(&new));
        assert_eq!(
            p.by_github("o/two").map(|p| p.root.clone()),
            Some(old.clone())
        );
        std::fs::remove_dir_all(dir.join("old")).unwrap();
        // A throwaway checkout does not take over.
        let (temp, _) = checkout(&dir.join("temp/t"), repo);
        p.see(&text(&temp));
        assert_eq!(p.by_github("o/two").map(|p| p.root.clone()), Some(old));
        p.see(&text(&new));
        let two = p.by_github("o/two").map(|p| p.root.clone());
        assert_eq!(two, Some(new.clone()));
        assert_eq!(p.of(&text(&new)).map(|p| p.root.clone()), Some(new.clone()));
        assert_eq!(p.list().len(), 2, "the old folder is gone from the list");
        // Moved while Slipway runs, to a folder no job ran in yet.
        std::fs::rename(dir.join("new"), dir.join("moved")).unwrap();
        let moved = dir.join("moved/main");
        p.see(&text(&moved));
        assert_eq!(p.by_github("o/two").map(|p| p.root.clone()), Some(moved));
        assert_eq!(p.list().len(), 2);
        // And back to where a job ran before.
        std::fs::rename(dir.join("moved"), dir.join("new")).unwrap();
        p.see(&text(&new));
        assert_eq!(
            p.by_github("o/two").map(|p| p.root.clone()),
            Some(new.clone())
        );
        assert_eq!(p.list().len(), 2);
        // Moved and back once more, now on a branch without its settings file.
        std::fs::rename(dir.join("new"), dir.join("third")).unwrap();
        p.see(&text(&dir.join("third/main")));
        std::fs::rename(dir.join("third"), dir.join("new")).unwrap();
        std::fs::remove_file(new.join(FILE)).unwrap();
        p.see(&text(&new));
        assert_eq!(
            p.by_github("o/two").map(|p| p.root.clone()),
            Some(new.clone())
        );
        assert_eq!(p.of(&text(&new)).map(|p| p.root.clone()), Some(new.clone()));
        assert_eq!(p.list().len(), 2);
        // Another repository in a folder where a job of the project ran before: its jobs are not the project's, and it does
        // not take the project over when that one is moved again.
        let origin = |main: &Path, url: &str| {
            let config = format!("[core]\n\tbare = false\n[remote \"origin\"]\n\turl = {url}\n");
            file(&main.join(".git/config"), &config);
        };
        let at = |p: &Projects| p.by_github("o/two").map(|p| p.root.clone());
        let (other, _) = checkout(&dir.join("old"), None);
        origin(&other, "github.com:o/other.git");
        p.see(&text(&other));
        assert!(p.of(&text(&other)).is_none());
        std::fs::rename(dir.join("new"), dir.join("archive")).unwrap();
        let archive = dir.join("archive/main");
        let sub = other.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        p.see(&text(&sub));
        assert!(p.of(&text(&sub)).is_none());
        file(&archive.join(FILE), "TEAM_GH_REPO=o/two\n");
        p.see(&text(&archive));
        assert_eq!(at(&p), Some(archive));
        // The project cloned again into a former folder, on a branch without its settings file: its jobs stay its own,
        // and it is followed there once the folder that is known is gone.
        let (again, _) = checkout(&dir.join("third"), None);
        origin(&again, "https://github.com/O/Two.git");
        // As the job that ran here before wrote its folder.
        let cwd = text(&dir.join("third/main"));
        p.see(&cwd);
        assert!(p.of(&cwd).is_some());
        std::fs::remove_dir_all(dir.join("archive")).unwrap();
        p.see(&cwd);
        assert_eq!(at(&p), Some(again));
        assert_eq!(p.list().len(), 2);
    }

    #[test]
    fn a_project_is_a_checkout_with_its_own_settings_file_or_the_machines() {
        let (dir, _scratch) = scratch("projects");
        let (one, one_tree) = checkout(&dir.join("one"), None);
        let (two, two_tree) = checkout(&dir.join("two"), Some("TEAM_GH_REPO=\"o/two\"\n"));
        let (_, plain) = checkout(&dir.join("plain"), None);
        let mut p = Projects::default();
        p.machine(&format!(
            "TEAM_REPO=\"{}\"\n",
            text(&one).replace('\\', "/")
        ));
        let in_one = text(&one_tree);
        // A worktree that is gone is found through the folders above it.
        let in_two = text(&two.join(".claude/worktrees/gone/sub"));
        for cwd in [&in_one, &text(&plain), &"".to_string(), &"rel".to_string()] {
            p.see(cwd);
        }
        assert!(!p.several());
        assert_eq!(p.label(&in_one, "w1"), "w1", "one project: as before");
        p.see(&in_two);
        p.see(&text(&two_tree));
        assert!(p.several());
        assert_eq!(p.label(&in_one, "w1"), "main · w1");
        assert_eq!(p.of(&text(&two_tree)).map(|p| p.root.clone()), Some(two));
        assert_eq!(p.by_github("O/Two").map(|p| p.machine), Some(false));
        assert!(
            p.of(&text(&plain)).is_none(),
            "no settings file, no project"
        );
        assert_eq!(p.label(&text(&plain), "w1"), "w1");
        assert_eq!(
            p.list().iter().map(|p| p.machine).collect::<Vec<_>>(),
            [true, false]
        );
    }
}
