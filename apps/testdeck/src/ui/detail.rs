//! The details of the picked job: how far it is, its numbers, its failed tests and its command, with the buttons that
//! stop, move or cancel it at the bottom.
use super::jobs::{far, finished, key, plain_why, result, tint, Key, State};
use super::machine::Filter;
use super::theme::{self, put, wrapped, Button, Icon, Look, Weight};
use super::{clock, QueueRow, RunRow, Snapshot};
use crate::naming::Cat;
use crate::scheduler::Ticket;
use crate::state::{Done, FinishedJob, Outcome, Shared};
use egui::{pos2, vec2, Align2, Color32, CornerRadius, Rect, Sense, Stroke, Ui, UiBuilder};

enum Job<'a> {
    Running(&'a RunRow),
    /// With its place in the queue, from 0.
    Waiting(usize, &'a QueueRow),
    Finished(&'a Done, &'a FinishedJob),
}

/// The picked job, else the first one the list shows.
fn job<'a>(st: &State, snap: &'a Snapshot) -> Option<Job<'a>> {
    if let Some(found) = st.picked.and_then(|key| by_key(snap, key)) {
        return Some(found);
    }
    let here = |cat: Cat| st.filter == Filter::All || st.filter == Filter::Only(cat);
    let running = || {
        let mut cats = Cat::ALL.into_iter().filter(|c| here(*c));
        cats.find_map(|c| snap.running.iter().find(|r| r.named.cat == c))
    };
    let waiting = || {
        let mut queue = snap.queue.iter().enumerate();
        queue.find(|(_, q)| here(q.named.cat))
    };
    let ended = || finished(snap, st.filter).into_iter().next();
    None.or_else(|| running().map(Job::Running))
        .or_else(|| waiting().map(|(i, q)| Job::Waiting(i, q)))
        .or_else(|| ended().map(|(d, j)| Job::Finished(d, j)))
}

impl Job<'_> {
    fn key(&self) -> Key {
        match self {
            Job::Running(r) => (r.ticket, None),
            Job::Waiting(_, q) => (q.ticket, None),
            Job::Finished(d, j) => key(d, j),
        }
    }
}

/// The job the details show.
pub(super) fn shown(st: &State, snap: &Snapshot) -> Option<Key> {
    job(st, snap).map(|j| j.key())
}

fn by_key(snap: &Snapshot, picked: Key) -> Option<Job<'_>> {
    if let Some(r) = snap.running.iter().find(|r| (r.ticket, None) == picked) {
        return Some(Job::Running(r));
    }
    if let Some(i) = snap.queue.iter().position(|q| (q.ticket, None) == picked) {
        return Some(Job::Waiting(i, &snap.queue[i]));
    }
    let mut ended = snap.ribbon.iter().rev();
    ended.find_map(|d| {
        let job = d.job.as_deref().filter(|j| key(d, j) == picked)?;
        Some(Job::Finished(d, job))
    })
}

