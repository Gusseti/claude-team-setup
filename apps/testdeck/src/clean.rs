//! `GET /clean`: what `slipway clean` prints, and the one look at the worktrees and leftovers behind it. The Cleanup page
//! shows the same look, so nothing is measured twice. This only reads and prints: the verdicts come from
//! `worktrees::Keeper::list` and `leftovers::free`, the functions the automatic removal goes by.
use crate::leftovers::{self, Leftover};
use crate::orphans::{self, Orphan};
use crate::state::{AppState, Shared};
use crate::ui::{clock, fmt_bytes, fmt_dur, shown_path, size};
use crate::worktrees::{self, Tree, Verdict};
use axum::extract::State;
use axum::http::StatusCode;
use std::cmp::Reverse;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Git, GitHub and a walk through every worktree: a look this young is good enough.
pub const FRESH: Duration = Duration::from_secs(600);
/// So long `/clean` waits for a new look before it answers with the last one. The command waits 60 seconds.
const WAIT: Duration = Duration::from_secs(45);
/// So many lines each list gets.
const SHOWN: usize = 20;

/// What the last look found.
#[derive(Clone)]
pub struct Look {
    /// The big ones that need the owner first; those nobody may remove last.
    pub trees: Arc<Vec<Tree>>,
    /// Why there is no list of worktrees.
    pub error: Option<String>,
    /// Why the worktrees of another project are not among them.
    pub unlisted: String,
    /// The biggest first.
    left: Arc<Vec<Leftover>>,
    /// When it ended; None before the first one.
    pub at: Option<Instant>,
    pub busy: bool,
    /// What the last removal on the Cleanup page said.
    pub note: String,
    /// The temp folder to look in. Tests give a scratch folder.
    pub temp: PathBuf,
}

impl Default for Look {
    fn default() -> Self {
        Self {
            trees: Arc::default(),
            error: None,
            unlisted: String::new(),
            left: Arc::default(),
            at: None,
            busy: false,
            note: String::new(),
            temp: crate::removal::own_temp_folder().unwrap_or_default(),
        }
    }
}

/// Runs `first` and looks again, on a thread of its own. False, and nothing happens, while another look runs.
pub fn start(s: &Shared, first: impl FnOnce(&Shared) -> Option<String> + Send + 'static) -> bool {
    {
        let look = &mut s.lock().look;
        if look.busy {
            return false;
        }
        look.busy = true;
    }
    let s = s.clone();
    std::thread::spawn(move || {
        let note = first(&s);
        let temp = s.lock().look.temp.clone();
        let (trees, mut left) = std::thread::scope(|t| {
            let left = t.spawn(|| leftovers::free(&s, &temp, &s.sink.job_paths()));
            let trees = trees(&s);
            (trees, left.join().unwrap_or_default())
        });
        left.sort_by_key(|l| Reverse(l.size));
        let look = &mut s.lock().look;
        match trees {
            Ok((mut rows, unlisted)) => {
                look.unlisted = unlisted;
                rows.sort_by_key(|t| (t.verdict == Verdict::Never, Reverse(t.size)));
                (look.trees, look.error) = (Arc::new(rows), None);
            }
            Err(e) => {
                (look.trees, look.error) = (Arc::default(), Some(e));
                look.unlisted.clear();
            }
        }
        look.left = Arc::new(left);
        (look.at, look.busy) = (Some(Instant::now()), false);
        if let Some(n) = note {
            look.note = n;
        }
    });
    true
}

/// The worktrees of the machine's project and of each other one, and why those of another are not among them. What
/// keeps the machine's from being listed is the error. With several projects each name has its project's in front.
fn trees(s: &Shared) -> Result<(Vec<Tree>, String), String> {
    let projects = crate::projects::current(s);
    let mut all = worktrees::with_keeper(s, |k| k.list()).and_then(|l| l)?;
    let mut unlisted = Vec::new();
    for p in projects.list().iter().filter(|p| !p.machine) {
        // Without a worktree beside its main checkout there is nothing to list, and nothing to say.
        let checkouts = worktrees::repo_of(s, p).and_then(|r| r.checkouts());
        if checkouts.as_ref().is_ok_and(|all| all.len() < 2) {
            continue;
        }
        match worktrees::with_keeper_at(s, &p.root, |k| k.list()).and_then(|l| l) {
            Ok(more) => all.extend(more),
            Err(e) => unlisted.push(format!("The worktrees of {} are not listed: {e}.", p.name)),
        }
    }
    for t in &mut all {
        t.name = projects.named(projects.at(&t.main), &t.name);
    }
    Ok((all, unlisted.join(" ")))
}

