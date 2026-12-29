//! "Worktrees" on Cleanup: every git worktree with its size and why it goes or stays (`clean.rs`). The
//! automatic removal takes the finished ones; one that holds work goes only with the button here, which asks once more.
use super::disk::{ago, fmt_bytes};
use super::theme::{self, Button, Look};
use crate::clean::{self, FRESH};
use crate::state::Shared;
use crate::worktrees::{self, Fail, Tree, Verdict};
use std::time::SystemTime;

#[derive(Default)]
pub(crate) struct State {
    /// The worktree the second question is about, as the owner saw it.
    ask: Option<Tree>,
}

/// Removes the worktree the owner clicked, and says what happened.
fn remove(shared: &Shared, t: &Tree) -> String {
    let log = |path: &std::path::Path, size: u64, why: &str| {
        crate::removal::log(shared, path, size, why);
    };
    match worktrees::with_keeper_at(shared, &t.main, |k| k.remove(t, true, &log)) {
        Ok(Ok(said)) => said,
        Ok(Err(fail)) => {
            if let Fail::Shared(why) = &fail {
                worktrees::stop(shared, why);
            }
            format!("{} stays: {}.", t.name, fail.text())
        }
        Err(e) => format!("{} stays: {e}.", t.name),
    }
}

pub(crate) fn show(ui: &mut egui::Ui, st: &mut State, shared: &Shared, auto: bool) {
    let due = {
        let look = &shared.lock().look;
        !look.busy && look.at.is_none_or(|t| t.elapsed() >= FRESH)
    };
    if due && st.ask.is_none() {
        clean::start(shared, |_| None);
    }
    let (rows, error, busy, scanned, note, unlisted, stopped, projects) = {
        let c = shared.lock();
        let l = &c.look;
        let (rows, error, note) = (l.trees.clone(), l.error.clone(), l.note.clone());
        let stopped = c.removals.stopped.clone();
        let unlisted = l.unlisted.clone();
        let projects = c.projects.clone();
        (rows, error, l.busy, l.at, note, unlisted, stopped, projects)
    };
    super::wake_for_scan(ui, busy, scanned, FRESH);
    let mut yes = false;
    theme::group(ui, "Worktrees", "", |ui| {
        if let Some(why) = stopped {
            let color = theme::palette(ui).late;
            let name = "No worktree is removed automatically any more";
            theme::row_colored(ui, name, (&why, color), 0.0, |_, _| {});
        }
        for t in rows.iter() {
            // The automatic removal takes the machine's project only.
            let auto = auto && projects.by_itself(&t.main);
            row(ui, t, busy, auto, &mut st.ask, &mut yes);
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
        let error = error.as_deref().unwrap_or_default();
        let help = [&note, error, &unlisted, looking].join(" ");
        theme::row(ui, &found, help.trim(), 112.0, |ui, _| {
            let again = Button::new("Look again").enabled(!busy);
            if again.clicked(ui, "worktree-scan") {
                clean::start(shared, |_| None);
                ui.ctx().request_repaint();
            }
        });
    });
    if let Some(tree) = st.ask.clone().filter(|_| yes) {
        // While another look runs nothing starts, and the question stays.
        if clean::start(shared, move |s| Some(remove(s, &tree))) {
            st.ask = None;
        }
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
    yes: &mut bool,
) {
    if ask.as_ref().is_some_and(|a| a.path == t.path) {
        let mut help = format!("{}. The folder cannot be brought back.", t.reason);
        if t.verdict != Verdict::Goes && t.unmerged > 0 && t.branch.is_some() {
            help.push_str(" The branch with its commits stays.");
        }
        let name = format!("Delete {}, {}?", t.name, fmt_bytes(t.size));
        theme::row(ui, &name, &help, 160.0, |ui, _| {
            let delete = Button::new("Delete").look(Look::Red).enabled(!busy);
            if delete.clicked(ui, ("worktree-yes", &t.name)) {
                *yes = true;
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
