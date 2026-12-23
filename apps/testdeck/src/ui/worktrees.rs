//! "Worktrees" on Cleanup: every git worktree with its size and why it goes or stays (`worktrees::Keeper::list`). The
//! automatic removal takes the finished ones; one that holds work goes only with the button here, which asks once more.
use super::disk::{ago, fmt_bytes};
use super::theme::{self, Button, Look};
use crate::state::Shared;
use crate::worktrees::{self, Fail, Tree, Verdict};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

/// Git, GitHub and a walk through every worktree: not more often than this while the page is open.
const RESCAN: Duration = Duration::from_secs(600);

#[derive(Default)]
struct Inner {
    rows: Arc<Vec<Tree>>,
    /// Why there is no list.
    error: Option<String>,
    scanned: Option<Instant>,
    busy: bool,
    note: String,
}

#[derive(Default)]
pub(crate) struct State {
    inner: Arc<Mutex<Inner>>,
    /// The worktree the second question is about, as the owner saw it.
    ask: Option<Tree>,
}

impl State {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the last removal said, once no look is under way.
    #[cfg(test)]
    pub(super) fn note(&self) -> Option<String> {
        let i = self.lock();
        (!i.busy && i.scanned.is_some()).then(|| i.note.clone())
    }

    /// Removes `tree` (when given) and looks again, on a background thread; ignored while one runs.
    fn spawn(&self, shared: &Shared, tree: Option<Tree>) {
        {
            let mut i = self.lock();
            if i.busy {
                return;
            }
            i.busy = true;
        }
        let (inner, shared) = (Arc::clone(&self.inner), shared.clone());
        std::thread::spawn(move || {
            let note = tree.map(|t| {
                let log = |path: &std::path::Path, size: u64, why: &str| {
                    crate::removal::log(&shared, path, size, why);
                };
                match worktrees::with_keeper(&shared, |k| k.remove(&t, true, &log)) {
                    Ok(Ok(said)) => said,
                    Ok(Err(fail)) => {
                        if let Fail::Shared(why) = &fail {
                            worktrees::stop(&shared, why);
                        }
                        format!("{} stays: {}.", t.name, fail.text())
                    }
                    Err(e) => format!("{} stays: {e}.", t.name),
                }
            });
            let found = worktrees::with_keeper(&shared, |k| k.list()).and_then(|l| l);
            let mut i = inner.lock().unwrap_or_else(|e| e.into_inner());
            match found {
                Ok(mut rows) => {
                    // The big ones that need the owner first; those nobody may remove last.
                    let rank = |t: &Tree| (t.verdict == Verdict::Never, std::cmp::Reverse(t.size));
                    rows.sort_by_key(rank);
                    (i.rows, i.error) = (Arc::new(rows), None);
                }
                Err(e) => (i.rows, i.error) = (Arc::default(), Some(e)),
            }
            (i.scanned, i.busy) = (Some(Instant::now()), false);
            if let Some(n) = note {
                i.note = n;
            }
        });
    }
}

pub(crate) fn show(ui: &mut egui::Ui, st: &mut State, shared: &Shared, auto: bool) {
    let due = {
        let i = st.lock();
        !i.busy && i.scanned.is_none_or(|t| t.elapsed() >= RESCAN)
    };
    if due && st.ask.is_none() {
        st.spawn(shared, None);
    }
    let (rows, error, busy, scanned, note) = {
        let i = st.lock();
        let (rows, error) = (i.rows.clone(), i.error.clone());
        (rows, error, i.busy, i.scanned, i.note.clone())
    };
    super::wake_for_scan(ui, busy, scanned, RESCAN);
    let stopped = shared.lock().removals.stopped.clone();
    let mut remove = false;
    theme::group(ui, "Worktrees", "", |ui| {
        if let Some(why) = stopped {
            let color = theme::palette(ui).late;
            let name = "No worktree is removed automatically any more";
            theme::row_colored(ui, name, (&why, color), 0.0, |_, _| {});
        }
        for t in rows.iter() {
            row(ui, t, busy, auto, &mut st.ask, &mut remove);
        }
        let total: u64 = rows.iter().map(|t| t.size).sum();
        let found = match (&error, scanned) {
            (Some(_), _) => "No list".to_string(),
            (_, None) => "Looking for the first time".into(),
            _ => format!(
                "{}, {}",
                super::plural(rows.len(), "worktree"),
                fmt_bytes(total)
            ),
        };
        let looking = if busy { "Looking now." } else { "" };
        let help = [&note, error.as_deref().unwrap_or_default(), looking].join(" ");
        theme::row(ui, &found, help.trim(), 112.0, |ui, _| {
            let again = Button::new("Look again").enabled(!busy);
            if again.clicked(ui, "worktree-scan") {
                st.spawn(shared, None);
                ui.ctx().request_repaint();
            }
        });
    });
    if remove {
        let tree = st.ask.take();
        st.spawn(shared, tree);
        // A key press gives no frame of its own to see it start.
        ui.ctx().request_repaint();
    }
}

/// One worktree, or the second question about it.
fn row(
    ui: &mut egui::Ui,
    t: &Tree,
    busy: bool,
    auto: bool,
    ask: &mut Option<Tree>,
    remove: &mut bool,
) {
    if ask.as_ref().is_some_and(|a| a.path == t.path) {
        let mut help = format!("{}. The folder cannot be brought back.", t.reason);
        if t.verdict != Verdict::Goes && t.unmerged > 0 && t.branch.is_some() {
            help.push_str(" The branch with its commits stays.");
        }
        let name = format!("Delete {}, {}?", t.name, fmt_bytes(t.size));
        theme::row(ui, &name, &help, 160.0, |ui, _| {
            let yes = Button::new("Delete").look(Look::Red).enabled(!busy);
            if yes.clicked(ui, ("worktree-yes", &t.name)) {
                *remove = true;
            }
            if Button::new("Keep").clicked(ui, ("worktree-no", &t.name)) {
                *ask = None;
            }
        });
        return;
    }
    let now = crate::removal::unix(SystemTime::now());
    let goes = match (t.verdict, auto) {
        (Verdict::Goes, true) => " Goes at the next cleanup.",
        (Verdict::Goes, false) => " Finished, can go.",
        _ => "",
    };
    let used = ago(t.newest, now).to_lowercase();
    let help = format!(
        "{}, last used {used}. {}.{goes}",
        fmt_bytes(t.size),
        t.reason
    );
    if t.verdict == Verdict::Never {
        theme::row(ui, &t.name, &t.reason, 0.0, |_, _| {});
        return;
    }
    theme::row(ui, &t.name, &help, 86.0, |ui, _| {
        let button = Button::new("Remove").enabled(!busy);
        if button.clicked(ui, ("worktree-remove", &t.name)) {
            *ask = Some(t.clone());
            ui.ctx().request_repaint();
        }
    });
}