/// Draws the details in `area`. `alone`: in place of the list, with a way back.
pub(super) fn show(
    ui: &mut Ui,
    area: Rect,
    st: &mut State,
    snap: &Snapshot,
    shared: &Shared,
    alone: bool,
) {
    let p = theme::palette(ui);
    let top = CornerRadius {
        nw: theme::BOX_RADIUS,
        ne: theme::BOX_RADIUS,
        ..Default::default()
    };
    ui.painter().rect_filled(area, top, p.sur);
    let inner = Rect::from_min_max(area.min + vec2(18.0, 20.0), area.max - vec2(18.0, 18.0));
    let mut ui = ui.new_child(UiBuilder::new().id_salt("detail").max_rect(inner));
    let ui = &mut ui;
    ui.spacing_mut().item_spacing = vec2(8.0, 0.0);
    if alone {
        if Button::new("All jobs").icon(Icon::Back).clicked(ui, "back") {
            st.opened = false;
            ui.ctx().request_repaint();
        }
        ui.add_space(12.0);
    }
    let Some(job) = job(st, snap) else {
        let width = inner.width();
        let title = wrapped(ui, "No job to show", 18.0, Weight::Bold, p.ink, width);
        let about = "Its progress, cores and buttons show here.";
        let about = wrapped(ui, about, 15.0, Weight::Regular, p.mut_, width);
        let middle = pos2(inner.center().x, inner.center().y - 20.0);
        put(ui, middle, Align2::CENTER_BOTTOM, title);
        put(ui, middle + vec2(0.0, 6.0), Align2::CENTER_TOP, about);
        return;
    };
    let buttons = match &job {
        Job::Running(r) if st.asking == Some(r.ticket) => 38.0 + theme::PRESS,
        Job::Running(_) => theme::PRESS,
        Job::Waiting(..) => 2.0 * theme::PRESS + 8.0,
        Job::Finished(..) => 0.0,
    };
    let start = ui.cursor().top();
    let bottom = match buttons {
        b if b > 0.0 => (inner.bottom() - b - 14.0).max(start + 60.0),
        _ => inner.bottom(),
    };
    let words = Rect::from_min_max(pos2(inner.left(), start), pos2(inner.right(), bottom));
    let mut scroll = ui.new_child(UiBuilder::new().id_salt("words").max_rect(words));
    egui::ScrollArea::vertical()
        .id_salt(("detail-scroll", job.key()))
        .auto_shrink([false, false])
        .show(&mut scroll, |ui| {
            ui.set_width(inner.width());
            ui.spacing_mut().item_spacing.y = 0.0;
            match &job {
                Job::Running(r) => running(ui, r, snap, alone),
                Job::Waiting(i, q) => waiting(ui, *i, q),
                Job::Finished(d, j) => ended(ui, d, j, snap),
            }
        });
    let at = Rect::from_min_max(pos2(inner.left(), bottom + 14.0), inner.max);
    let mut ui = ui.new_child(UiBuilder::new().id_salt("acts").max_rect(at));
    ui.spacing_mut().item_spacing = vec2(8.0, 8.0);
    match job {
        Job::Running(r) => stop(&mut ui, st, r.ticket, shared),
        Job::Waiting(i, q) => order(&mut ui, st, i, q.ticket, snap.queue.len(), shared),
        Job::Finished(..) => {}
    }
}

fn name(ui: &mut Ui, name: &str, who: &str) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    for (text, size, weight, color, after) in [
        (name, 21.0, Weight::Bold, p.ink, 4.0),
        (who, 15.0, Weight::Regular, p.mut_, 14.0),
    ] {
        let galley = wrapped(ui, text, size, weight, color, width);
        let size = vec2(width, galley.size().y);
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        put(ui, rect.min, Align2::LEFT_TOP, galley);
        ui.add_space(after);
    }
}

/// The large block: what matters most now in `size`, and a line under it, over the part that is done.
fn big(ui: &mut Ui, text: (&str, f32, Color32), about: &str, fill: Option<(f32, Color32)>) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let text = wrapped(ui, text.0, text.1, Weight::Extra, text.2, width - 36.0);
    let about = wrapped(ui, about, 15.0, Weight::Regular, p.ink, width - 36.0);
    let top = text.size().y + 1.0;
    let size = vec2(width, 32.0 + top + about.size().y);
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    ui.painter().rect_filled(rect, theme::BOX_RADIUS, p.sunk);
    if let Some((share, color)) = fill {
        theme::fill(ui, rect, theme::BOX_RADIUS.into(), share, color);
    }
    let at = rect.min + vec2(18.0, 16.0);
    put(ui, at, Align2::LEFT_TOP, text);
    put(ui, at + vec2(0.0, top), Align2::LEFT_TOP, about);
}

