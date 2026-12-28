//! The projects of this PC: the one the machine's team-setup.env names (`TEAM_REPO`) and every other checkout a job ran in
//! that has its own `.claude/team-setup.env`. There is no list to keep: the jobs name their folders.
use crate::lanes::{setup_value, windows_path};
use crate::state::AppState;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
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
    let git = below.join(git);
    let common = git.parent()?.parent()?;
    if common.file_name()? != ".git" {
        return None;
    }
    common.parent().map(Path::to_path_buf)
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
        self.found
            .insert(key(&root), Project::new(root, github, true));
    }

    /// Whether `see` has nothing to learn from this folder.
    pub fn knows(&self, cwd: &str) -> bool {
        self.of_cwd.contains_key(cwd)
    }

    /// A job ran or runs in `cwd`.
    pub fn see(&mut self, cwd: &str) {
        if self.knows(cwd) {
            return;
        }
        let from = folder(cwd);
        if !from.is_absolute() {
            return;
        }
        let Some(root) = main_checkout(&from) else {
            return;
        };
        let k = key(&root);
        if !self.found.contains_key(&k) {
            let file = root.join(FILE);
            if !file.is_file() {
                return;
            }
            let text = std::fs::read_to_string(file).unwrap_or_default();
            let github = setup_value(&text, "TEAM_GH_REPO").unwrap_or_default();
            self.found
                .insert(k.clone(), Project::new(root, github, false));
        }
        self.of_cwd.insert(cwd.to_string(), k);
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
