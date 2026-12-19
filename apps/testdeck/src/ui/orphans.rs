//! "Running without a job" on Cleanup: node (jest, tsc, next) and tsc processes with no ticket and no parent. Scans run
//! off the UI thread, on demand and every 30 s while the page is open. Nothing is killed without a click.
use super::theme::{self, Button, Look};
use crate::orphans::{self as finder, Orphan};
use crate::state::Shared;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const RESCAN: Duration = Duration::from_secs(30);
/// How much of a command line a row shows; the whole one shows under the pointer.
const CMD: usize = 200;

#[derive(Default)]
struct Inner {
    rows: Arc<Vec<Orphan>>,
    /// When the last scan ended, and the wall clock then (local minutes of the day).
    scanned: Option<(Instant, u32)>,
    busy: bool,
    note: String,
}

#[derive(Default)]
pub(crate) struct State {
    inner: Arc<Mutex<Inner>>,
}

impl State {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A finished scan that found `rows`, so a test draws them without reading this PC's processes.
    #[cfg(test)]
    pub(super) fn seed(&self, rows: Vec<Orphan>) {
        let mut i = self.lock();
        i.rows = Arc::new(rows);
        i.scanned = Some((Instant::now(), 15 * 60 + 41));
    }

    /// Kills `kill` (when given) and rescans, on a background thread; ignored while one runs.
    fn spawn(&self, shared: &Shared, kill: Option<Orphan>) {
        {
            let mut i = self.lock();
            if i.busy {
                return;
            }
            i.busy = true;
        }
        let (inner, shared) = (Arc::clone(&self.inner), shared.clone());
        std::thread::spawn(move || {
            let note = kill.map(|o| {
                if finder::kill(&shared, o.pid, o.start_unix) {
                    format!("Stopped process {} and what it started.", o.pid)
                } else {
                    format!(
                        "Process {} is gone or has a job again; nothing was stopped.",
                        o.pid
                    )
                }
            });
            let rows = finder::scan(&shared);
            let mut i = inner.lock().unwrap_or_else(|e| e.into_inner());
            i.rows = Arc::new(rows);
            i.scanned = Some((Instant::now(), crate::winproc::local_minutes()));
            i.busy = false;
            if let Some(n) = note {
                i.note = n;
            }
        });
    }
}

pub(crate) fn show(ui: &mut egui::Ui, st: &mut State, shared: &Shared) {
    let due = {
        let i = st.lock();
        !i.busy && i.scanned.is_none_or(|(t, _)| t.elapsed() >= RESCAN)
    };
    if due {
        st.spawn(shared, None);
    }
    let (rows, busy, scanned, note) = {
        let i = st.lock();
        (i.rows.clone(), i.busy, i.scanned, i.note.clone())
    };
    super::wake_for_scan(ui, busy, scanned.map(|s| s.0), RESCAN);
    let mut kill = None;
    theme::group(ui, "Running without a job", "found by name", |ui| {
        for o in rows.iter() {
            row(ui, o, busy, &mut kill);
        }
        let found = match (rows.len(), scanned) {
            (_, None) => "Looking for the first time".to_string(),
            (0, _) => "Nothing".into(),
            (n, _) => format!("{} found", super::plural(n, "program")),
        };
        let when = match scanned {
            _ if busy => "Looking now.".to_string(),
            Some((_, m)) => format!("Looked at {}.", super::hhmm(m)),
            None => String::new(),
        };
        let what =
            "Test programs whose job and parent are gone. Read the command before you stop one.";
        let help = format!("{note} {when} {what}");
        theme::row(ui, &found, help.trim(), 112.0, |ui, _| {
            let again = Button::new("Look again").enabled(!busy);
            if again.clicked(ui, "orphan-scan") {
                st.spawn(shared, None);
                ui.ctx().request_repaint();
            }
        });
    });
    if kill.is_some() {
        st.spawn(shared, kill);
        ui.ctx().request_repaint();
    }
}

/// One orphan; its Stop button puts it in `kill`.
fn row(ui: &mut egui::Ui, o: &Orphan, busy: bool, kill: &mut Option<Orphan>) {
    let name = format!("{}, process {}", o.name, o.pid);
    let place = match &*o.worktree {
        "" => String::new(),
        tree => format!("{tree}, "),
    };
    let age = super::clock(o.age_secs as f64);
    let mut cmd: String = o.cmd.chars().take(CMD).collect();
    if cmd.len() < o.cmd.len() {
        cmd.push('\u{2026}');
    }
    let help = format!("{place}runs for {age}, {}\n{cmd}", super::size(o.ram_mb));
    theme::row(ui, &name, &help, 74.0, |ui, _| {
        let stop = Button::new("Stop").look(Look::Red).enabled(!busy);
        let stop = stop.show(ui, ("orphan-kill", o.pid));
        let tip = format!("Stops it and what it started.\n{}", o.cmd);
        if stop.on_hover_text(tip).clicked() {
            *kill = Some(o.clone());
        }
    });
}