fn facts(ui: &mut Ui, rows: &[(&str, String)]) {
    let p = theme::palette(ui);
    ui.add_space(8.0);
    let width = ui.available_width();
    for (i, (label, value)) in rows.iter().enumerate() {
        let label = wrapped(ui, label, 15.0, Weight::Regular, p.mut_, width * 0.5);
        let room = width - label.size().x - 20.0;
        let value = wrapped(ui, value, 15.0, Weight::Semi, p.ink, room);
        let height = label.size().y.max(value.size().y) + 15.0;
        let (rect, _) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
        if i > 0 {
            let stroke = Stroke::new(1.0, p.line);
            ui.painter().hline(rect.x_range(), rect.top(), stroke);
        }
        let y = rect.center().y;
        put(ui, pos2(rect.left() + 2.0, y), Align2::LEFT_CENTER, label);
        put(ui, pos2(rect.right() - 2.0, y), Align2::RIGHT_CENTER, value);
    }
}

fn failed(ui: &mut Ui, title: &str, files: &[String]) {
    if files.is_empty() {
        return;
    }
    let p = theme::palette(ui);
    ui.add_space(16.0);
    ui.label(theme::text(title, 16.0, Weight::Bold, p.late));
    for f in files {
        ui.add_space(6.0);
        theme::code(ui, f);
    }
    ui.add_space(4.0);
}

fn command(ui: &mut Ui, command: &str) {
    ui.add_space(8.0);
    theme::code(ui, &crate::naming::shown_command(command)).on_hover_ui(|ui| {
        ui.monospace(command.chars().take(3000).collect::<String>());
    });
}

fn gb(gb: f32) -> String {
    match gb {
        g if g < 0.1 => format!("{:.0} MB", g * 1024.0),
        g => format!("{g:.1} GB"),
    }
}

fn running(ui: &mut Ui, r: &RunRow, snap: &Snapshot, alone: bool) {
    let p = theme::palette(ui);
    let progress = snap.progress.get(&r.ticket);
    let far = far(r, progress);
    name(ui, &r.named.name, &r.requester);
    let files = !far.guess && far.share.is_some();
    let so_far = clock(r.elapsed);
    let about = match (&far.left, files) {
        (Some(left), true) => format!("test files, {left}"),
        (None, true) => "test files".into(),
        (Some(left), false) => format!("so far, {left}"),
        (None, false) if far.big.is_empty() => "so far. It has no usual time yet.".into(),
        (None, false) => format!("so far. {} {}", far.big, far.small),
    };
    let fill = far
        .share
        .map(|s| (s, tint(p, p.sunk, r.named.cat, far.guess)));
    let text = if files { &far.big } else { &so_far };
    big(ui, (text, 40.0, p.ink), &about, fill);
    if r.stalled {
        ui.add_space(12.0);
        let minutes = snap.config.stall_minutes;
        let text = format!("Stuck? It did no work and wrote nothing for {minutes} min.");
        ui.label(theme::text(text, 15.0, Weight::Semi, p.short));
    }
    if r.idle && !r.stalled {
        ui.add_space(12.0);
        let text = "It did almost nothing for 2 minutes, so others use its place. It counts again when it works.";
        ui.label(theme::text(text, 15.0, Weight::Regular, p.mut_));
    }
    failed(ui, "Failed so far", progress.map_or(&[], |p| &p.failing));
    let mut rows = Vec::new();
    // Beside the list its row says it.
    if files && alone {
        rows.push(("So far", so_far));
    }
    let cores = r.cores.map_or("-".into(), |c| format!("{c:.1}"));
    rows.push(("Cores in use", cores));
    rows.push(("Workers", r.workers.to_string()));
    rows.push(("Memory", r.ram_gb.map_or("-".into(), gb)));
    if let Some(lane) = &r.lane {
        rows.push(("Database", super::lanes::database(lane)));
    }
    if let Some(usual) = r.expected_secs {
        rows.push(("Usual time", clock(usual)));
    }
    rows.push(("Ticket", r.ticket.to_string()));
    facts(ui, &rows);
    command(ui, &r.command);
}

