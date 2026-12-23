//! Cleanup: what tests left behind. Processes of a finished job (exact, from the job objects), processes without a job
//! (found by name), the git worktrees and the test folders. Nothing is removed without a click, except by the automatic rules the page
//! names.
use super::theme::{self, Button, Look};
use super::{disk, orphans, processes, size, worktrees, Snapshot};
use crate::history::History;
use crate::scheduler::EndReason;
use crate::state::{Leftover, Shared};
use egui::Ui;
use std::sync::Arc;

/// Draws the page. True when the owner asked for Settings.
pub(crate) fn show(
    ui: &mut Ui,
    orphan_state: &mut orphans::State,
    disk_state: &mut disk::State,
    tree_state: &mut worktrees::State,
    snap: &Snapshot,
    shared: &Shared,
    history: &Arc<History>,
) -> bool {
    let mut settings = false;
    super::page(ui, "cleanup", |ui| {
        disk::head(ui, disk_state, shared, history);
        ui.spacing_mut().item_spacing.y = 0.0;
        ui.add_space(22.0);
        disk::confirm(ui, disk_state, shared, history);
        leftovers(ui, snap, shared);
        orphans::show(ui, orphan_state, shared);
        worktrees::show(ui, tree_state, shared, snap.config.auto_remove);
        settings = disk::show(ui, disk_state, snap);
    });
    settings
}

fn leftovers(ui: &mut Ui, snap: &Snapshot, shared: &Shared) {
    theme::group(ui, "Left running after a job ended", "", |ui| {
        if snap.leftovers.is_empty() {
            let help = "What a job started is gone.";
            theme::row(ui, "Nothing", help, 0.0, |_, _| {});
        }
        for l in &snap.leftovers {
            leftover(ui, l, snap, shared);
        }
        let mut config = snap.config.clone();
        let help = "30 seconds after their job ended.";
        if theme::switch_row(
            ui,
            "Stop them automatically",
            help,
            &mut config.kill_leftovers,
        ) {
            if let Err(e) = shared.set_config(config) {
                eprintln!("testdeck: cannot save config.toml: {e:#}");
            }
        }
    });
}

fn leftover(ui: &mut Ui, l: &Leftover, snap: &Snapshot, shared: &Shared) {
    let mut ended = snap.ribbon.iter().filter_map(|d| d.job.as_deref());
    let job = ended.find(|j| j.ticket == l.ticket).map_or_else(
        || crate::naming::shown_command(&l.command),
        |j| crate::naming::name(&j.into()).name,
    );
    let how = match l.reason {
        EndReason::Released => "ended",
        EndReason::Stale => "stopped answering",
        EndReason::Killed => "was stopped",
        EndReason::Requeued => "went back to the queue",
    };
    let name = format!("{} from {job}", processes(l.processes));
    let help = format!(
        "{}, {how} {} min ago, {} of memory, ticket {}",
        l.requester,
        ((snap.now - l.ended_at).max(0.0) / 60.0) as u64,
        size(l.ram_mb),
        l.ticket
    );
    theme::row(ui, &name, &help, 206.0, |ui, _| {
        let stop = Button::new("Stop them").look(Look::Red);
        if stop.clicked(ui, ("clean-kill", l.ticket)) {
            shared.kill_leftover(l.ticket);
        }
        let leave = Button::new("Leave").show(ui, ("clean-ignore", l.ticket));
        let tip = "They keep running and are not listed any more.";
        if leave.on_hover_text(tip).clicked() {
            shared.ignore_leftover(l.ticket);
        }
    });
}