pub async fn get(State(s): State<Shared>) -> (StatusCode, String) {
    answer(s, WAIT).await
}

async fn answer(s: Shared, wait: Duration) -> (StatusCode, String) {
    let fresh = {
        let look = &s.lock().look;
        look.error.is_none() && look.at.is_some_and(|t| t.elapsed() < FRESH)
    };
    if !fresh {
        start(&s, |_| None);
        let until = Instant::now() + wait;
        while s.lock().look.busy && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    tokio::task::spawn_blocking(move || text(&s, &orphans::scan(&s)))
        .await
        .unwrap_or_else(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Slipway: {e}\n")))
}

/// The text. The status is an error when there is no list of worktrees in it.
fn text(s: &AppState, orphans: &[Orphan]) -> (StatusCode, String) {
    let (look, on, stopped) = {
        let c = s.lock();
        let stopped = c.removals.stopped.clone();
        (c.look.clone(), c.config.auto_remove, stopped)
    };
    let Some(at) = look.at else {
        let wait = "Slipway looks at the worktrees for the first time, and that goes on. Ask again in a minute.\n";
        return (StatusCode::SERVICE_UNAVAILABLE, wait.into());
    };
    // What went since the look is not told.
    let here = look.trees.iter().filter(|t| t.path.exists());
    let projects = s.lock().projects.clone();
    let (finished, mut stays): (Vec<&Tree>, Vec<&Tree>) =
        here.partition(|t| t.verdict == Verdict::Goes);
    // Another project's finished worktree waits for a click.
    let (goes, click): (Vec<&Tree>, Vec<&Tree>) = finished
        .into_iter()
        .partition(|t| projects.by_itself(&t.main));
    stays.sort_by_key(|t| !t.work);
    let tree = |t: &&Tree| {
        // The shared install and the gate are not measured.
        let size = match t.size {
            0 => String::new(),
            b => format!(", {}", fmt_bytes(b)),
        };
        (t.size, format!("{}{size}. {}", t.name, t.reason))
    };
    let goes: Vec<_> = goes.iter().map(tree).collect();
    let stays: Vec<_> = stays.iter().map(tree).collect();
    let click: Vec<_> = click.iter().map(tree).collect();
    // One line for each reason: there can be hundreds.
    let left: Vec<&Leftover> = look.left.iter().filter(|l| l.path.exists()).collect();
    let mut kinds: Vec<(&str, Vec<&Leftover>)> = Vec::new();
    for l in &left {
        match kinds.iter_mut().find(|k| k.0 == l.why) {
            Some(k) => k.1.push(l),
            None => kinds.push((l.why, vec![l])),
        }
    }
    let kinds: Vec<_> = kinds
        .iter()
        .map(|(why, all)| {
            let bytes = all.iter().map(|l| l.size).sum();
            let (n, size) = (all.len(), fmt_bytes(bytes));
            let path = shown_path(&all[0].path, &look.temp);
            (bytes, format!("{n}, {size}: {why}. The biggest is {path}"))
        })
        .collect();

    let trees_go = on && stopped.is_none();
    let verb = |on: bool| if on { "go" } else { "could go" };
    let mut out = match &look.error {
        Some(e) => format!("Slipway has no list of worktrees: {e}."),
        None => format!(
            "Worktrees that {}: {}; that stay: {}.",
            verb(trees_go),
            sum(goes.iter().map(|r| r.0)),
            sum(stays
                .iter()
                .chain(&click)
                .map(|r| r.0)
                .collect::<Vec<_>>()
                .into_iter())
        ),
    };
    out += &format!(
        " Leftovers that {}: {}. Looked {} ago{}.\n",
        verb(on),
        sum(left.iter().map(|l| l.size)),
        fmt_dur(at.elapsed().as_secs_f64()),
        if look.busy { ", a new look runs" } else { "" }
    );
    if !on {
        out += "Nothing goes by itself: \"Remove finished worktrees and leftovers\" is off in Settings.\n";
    }
    if look.temp.as_os_str().is_empty() {
        out += &format!("{}\n", crate::removal::NO_TEMP);
    }
    if let Some(why) = stopped {
        out += &format!("No worktree goes by itself until Slipway starts again: {why}.\n");
    }
    let when = |on: bool| if on { ", gone at the next cleanup" } else { "" };
    let title = format!("Finished worktrees{}", when(trees_go));
    list(&mut out, &title, &goes);
    let title = "Finished worktrees of other projects, removed only with a click";
    list(&mut out, title, &click);
    if !look.unlisted.is_empty() {
        out += &format!("{}\n", look.unlisted);
    }
    list(&mut out, &format!("Leftovers{}", when(on)), &kinds);
    list(&mut out, "Worktrees that stay", &stays);
    let orphans: Vec<_> = orphans
        .iter()
        .map(|o| {
            let place = match &*o.worktree {
                "" => String::new(),
                tree => format!(" in {tree}"),
            };
            let (age, ram) = (clock(o.age_secs as f64), size(o.ram_mb));
            let line = format!(
                "{}, process {}{place}, runs for {age}, {ram}",
                o.name, o.pid
            );
            (0, line)
        })
        .collect();
    let title = "Programs without a job, which only a click on the Cleanup page ends";
    list(&mut out, title, &orphans);
    let status = match look.error {
        Some(_) => StatusCode::SERVICE_UNAVAILABLE,
        None => StatusCode::OK,
    };
    (status, out)
}

/// "3, 1.4 GB".
fn sum(sizes: impl ExactSizeIterator<Item = u64>) -> String {
    let n = sizes.len();
    match sizes.sum() {
        0 => n.to_string(),
        bytes => format!("{n}, {}", fmt_bytes(bytes)),
    }
}

fn list(out: &mut String, title: &str, rows: &[(u64, String)]) {
    if rows.is_empty() {
        return;
    }
    *out += &format!("{title}:\n");
    for (_, line) in rows.iter().take(SHOWN) {
        *out += &format!("  {line}\n");
    }
    if rows.len() > SHOWN {
        let rest = rows[SHOWN..].iter().map(|r| r.0);
        *out += &format!("  and more: {}\n", sum(rest));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::removal::tests::{age, file, scratch};
    use crate::state::Deps;
    use crate::worktrees::tests::Yard;
    use std::path::Path;

    fn state(deps: Deps, temp: &Path) -> Shared {
        let config = crate::config::Config {
            mirror_dir: crate::mirror::scratch_dir("clean"),
            ..Default::default()
        };
        let s = AppState::new(config, None, deps);
        s.lock().look.temp = temp.to_path_buf();
        s
    }

    /// The lines below `title`.
    fn part<'a>(text: &'a str, title: &str) -> Vec<&'a str> {
        let rest = text.lines().skip_while(|l| !l.starts_with(title)).skip(1);
        rest.take_while(|l| l.starts_with("  ")).collect()
    }

    /// The app on the machine's project `mine`, with a job seen in `cwd`.
    fn with_two(mine: &Yard, cwd: &Path, temp: &Path) -> Shared {
        let deps = Deps {
            lanes: Arc::new(mine.pc()),
            ..Deps::fake()
        };
        let s = state(deps, temp);
        Arc::make_mut(&mut s.lock().projects).see(&cwd.to_string_lossy());
        s
    }

    #[tokio::test]
    async fn another_projects_finished_worktree_is_never_promised_to_go() {
        let (mine, other) = (Yard::new("clean-said"), Yard::new("clean-said-other"));
        let (finished, others) = (mine.idle("w8"), other.idle("w9"));
        file(&other.main().join(crate::projects::FILE), "");
        let (t, _guard) = scratch("clean-temp3");
        let s = with_two(&mine, &others, &t);

        let (status, said) = answer(s.clone(), Duration::from_secs(60)).await;
        assert_eq!(status, StatusCode::OK, "{said}");
        assert!(said.starts_with("Worktrees that go: 1, "), "{said}");
        let goes = part(&said, "Finished worktrees, gone at the next cleanup");
        assert!(
            goes.len() == 1 && goes[0].starts_with("  main · w8"),
            "{said}"
        );
        let click = part(&said, "Finished worktrees of other projects");
        assert!(
            click.len() == 1 && click[0].starts_with("  main · w9"),
            "{said}"
        );
        leftovers::auto_remove(&s, &t, &[]);
        assert!(!finished.exists() && others.exists(), "as it said");
    }

    #[tokio::test]
    async fn a_temp_folder_nobody_named_is_said() {
        let yard = Yard::new("clean-notemp");
        let deps = Deps {
            lanes: Arc::new(yard.pc()),
            ..Deps::fake()
        };
        let s = state(deps, Path::new(""));
        let (_, said) = answer(s, Duration::from_secs(60)).await;
        assert!(said.contains(crate::removal::NO_TEMP), "{said}");
    }

    #[test]
    fn a_project_that_cannot_be_listed_says_why() {
        let (mine, other) = (Yard::new("clean-why"), Yard::new("clean-why-other"));
        let open = other.tree("w9");
        file(&other.main().join(crate::projects::FILE), "");
        let shared = other.main().join(".claude/worktrees/wShared");
        std::fs::rename(&shared, shared.with_file_name("deps")).unwrap();
        let (t, _guard) = scratch("clean-temp4");
        let s = with_two(&mine, &open, &t);
        let (rows, unlisted) = trees(&s).unwrap();
        assert!(!rows.iter().any(|t| t.path.ends_with("w9")));
        assert!(
            unlisted.starts_with("The worktrees of main are not listed: "),
            "{unlisted}"
        );
    }

    #[test]
    fn when_the_machines_list_fails_only_that_error_shows() {
        let (mine, other) = (Yard::new("clean-old"), Yard::new("clean-old-other"));
        file(&other.main().join(crate::projects::FILE), "");
        let (t, _guard) = scratch("clean-temp5");
        let s = with_two(&mine, &other.tree("w9"), &t);
        s.lock().look.unlisted = "The worktrees of main are not listed: old.".into();
        std::fs::remove_dir_all(mine.main().join(".git")).unwrap();
        assert!(start(&s, |_| None));
        while s.lock().look.busy {
            std::thread::sleep(Duration::from_millis(20));
        }
        let look = s.lock().look.clone();
        assert!(look.error.is_some());
        assert_eq!(look.unlisted, "");
    }

    #[tokio::test]
    async fn a_second_project_is_listed_and_cleaned_in_its_own_folder() {
        let (mine, other) = (Yard::new("clean-mine"), Yard::new("clean-other"));
        let finished = other.idle("w9");
        file(&other.main().join(crate::projects::FILE), "");
        let (t, _guard) = scratch("clean-temp2");
        let deps = Deps {
            lanes: Arc::new(mine.pc()),
            ..Deps::fake()
        };
        let s = state(deps, &t);
        let seen = finished.to_string_lossy().into_owned();
        Arc::make_mut(&mut s.lock().projects).see(&seen);

        let (rows, unlisted) = trees(&s).unwrap();
        assert_eq!(unlisted, "");
        let row = rows.iter().find(|t| t.path.ends_with("w9")).unwrap();
        // Both folders are called "main".
        assert_eq!(row.name, "main · w9");
        let said =
            worktrees::with_keeper_at(&s, &row.main, |k| k.remove(row, false, &|_, _, _| {}));
        assert!(said.unwrap().is_ok());
        assert!(!finished.exists());
    }

    #[tokio::test]
    async fn the_text_is_the_look_of_the_page_and_what_it_says_goes_is_what_goes() {
        let yard = Yard::new("clean");
        let (finished, open) = (yard.idle("w8"), yard.tree("w7"));
        file(&open.join("new.js"), "x");
        let (t, _guard) = scratch("clean-temp");
        let old = t.join("shots");
        file(&old.join("Local State"), "{}");
        file(&old.join("Default").join("Cookies"), "x");
        age(&old, 25 * 3600);
        let deps = Deps {
            lanes: Arc::new(yard.pc()),
            ..Deps::fake()
        };
        let s = state(deps, &t);

        let (status, said) = answer(s.clone(), Duration::from_secs(60)).await;
        assert_eq!(status, StatusCode::OK, "{said}");
        let first = said.lines().next().unwrap();
        assert!(first.starts_with("Worktrees that go: 1, 1 KB; that stay: 3, "));
        assert!(first.contains("Leftovers that go: 1, 1 KB. Looked 0s ago."));
        // Every verdict and reason of the list the page and the automatic removal use, and no other.
        let list = worktrees::with_keeper(&s, |k| k.list()).unwrap().unwrap();
        for (title, goes) in [("Finished worktrees", true), ("Worktrees that stay", false)] {
            let lines = part(&said, title);
            let trees = list.iter().filter(|t| (t.verdict == Verdict::Goes) == goes);
            assert_eq!(lines.len(), trees.clone().count(), "{said}");
            for t in trees {
                let of = |l: &&&str| l.starts_with(&format!("  {}", t.name));
                let line = lines.iter().find(of).unwrap();
                assert!(line.ends_with(&t.reason), "{line}");
            }
        }
        let stays = part(&said, "Worktrees that stay");
        assert!(stays[0].starts_with("  w7, 1 KB. 1 file git"), "{said}");
        let left = part(&said, "Leftovers, gone at the next cleanup");
        let want =
            r"  1, 1 KB: browser profile, not written for 24 hours. The biggest is %TEMP%\shots";
        assert_eq!(left, [want]);
        assert!(finished.exists() && old.exists(), "it only shows");

        // Off, and stopped after a loss: it says so and promises nothing.
        s.lock().config.auto_remove = false;
        let off = text(&s, &[]).1;
        assert!(off.starts_with("Worktrees that could go: 1"), "{off}");
        assert!(off.contains("is off in Settings.") && !off.contains("next cleanup"));
        s.lock().config.auto_remove = true;
        s.lock().removals.stopped = Some("jest is gone".into());
        let off = text(&s, &[]).1;
        assert!(off.contains("Slipway starts again: jest is gone."), "{off}");
        assert!(!part(&off, "Finished worktrees:").is_empty(), "{off}");
        assert!(!part(&off, "Leftovers, gone at").is_empty(), "{off}");
        s.lock().removals.stopped = None;

        leftovers::auto_remove(&s, &t, &[]);
        assert!(!finished.exists() && !old.exists() && open.exists());
        let after = text(&s, &[]).1;
        assert!(after.starts_with("Worktrees that go: 0; that stay: 3, "));
        assert!(part(&after, "Finished").is_empty(), "{after}");

        // Work first, then by size; a long list is cut; programs without a job.
        let one = list.iter().find(|t| t.name == "w7").unwrap();
        let tree = |i: u64| {
            let mut t = one.clone();
            (t.name, t.size, t.work) = (format!("n{i}"), (100 - i) << 20, i == 21);
            t
        };
        s.lock().look.trees = Arc::new((0..22).map(tree).collect());
        let orphan = Orphan {
            pid: 7,
            name: "node.exe".into(),
            start_unix: 0,
            age_secs: 8045,
            cmd: "jest --token=x".into(),
            ram_mb: 420.0,
            worktree: "w7".into(),
        };
        let long = text(&s, &[orphan]).1;
        let stays = part(&long, "Worktrees that stay");
        assert!(stays[0].starts_with("  n21, ") && stays[1].starts_with("  n0, "));
        assert_eq!((stays.len(), stays[20]), (21, "  and more: 2, 161 MB"));
        let programs = part(&long, "Programs without a job");
        let want = "  node.exe, process 7 in w7, runs for 2:14:05, 420 MB";
        assert_eq!(programs, [want], "without its command line");
    }

    /// On one thread: a wait that blocks it would never see the look end.
    #[tokio::test]
    async fn one_look_runs_at_a_time_and_a_slow_one_blocks_nobody() {
        let (t, _guard) = scratch("clean-slow");
        let s = state(Deps::fake(), &t);
        let (go, held) = std::sync::mpsc::channel::<()>();
        let slow = move |_: &Shared| held.recv().err().map(|e| e.to_string());
        assert!(start(&s, slow));
        assert!(!start(&s, |_| panic!("a second look")));
        let (status, said) = answer(s.clone(), Duration::ZERO).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(said.contains("for the first time"), "{said}");

        // An old look is told with its age while the new one runs.
        s.lock().look.at = Instant::now().checked_sub(Duration::from_secs(700));
        let (status, said) = answer(s.clone(), Duration::ZERO).await;
        assert_eq!(status, StatusCode::OK);
        assert!(said.contains("Looked 11m 40s ago, a new look runs."));

        let release = async {
            assert!(s.lock().look.busy);
            go.send(()).unwrap();
        };
        let (new, ()) = tokio::join!(answer(s.clone(), Duration::from_secs(60)), release);
        assert_eq!(new.0, StatusCode::SERVICE_UNAVAILABLE);
        let why = "Slipway has no list of worktrees: no team-setup.env. Leftovers that go: 0.";
        assert!(new.1.starts_with(why), "{}", new.1);
        assert!(!s.lock().look.busy);
    }
}