fn waiting(ui: &mut Ui, i: usize, q: &QueueRow) {
    let p = theme::palette(ui);
    name(ui, &q.named.name, &q.requester);
    let place = format!("Place {}", i + 1);
    big(ui, (&place, 40.0, p.ink), &plain_why(&q.why), None);
    let mut rows = vec![("Has waited", clock(q.waited))];
    if q.why.starts_with("Needs") {
        rows.push(("Why", q.why.trim_end_matches('.').to_string()));
    }
    if q.rdb {
        rows.push(("Database", "Needs one".into()));
    }
    if let Some(usual) = q.expected_secs {
        rows.push(("Usual time", clock(usual)));
    }
    rows.push(("Ticket", q.ticket.to_string()));
    facts(ui, &rows);
    command(ui, &q.command);
}

fn ended(ui: &mut Ui, d: &Done, job: &FinishedJob, snap: &Snapshot) {
    let p = theme::palette(ui);
    let named = crate::naming::name(&job.into());
    name(ui, &named.name, &job.requester);
    let (words, bad) = result(d, job, named.cat);
    let ago = match ((snap.now - d.end).max(0.0) / 60.0) as u64 {
        0 => "just now".to_string(),
        n => format!("{n} min ago"),
    };
    let (head, about) = match d.outcome {
        Outcome::Passed if words != "Passed" => ("Passed", format!("{words}, {ago}")),
        _ => (&*words, ago),
    };
    let color = if bad { p.late } else { p.ink };
    big(ui, (head, 30.0, color), &about, None);
    failed(ui, "Failed", &job.failing_suites);
    let mut rows = vec![("Took", clock(job.duration_secs))];
    // All there is to say about a failure without a list of files.
    let code = job.exit_code.filter(|c| *c != 0);
    if let Some(code) = code.filter(|_| job.failing_suites.is_empty()) {
        rows.push(("Exit code", code.to_string()));
    }
    rows.push(("Ticket", job.ticket.to_string()));
    facts(ui, &rows);
    command(ui, &job.command);
}

fn stop(ui: &mut Ui, st: &mut State, ticket: Ticket, shared: &Shared) {
    let width = ui.available_width();
    if st.asking != Some(ticket) {
        let stop = Button::new("Stop job").width(width);
        if stop.clicked(ui, ("stop", ticket)) {
            st.asking = Some(ticket);
            ui.ctx().request_repaint();
        }
        return;
    }
    let p = theme::palette(ui);
    let ask = "Stop this job and all it started?";
    let galley = wrapped(ui, ask, 15.0, Weight::Semi, p.ink, width);
    let (rect, _) = ui.allocate_exact_size(vec2(width, 30.0), Sense::hover());
    put(ui, rect.left_center(), Align2::LEFT_CENTER, galley);
    let half = (width - 8.0) / 2.0;
    ui.horizontal(|ui| {
        if Button::new("Keep")
            .width(half)
            .clicked(ui, ("keep", ticket))
        {
            st.asking = None;
        }
        let yes = Button::new("Stop it").look(Look::Red).width(half);
        if yes.clicked(ui, ("stop-it", ticket)) {
            shared.kill(ticket);
            st.asking = None;
        }
    });
}

fn order(ui: &mut Ui, st: &mut State, i: usize, ticket: Ticket, n: usize, shared: &Shared) {
    let width = ui.available_width();
    let half = (width - 8.0) / 2.0;
    ui.horizontal(|ui| {
        for (text, up, can) in [("Move up", true, i > 0), ("Move down", false, i + 1 < n)] {
            let button = Button::new(text).width(half).enabled(can);
            if button.clicked(ui, (text, ticket)) {
                // The details stay with this job while it moves.
                st.picked = Some((ticket, None));
                shared.move_ticket(ticket, up);
            }
        }
    });
    let cancel = Button::new("Cancel job").width(width);
    if cancel.clicked(ui, ("cancel", ticket)) {
        shared.cancel(ticket);
        st.opened = false;
    }
}
