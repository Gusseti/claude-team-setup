//! The Jobs page: the sentence that says how it goes, what uses the PC, the jobs by category, the waiting list in its
//! real order and what just finished. The details of the picked job stand beside the list (`detail.rs`), or take its
//! place in a narrow window.
use super::machine::{self, Filter, Usage};
use super::theme::{self, cat_colors, line, mix, put, Button, Icon, Look, Palette, Weight};
use super::{clock, detail, landings, plans, plural, processes, QueueRow, RunRow, Snapshot};
use crate::naming::Cat;
use crate::others::{Group, Part};
use crate::progress::JobProgress;
use crate::scheduler::Ticket;
use crate::state::{Done, FinishedJob, Outcome, Shared, RIBBON_SECS};
use egui::{
    pos2, vec2, Align2, Color32, Id, Rect, Response, Role, Sense, Shape, Stroke, StrokeKind, Ui,
    UiBuilder, WidgetInfo,
};

/// What picks a job: its ticket and, for one from before this start of the app, when it began (tickets start at 1 again).
pub(crate) type Key = (Ticket, Option<i64>);

pub(super) fn key(d: &Done, job: &FinishedJob) -> Key {
    (job.ticket, (d.end < 0.0).then_some(job.started_unix as i64))
}

#[derive(Default)]
pub(crate) struct State {
    pub filter: Filter,
    /// The picked job, whose details stand beside the list; without one the teams stand there.
    pub picked: Option<Key>,
    /// The only team whose changes and jobs are shown.
    pub team: Option<String>,
    /// Narrow window: the details stand in place of the list.
    pub opened: bool,
    /// The job whose Stop waits for a second press.
    pub asking: Option<Ticket>,
}

/// The details column and the space beside it.
const SIDE: f32 = 250.0;
const GAP: f32 = 12.0;
/// In a window lower than this the whole page scrolls, else only the list.
const LOW: f32 = 480.0;
/// How many jobs "Just finished" lists, and how many failed ones stay in it after that many newer jobs.
const FINISHED: usize = 8;
const FAILED: usize = 3;
/// The height of the row of a job.
const ROW: f32 = 28.0;
/// A list narrower than this drops its less important columns.
const SLIM: f32 = 540.0;

/// Draws the page. A page index when another page was asked for.
pub(crate) fn show(ui: &mut Ui, st: &mut State, snap: &Snapshot, shared: &Shared) -> Option<usize> {
    if ui.available_height() >= LOW {
        return content(ui, st, snap, shared, None);
    }
    egui::ScrollArea::vertical()
        .id_salt("jobs-page")
        .auto_shrink([false, false])
        .show(ui, |ui| content(ui, st, snap, shared, Some(400.0)))
        .inner
}

fn content(
    ui: &mut Ui,
    st: &mut State,
    snap: &Snapshot,
    shared: &Shared,
    height: Option<f32>,
) -> Option<usize> {
    let width = ui.available_width();
    let narrow = width < theme::NARROW - 32.0;
    if narrow && st.opened && st.filter != Filter::Other {
        let size = vec2(width, height.unwrap_or(ui.available_height()));
        let (area, _) = ui.allocate_exact_size(size, Sense::hover());
        detail::show(ui, area, st, snap, shared, true);
        return None;
    }
    let usage = Usage::of(snap);
    let teams = landings::teams(&snap.running, &snap.queue, &snap.changes, &snap.reading);
    // A team with nothing to show any more would leave an empty page.
    st.team = st
        .team
        .take()
        .filter(|t| teams.iter().any(|x| x.name == *t));
    let (title, about) = headline(snap);
    theme::head(ui, &title, &about, |_| {});
    ui.spacing_mut().item_spacing.y = 0.0;
    ui.add_space(6.0);
    machine::show(ui, snap, &usage, &mut st.filter, &mut st.team);
    ui.add_space(10.0);

    let size = vec2(width, height.unwrap_or(ui.available_height()).max(120.0));
    let (area, _) = ui.allocate_exact_size(size, Sense::hover());
    let jobs = st.filter != Filter::Other;
    let mut list_area = area;
    if !narrow && jobs {
        list_area.max.x -= SIDE + GAP;
        let mut side = area;
        side.min.x = list_area.max.x + GAP;
        match detail::shown(st, snap) {
            Some(_) => detail::show(ui, side, st, snap, shared, false),
            None => team_column(ui, side, st, &teams, snap.now),
        }
    }
    let mut go = None;
    let mut ui = ui.new_child(UiBuilder::new().id_salt("list").max_rect(list_area));
    egui::ScrollArea::vertical()
        .id_salt(("list", st.filter))
        .auto_shrink([false, false])
        .show(&mut ui, |ui| {
            ui.set_width(list_area.width());
            ui.spacing_mut().item_spacing.y = 0.0;
            go = list(ui, st, snap, &usage, &teams, narrow);
            ui.add_space(12.0);
        });
    go
}

/// The teams beside the list, while no job is picked.
fn team_column(ui: &mut Ui, area: Rect, st: &mut State, teams: &[landings::Team], now: f64) {
    let mut ui = ui.new_child(UiBuilder::new().id_salt("teams").max_rect(area));
    egui::ScrollArea::vertical()
        .id_salt("teams")
        .auto_shrink([false, false])
        .show(&mut ui, |ui| {
            ui.set_width(area.width());
            ui.spacing_mut().item_spacing.y = 0.0;
            if teams.is_empty() {
                theme::title(ui, "Teams", "");
                let about = "A team with a job or a change shows here.";
                theme::empty(ui, "No team at work", about);
                return;
            }
            landings::show_teams(ui, teams, now, &mut st.team);
        });
}

/// The controls of the page, for the right end of the top bar: "Pause queue" and "I am using the PC", or the answer to
/// a gate that asks.
pub(super) fn controls(ui: &mut Ui, shared: &Shared) {
    if let Some((ticket, _)) = shared.gate_asking() {
        let start = Button::new("Start the gate").look(Look::Main);
        if start.clicked(ui, ("allow", ticket)) {
            shared.allow_gate(ticket);
        }
        if Button::new("Later, 30 min").clicked(ui, ("later", ticket)) {
            shared.snooze_gate(ticket);
        }
        return;
    }
    let (paused, manual) = {
        let c = shared.lock();
        (c.sched.paused, c.user_mode_manual)
    };
    let pause = match paused {
        true => Button::new("Resume").icon(Icon::Play).look(Look::Main),
        false => Button::new("Pause queue").icon(Icon::Pause),
    };
    if pause.clicked(ui, "pause") {
        shared.set_paused(!paused);
    }
    using(ui, manual, shared);
}

/// "I am using the PC" with its switch, as one piece: a press on the words works too.
fn using(ui: &mut Ui, manual: bool, shared: &Shared) {
    const NAME: &str = "I am using the PC";
    let p = theme::palette(ui);
    let galley = line(ui, NAME, 13.0, Weight::Regular, p.ink, 300.0);
    let size = vec2(galley.size().x + 10.0 + theme::TOGGLE.x, theme::PRESS);
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    let words = ui.interact(rect, Id::NULL.with("using-words"), Sense::click());
    put(ui, rect.left_center(), Align2::LEFT_CENTER, galley);
    let at = Align2::RIGHT_CENTER.anchor_size(rect.right_center(), theme::TOGGLE);
    let mut on = manual;
    let mut ui = ui.new_child(UiBuilder::new().max_rect(at));
    let switched = theme::toggle(&mut ui, &mut on, NAME).changed();
    if switched || words.clicked() {
        shared.set_user_mode(!manual);
    }
    words.on_hover_text(
        "Keeps more cores free and runs jobs at low priority, so the PC stays quick.",
    );
}

/// The sentence of the page and the line under it, which starts with the landings.
fn headline(snap: &Snapshot) -> (String, String) {
    let (title, about) = queue_headline(snap);
    match landings::sentence(&snap.changes) {
        Some(landing) => (title, format!("{landing} {about}")),
        None => (title, about),
    }
}

fn queue_headline(snap: &Snapshot) -> (String, String) {
    let (running, waiting) = (snap.running.len(), snap.queue.len());
    if let Some((_, who)) = &snap.gate_asking {
        let about = match running {
            0 => format!("{who} asks, and you are using the PC."),
            1 => format!("{who} asks. The running job would finish first."),
            n => format!("{who} asks. The {n} running jobs would finish first."),
        };
        return ("A release gate wants the whole PC".into(), about);
    }
    if snap.paused {
        let finish = match running {
            0 => "Nothing is running.".into(),
            1 => "1 running job will finish.".into(),
            n => format!("{n} running jobs will finish."),
        };
        let wait = match waiting {
            0 => "New jobs wait until you resume.".into(),
            1 => "1 waits until you resume.".into(),
            n => format!("{n} wait until you resume."),
        };
        return ("The queue is paused".into(), format!("{finish} {wait}"));
    }
    if running + waiting == 0 {
        let about = "New jobs start by themselves.";
        return ("Nothing is running".into(), about.into());
    }
    let next = snap.queue.first().map_or("Nothing waits.".into(), |q| {
        let why = plain_why(&q.why);
        format!("Next: {} ({}). {why}.", q.named.name, q.requester)
    });
    let title = format!("{} running, {waiting} waiting", plural(running, "job"));
    // What holds the queue back says more than the next job, whose reason stands in its row.
    let about = match snap.hold.is_empty() {
        true => next,
        false => snap.hold.clone(),
    };
    (title, about)
}

/// The broker's wait reason in a few words; the full one stands in the details.
pub(super) fn plain_why(why: &str) -> String {
    if why.starts_with("Waits for the graphics card") {
        return "Waits for the graphics card".into();
    }
    if why.starts_with("Needs") && why.contains("free cores") {
        return "Waits for free cores".into();
    }
    if why.starts_with("Waits for room") {
        return "Waits for running jobs".into();
    }
    if why.starts_with("Waits for memory") || why.starts_with("Needs") && why.contains("GB") {
        return "Waits for free memory".into();
    }
    let ahead = why.strip_prefix("Waits behind ");
    if let Some(n) = ahead.and_then(|r| r.split(' ').next()?.parse().ok()) {
        return format!("Behind {}", plural(n, "job"));
    }
    if why.starts_with("The queue is paused") {
        return "Waits until you resume".into();
    }
    if why.starts_with("Waits for the whole PC") {
        return "Waits for the whole PC".into();
    }
    if why.starts_with("CPU is at") {
        return "Waits for a calmer PC".into();
    }
    if why.starts_with("Waits for Allow") {
        return "Waits for your answer".into();
    }
    why.trim_end_matches('.').to_string()
}

/// How far a job is, from what the app knows: the files of a test run, else the usual time of the same command.
pub(super) struct Far {
    /// The filled part; None when nothing says how long it takes.
    pub share: Option<f32>,
    /// The share is of the usual time, not of counted files.
    pub guess: bool,
    pub big: String,
    pub small: String,
    /// What is left, in words.
    pub left: Option<String>,
    pub failed: usize,
}

pub(super) fn far(r: &RunRow, progress: Option<&JobProgress>) -> Far {
    let failed = progress.map_or(0, |p| p.failing.len());
    let unknown = |big: &str, small: &str| Far {
        share: None,
        guess: false,
        big: big.into(),
        small: small.into(),
        left: None,
        failed,
    };
    match r.phase.as_deref() {
        Some("lane-wait") => return unknown("Waits", "for a database"),
        Some("lane-start") => return unknown("Starts", "its database"),
        _ => {}
    }
    let usual = r.expected_secs.filter(|s| *s > 0.0);
    // More files than expected: the expectation came from another run, so it says nothing.
    let total = progress.and_then(|p| p.expected.filter(|e| *e > 0 && p.done <= *e));
    if let (Some(p), Some(total)) = (progress, total) {
        let share = p.done as f32 / total as f32;
        let rest = match share {
            s if s > 0.05 => Some(r.elapsed / f64::from(s) - r.elapsed),
            _ => usual.map(|u| u - r.elapsed).filter(|left| *left > 0.0),
        };
        return Far {
            share: Some(share),
            guess: false,
            big: format!("{} of {total}", p.done),
            small: "files".into(),
            left: rest.map(|s| format!("{} left", about_time(s))),
            failed,
        };
    }
    let Some(usual) = usual else {
        return match progress.filter(|p| p.done > 0) {
            Some(p) => unknown(&p.done.to_string(), "files done"),
            None => unknown("", ""),
        };
    };
    let share = Some(((r.elapsed / usual) as f32).min(0.97));
    if r.elapsed > usual {
        let small = format!("usual {}", clock(usual));
        return Far {
            share,
            guess: true,
            big: "longer than".into(),
            left: Some(format!("longer than its {small}")),
            small,
            failed,
        };
    }
    let big = about_time(usual - r.elapsed);
    Far {
        share,
        guess: true,
        left: Some(format!("{big} left")),
        big,
        small: "left".into(),
        failed,
    }
}

fn about_time(secs: f64) -> String {
    match secs {
        s if s >= 50.0 => format!("about {} min", ((s / 60.0).round() as u32).max(1)),
        _ => "under a minute".into(),
    }
}

/// What a finished job says: the words, and whether they are bad news.
pub(super) fn result(d: &Done, job: &FinishedJob, cat: Cat) -> (String, bool) {
    let words = match d.outcome {
        Outcome::Passed => match (cat, job.passed) {
            (Cat::Tests, Some(1)) => "1 test passed".into(),
            (Cat::Tests, Some(n)) if n > 1 => format!("{} tests passed", thousands(n)),
            (Cat::Checks, _) => "No faults".into(),
            (Cat::Builds, _) => "Built".into(),
            _ => "Passed".into(),
        },
        Outcome::Failed => match (job.failed, job.failing_suites.len()) {
            (Some(1), _) => "1 test failed".into(),
            (Some(n), _) if n > 1 => format!("{} tests failed", thousands(n)),
            (_, n) if n > 0 => format!("{} failed", plural(n, "test file")),
            _ => "Failed".into(),
        },
        Outcome::Ended => "Ended".into(),
        Outcome::Requeued => "Stopped for memory, runs again".into(),
        Outcome::Killed => "Stopped".into(),
        Outcome::Lost => "Stopped answering".into(),
        Outcome::Cached => "From an earlier run".into(),
    };
    (words, matches!(d.outcome, Outcome::Failed | Outcome::Lost))
}

fn thousands(n: u32) -> String {
    match n {
        0..=999 => n.to_string(),
        _ => format!("{},{:03}", n / 1000, n % 1000),
    }
}

/// The finished jobs the list shows: the newest, and the newest failed ones also when many ended since.
fn finished<'a>(
    snap: &'a Snapshot,
    filter: Filter,
    team: Option<&str>,
) -> Vec<(&'a Done, &'a FinishedJob)> {
    let mut failed = 0;
    let newest = snap.ribbon.iter().rev();
    newest
        .filter_map(|d| Some((d, d.job.as_deref()?)))
        .filter(|(_, job)| {
            let of = || {
                let team = crate::naming::team_name(&job.requester, &job.cwd, &job.command);
                snap.projects.label(&job.cwd, &team)
            };
            team.is_none_or(|t| of() == t)
        })
        .filter(|(_, job)| match filter {
            Filter::All => true,
            Filter::Other => false,
            Filter::Only(cat) => crate::naming::name(&(*job).into()).cat == cat,
        })
        .enumerate()
        .filter(|(i, (d, _))| {
            let bad = matches!(d.outcome, Outcome::Failed | Outcome::Lost);
            failed += usize::from(bad);
            *i < FINISHED || (bad && failed <= FAILED)
        })
        .map(|(_, row)| row)
        .collect()
}

/// In a wide window the job of the details beside the list has an outline; in a narrow one the teams stand in the list.
fn list(
    ui: &mut Ui,
    st: &mut State,
    snap: &Snapshot,
    usage: &Usage,
    teams: &[landings::Team],
    narrow: bool,
) -> Option<usize> {
    if st.filter == Filter::Other {
        others(ui, snap);
        return None;
    }
    let all = st.filter == Filter::All;
    let shown_job = (!narrow).then(|| detail::shown(st, snap)).flatten();
    let team = st.team.clone();
    let of = |name: &str| team.as_deref().is_none_or(|t| t == name);
    if let Some(t) = &team {
        let p = theme::palette(ui);
        let words = format!("Only {t} is shown. Press the team again, or All, to see all.");
        let width = ui.available_width() - 2.0 * theme::PAD;
        let words = theme::wrapped(ui, &words, 13.0, Weight::Semi, p.ink, width);
        let size = vec2(width, words.size().y);
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        put(
            ui,
            rect.min + vec2(theme::PAD, 0.0),
            Align2::LEFT_TOP,
            words,
        );
        ui.add_space(6.0);
    }
    let changes = snap.changes.iter().filter(|c| of(&c.team));
    let changes: Vec<_> = changes.cloned().collect();
    if !changes.is_empty() {
        let (running, queue) = (&snap.running, &snap.queue);
        landings::show(ui, &changes, &snap.turns, snap.now, running, queue);
    }
    if narrow && !teams.is_empty() {
        landings::show_teams(ui, teams, snap.now, &mut st.team);
    }
    let mut go = None;
    if all {
        go = notes(ui, st, snap, usage);
        let steps: Vec<_> = snap.plans.iter().filter(|p| of(&p.team)).collect();
        if !steps.is_empty() {
            plans::show(ui, &steps, snap.now);
        }
    }
    let mut shown = 0;
    let jobs: Vec<&RunRow> = Cat::ALL
        .into_iter()
        .filter(|cat| all || st.filter == Filter::Only(*cat))
        .flat_map(|cat| snap.running.iter().filter(move |r| r.named.cat == cat))
        .filter(|r| of(&r.team))
        .collect();
    if !jobs.is_empty() {
        shown += jobs.len();
        section(ui, "Running", &plural(jobs.len(), "job"), |ui| {
            let keys: Vec<Key> = jobs.iter().map(|r| (r.ticket, None)).collect();
            for (i, r) in jobs.iter().enumerate() {
                let place = Place::of(i, &keys, shown_job);
                if running(ui, r, snap.progress.get(&r.ticket), place).clicked() {
                    pick(st, keys[i]);
                }
            }
        });
    }
    let waiting: Vec<(usize, &QueueRow)> = snap
        .queue
        .iter()
        .enumerate()
        .filter(|(_, q)| all || st.filter == Filter::Only(q.named.cat))
        .filter(|(_, q)| of(&q.team))
        .collect();
    if !waiting.is_empty() {
        shown += waiting.len();
        section(ui, "Waiting", "in this order", |ui| {
            let keys: Vec<Key> = waiting.iter().map(|(_, q)| (q.ticket, None)).collect();
            for (i, (at, q)) in waiting.iter().enumerate() {
                let place = Place::of(i, &keys, shown_job);
                if waits(ui, q, at + 1, place).clicked() {
                    pick(st, keys[i]);
                }
            }
        });
    }
    if shown == 0 {
        let (title, about) = match st.filter {
            _ if team.is_some() => (
                format!("{} has no job here", team.as_deref().unwrap_or_default()),
                "Press the team again, or All, to see all.",
            ),
            Filter::Only(cat) => nothing(cat),
            _ if snap.paused => (
                "The queue is empty".into(),
                "It is paused: a new job waits until you resume.",
            ),
            _ => (
                "The queue is empty".into(),
                "Jobs show up here when a batch asks for a turn.",
            ),
        };
        theme::empty(ui, &title, about);
        ui.add_space(8.0);
    }
    let done = finished(snap, st.filter, team.as_deref());
    if !done.is_empty() {
        section(ui, "Just finished", "", |ui| {
            let keys: Vec<Key> = done.iter().map(|(d, j)| key(d, j)).collect();
            for (i, (d, job)) in done.iter().enumerate() {
                let place = Place::of(i, &keys, shown_job);
                let who = snap.projects.label(&job.cwd, &job.requester);
                if ended(ui, d, job, &who, place).clicked() {
                    pick(st, keys[i]);
                }
            }
        });
    }
    if all {
        half_hour(ui, snap);
    }
    go
}

fn pick(st: &mut State, key: Key) {
    (st.picked, st.opened, st.asking) = (Some(key), true, None);
}

fn nothing(cat: Cat) -> (String, &'static str) {
    let about = match cat {
        Cat::Tests => "Page, server and database tests show here.",
        Cat::Checks => "Types, lint and the rule scripts show here.",
        Cat::Builds => "App and server builds show here.",
        Cat::Browser => "Runs of the real app in a hidden browser show here.",
        Cat::Scripts => "Scripts of the agents show here.",
        Cat::Gate => "The full check before a release shows here.",
    };
    let name = match cat {
        Cat::Gate => "No release gate".into(),
        _ => format!("No {}", cat.title().to_lowercase()),
    };
    (format!("{name} right now"), about)
}

fn section(ui: &mut Ui, name: &str, about: &str, rows: impl FnOnce(&mut Ui)) {
    theme::title(ui, name, about);
    theme::boxed(ui, rows);
    ui.add_space(8.0);
}

/// What needs a look, above the jobs. A page index when a note was pressed that leads there.
fn notes(ui: &mut Ui, st: &mut State, snap: &Snapshot, usage: &Usage) -> Option<usize> {
    let p = theme::palette(ui);
    let mut go = None;
    if snap.foreign_busy >= crate::mirror::FOREIGN_EXCL_WEIGHT {
        let bold = "An old script holds the whole PC.";
        let rest = "Jobs here wait until it is done.";
        theme::note(ui, "foreign", p.leak, bold, rest, false);
    } else if snap.foreign_busy > 0 {
        let jobs = plural(snap.foreign_busy as usize, "job");
        let bold = format!("{jobs} of old scripts run outside the queue.");
        theme::note(ui, "foreign", p.leak, &bold, "", false);
    }
    let leak = usage.leak();
    if leak >= 0.1 {
        let groups = snap.others.iter().filter(|g| is_leak(g) && g.cores >= 0.05);
        let who: Vec<String> = groups
            .map(|g| match leak_words(g) {
                (name, Some(place)) => format!("{name}, {place}"),
                (name, None) => name,
            })
            .collect();
        let bold = format!("{leak:.1} cores go to test work without a ticket.");
        if theme::note(ui, "leak", p.leak, &bold, &who.join("; "), true) {
            st.filter = Filter::Other;
            ui.ctx().request_repaint();
        }
    }
    let left: u32 = snap.leftovers.iter().map(|l| l.processes).sum();
    if left > 0 {
        let who: Vec<&str> = snap.leftovers.iter().map(|l| &*l.requester).collect();
        let gb: f32 = snap.leftovers.iter().map(|l| l.ram_mb).sum::<f32>() / 1024.0;
        let still = if left == 1 { "still runs" } else { "still run" };
        let bold = format!("{} {still} after the job ended.", processes(left));
        let rest = format!("{}, {gb:.1} GB", who.join(", "));
        if theme::note(ui, "leftovers", p.leak, &bold, &rest, true) {
            go = Some(super::CLEANUP_PAGE);
        }
    }
    if snap.user_mode {
        let cores = plural(snap.cores_owner as usize, "core");
        let bold = format!("You are using the PC: {cores} stay free.");
        theme::note(ui, "user", p.btn, &bold, "Jobs run at low priority.", false);
    }
    go
}

fn is_leak(g: &Group) -> bool {
    matches!(g.part, Part::Untracked | Part::Browsers)
}

/// The name of test work without a ticket, and where it runs.
fn leak_words(g: &Group) -> (String, Option<&str>) {
    if g.part == Part::Browsers {
        return ("Hidden Chrome".into(), None);
    }
    let tool = g.name.strip_prefix("No ticket: ").unwrap_or(&g.name);
    let place = g.worktree.as_deref();
    let end = place.map_or(String::new(), |t| format!(" in {t}"));
    (tool.trim_end_matches(&*end).to_string(), place)
}

/// How a row stands in its box.
#[derive(Clone, Copy)]
struct Place {
    first: bool,
    last: bool,
    picked: bool,
    /// The row above is the picked one: its outline is the line between them.
    after_picked: bool,
}

impl Place {
    fn of(i: usize, keys: &[Key], picked: Option<Key>) -> Self {
        Self {
            first: i == 0,
            last: i + 1 == keys.len(),
            picked: picked == Some(keys[i]),
            after_picked: i > 0 && picked == Some(keys[i - 1]),
        }
    }
}

/// The ground of a job's row: what is done as the fill, the pointer, the line above it and the outline when picked.
fn ground(
    ui: &mut Ui,
    key: Key,
    said: &str,
    done: Option<(f32, Color32)>,
    place: Place,
) -> (Rect, Response) {
    let p = theme::palette(ui);
    let size = vec2(ui.available_width(), ROW);
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    let r = ui.interact(rect, Id::NULL.with(("job", key)), Sense::click());
    let picked = place.picked;
    r.widget_info(|| WidgetInfo::selected(Role::Button, true, picked, said));
    let corners = theme::corners(place.first, place.last);
    if r.hovered() && !picked {
        ui.painter().rect_filled(rect, corners, p.hover);
    }
    if let Some((share, color)) = done {
        theme::fill(ui, rect, corners, share, color);
    }
    if picked {
        let stroke = Stroke::new(2.0, p.ink);
        ui.painter()
            .rect_stroke(rect, theme::BOX_RADIUS, stroke, StrokeKind::Inside);
    } else if !place.first && !place.after_picked {
        theme::divider(ui, rect);
    }
    theme::focus_ring(ui, &r, theme::BOX_RADIUS);
    (rect, r)
}

/// The colour of the fill: paler when it comes from the usual time, because that is a guess.
pub(super) fn tint(p: &Palette, ground: Color32, cat: Cat, guess: bool) -> Color32 {
    let full = cat_colors(p, cat)[1];
    if guess {
        mix(ground, full, 0.6)
    } else {
        full
    }
}

/// The swatch of its category, name and who asked, how far it is, its cores and how long it runs; a narrow row has only
/// how far it is, or the time when nothing says that.
fn running(ui: &mut Ui, r: &RunRow, progress: Option<&JobProgress>, place: Place) -> Response {
    let p = theme::palette(ui);
    let far = far(r, progress);
    let who = match &r.lane {
        Some(lane) => format!("{}, {}", r.requester, super::lanes::database(lane)),
        None => r.requester.clone(),
    };
    let (name, who) = (&*r.named.name, &*who);
    let said = format!("{name}, {who}, {} {}", far.big, far.small);
    let done = far
        .share
        .map(|s| (s, tint(p, p.sur, r.named.cat, far.guess)));
    let (rect, response) = ground(ui, (r.ticket, None), &said, done, place);
    let y = rect.center().y;
    let (left, right) = (rect.left() + theme::PAD, rect.right() - theme::PAD);
    theme::swatch(ui, pos2(left + 4.5, y), cat_colors(p, r.named.cat)[0]);
    let start = left + 17.0;
    let slim = rect.width() < SLIM;
    let failed = format!("{} failed", far.failed);
    let (big, small, ink) = match (r.stalled, far.failed) {
        (true, _) => ("Stuck?", "no work seen", p.short),
        _ if r.idle => ("Idle", "others use its place", p.mut_),
        (_, 0) => (&*far.big, &*far.small, p.mut_),
        _ => (&*far.big, &*failed, p.late),
    };
    let time = line(ui, &clock(r.elapsed), 13.0, Weight::Regular, p.mut_, 80.0);
    let parts = [
        (big, 13.0, Weight::Semi, if r.stalled { ink } else { p.ink }),
        (" ", 13.0, Weight::Regular, ink),
        (small, 13.0, Weight::Regular, ink),
    ];
    let done = theme::layout(ui, &parts, 180.0, 1);
    let end = if slim {
        let shown = if big.is_empty() && small.is_empty() {
            time
        } else {
            done
        };
        put(ui, pos2(right, y), Align2::RIGHT_CENTER, shown).left()
    } else {
        // A job that was not sampled yet shows no number rather than a zero.
        let cores = r.cores.map_or("-".to_string(), |c| format!("{c:.1}"));
        let cores = format!("{cores} cores");
        let cores = line(ui, &cores, 13.0, Weight::Regular, p.mut_, 80.0);
        put(ui, pos2(right, y), Align2::RIGHT_CENTER, time);
        put(ui, pos2(right - 64.0, y), Align2::RIGHT_CENTER, cores);
        let at = pos2(right - 64.0 - 76.0 - 180.0, y);
        put(ui, at, Align2::LEFT_CENTER, done).left()
    };
    name_and_who(ui, start, y, end - 12.0 - start, name, who);
    response.on_hover_text(crate::naming::shown_command(&r.command))
}

/// A name with who asked behind it, cut to `width`.
fn name_and_who(ui: &Ui, x: f32, y: f32, width: f32, name: &str, who: &str) {
    let ink = theme::palette(ui).ink;
    name_and_more(ui, pos2(x, y), width, (name, ink), who);
}

fn name_and_more(ui: &Ui, at: egui::Pos2, width: f32, name: (&str, Color32), more: &str) {
    let muted = theme::palette(ui).mut_;
    let parts = [
        (name.0, 13.0, Weight::Semi, name.1),
        ("  ", 13.0, Weight::Regular, muted),
        (more, 13.0, Weight::Regular, muted),
    ];
    let galley = theme::layout(ui, &parts, width, 1);
    put(ui, at, Align2::LEFT_CENTER, galley);
}

fn waits(ui: &mut Ui, q: &QueueRow, number: usize, place: Place) -> Response {
    let p = theme::palette(ui);
    let why = plain_why(&q.why);
    let said = format!("{number}, {}, {}, {why}", q.named.name, q.requester);
    let (rect, response) = ground(ui, (q.ticket, None), &said, None, place);
    let y = rect.center().y;
    let (left, right) = (rect.left() + theme::PAD, rect.right() - theme::PAD);
    let n = line(ui, &number.to_string(), 13.0, Weight::Semi, p.mut_, 28.0);
    put(ui, pos2(left, y), Align2::LEFT_CENTER, n);
    theme::swatch(ui, pos2(left + 22.0, y), cat_colors(p, q.named.cat)[0]);
    let start = left + 34.0;
    let mut width = right - start;
    if rect.width() >= SLIM {
        let galley = line(ui, &why, 13.0, Weight::Regular, p.mut_, width * 0.5);
        width -= galley.size().x + 14.0;
        put(ui, pos2(right, y), Align2::RIGHT_CENTER, galley);
    }
    name_and_who(ui, start, y, width, &q.named.name, &q.requester);
    let command = crate::naming::shown_command(&q.command);
    response.on_hover_text(format!("{}\n{command}", q.why))
}

fn ended(ui: &mut Ui, d: &Done, job: &FinishedJob, who: &str, place: Place) -> Response {
    let p = theme::palette(ui);
    let named = crate::naming::name(&job.into());
    let (words, bad) = result(d, job, named.cat);
    let said = format!("{}, {who}, {words}", named.name);
    let (rect, response) = ground(ui, key(d, job), &said, None, place);
    let y = rect.center().y;
    let left = rect.left() + theme::PAD;
    let mut right = rect.right() - theme::PAD;
    let (mark, color) = match (bad, d.outcome) {
        (true, _) => (Icon::Cross, p.late),
        (_, Outcome::Passed) => (Icon::Tick, p.btn),
        _ => (Icon::Next, p.mut_),
    };
    theme::icon(ui, mark, pos2(left + 5.0, y), 15.0, color);
    if rect.width() >= SLIM {
        let took = clock(job.duration_secs);
        let took = line(ui, &took, 13.0, Weight::Regular, p.mut_, 80.0);
        put(ui, pos2(right, y), Align2::RIGHT_CENTER, took);
        right -= 52.0 + 14.0;
    }
    let start = left + 17.0;
    let (weight, ink) = match bad {
        true => (Weight::Semi, p.late),
        false => (Weight::Regular, p.mut_),
    };
    let galley = line(ui, &words, 13.0, weight, ink, (right - start) * 0.6);
    let width = right - start - galley.size().x - 14.0;
    put(ui, pos2(right, y), Align2::RIGHT_CENTER, galley);
    name_and_who(ui, start, y, width, &named.name, who);
    response.on_hover_text(crate::naming::shown_command(&job.command))
}

/// What the PC does outside the jobs, the work without a ticket first.
fn others(ui: &mut Ui, snap: &Snapshot) {
    let p = theme::palette(ui);
    let mut rows: Vec<&Group> = snap.others.iter().collect();
    rows.sort_by(|a, b| {
        let rank = |g: &Group| (!is_leak(g), g.part == Part::Rest);
        let order = rank(a).cmp(&rank(b));
        order.then(b.cores.total_cmp(&a.cores))
    });
    if rows.is_empty() {
        let about = "The first look at them takes a few seconds.";
        theme::empty(ui, "Nothing to show yet", about);
        return;
    }
    // Six cores fill a row, or twice the largest one.
    let full = rows.iter().map(|g| g.cores).fold(3.0, f32::max) * 2.0;
    let n = rows.len();
    section(ui, "Other programs", "not jobs of Slipway", |ui| {
        for (i, g) in rows.iter().enumerate() {
            let size = vec2(ui.available_width(), ROW);
            let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
            let leak = is_leak(g);
            let tint = mix(p.sur, if leak { p.leak } else { p.other }, 0.26);
            theme::fill(
                ui,
                rect,
                theme::corners(i == 0, i + 1 == n),
                g.cores / full,
                tint,
            );
            if i > 0 {
                theme::divider(ui, rect);
            }
            let (name, about) = other_words(g);
            let y = rect.center().y;
            let (left, right) = (rect.left() + theme::PAD, rect.right() - theme::PAD);
            let name = (&*name, if leak { p.short } else { p.ink });
            for (x, figure) in [
                (right, format!("{:.1} GB", g.ram_gb)),
                (right - 64.0, format!("{:.1} cores", g.cores)),
            ] {
                let figure = line(ui, &figure, 13.0, Weight::Regular, p.ink, 80.0);
                put(ui, pos2(x, y), Align2::RIGHT_CENTER, figure);
            }
            let width = right - 64.0 - 76.0 - left;
            name_and_more(ui, pos2(left, y), width, name, &about);
        }
    });
}

/// The line of another program: its name, and what it is.
fn other_words(g: &Group) -> (String, String) {
    let count = processes(g.processes);
    match g.part {
        Part::Agent => (g.name.clone(), format!("The chats themselves, {count}")),
        Part::Browsers => {
            let about = format!("Started by a script of an agent, {count}");
            ("Hidden Chrome without a ticket".into(), about)
        }
        Part::Untracked => {
            let (name, place) = leak_words(g);
            let about = match place {
                Some(t) => format!("Runs in {t}, {count}"),
                None => count,
            };
            (format!("{name} without a ticket"), about)
        }
        Part::Windows => (g.name.clone(), "The system and its services".into()),
        Part::Short => (
            g.name.clone(),
            "They end within a few seconds, before they can be named".into(),
        ),
        Part::Rest => (g.name.clone(), format!("Small programs, {count}")),
        Part::Program | Part::Databases => (program(&g.name), count),
    }
}

/// `msedge` as people call it.
fn program(image: &str) -> String {
    if image == "msedge" {
        return "Edge".into();
    }
    let mut chars = image.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string());
    first.unwrap_or_default() + chars.as_str()
}

/// Height and colour of a finished job in the half hour; the height differs too, so colour is not the only sign.
fn block(p: &Palette, outcome: Outcome) -> (f32, Color32) {
    match outcome {
        Outcome::Failed => (16.0, p.late),
        Outcome::Requeued | Outcome::Killed | Outcome::Lost => (12.0, p.leak),
        Outcome::Passed => (7.0, p.btn),
        Outcome::Ended | Outcome::Cached => (4.0, p.mut_),
    }
}

/// The last 30 minutes: the load of the PC as a line, a block per finished job and a mark where each running one
/// started; then what the earlier results saved and what the guard did. The lists are bounded (`RIBBON_SECS`, one
/// point a second).
fn half_hour(ui: &mut Ui, snap: &Snapshot) {
    let count = |of: &[Outcome]| {
        let jobs = snap.ribbon.iter();
        jobs.filter(|d| of.contains(&d.outcome)).count()
    };
    let cached = count(&[Outcome::Cached]);
    let mut about = vec![format!("{} finished", snap.ribbon.len() - cached)];
    for (n, word) in [
        (count(&[Outcome::Failed]), "failed"),
        (
            count(&[Outcome::Requeued, Outcome::Killed, Outcome::Lost]),
            "stopped",
        ),
        (cached, "answered from an earlier run"),
    ] {
        if n > 0 {
            about.push(format!("{n} {word}"));
        }
    }
    section(ui, "Last 30 minutes", &about.join(", "), |ui| {
        let size = vec2(ui.available_width(), 52.0);
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        graph(ui, snap, rect.shrink2(vec2(theme::PAD, 8.0)));
        let c = snap.cache;
        let rate = hit_rate(c).map_or(String::new(), |r| format!(" Hit rate {r} %."));
        let help = format!(
            "Since Slipway started: {} answered from an earlier run, {} joined the same run.{rate}",
            c.hits, c.joined
        );
        let saved = (c.hits + c.joined).to_string();
        theme::value_row(ui, "Test runs saved", &help, &saved);
        for (minutes, message) in &snap.guard_log {
            theme::value_row(ui, message, "", &super::hhmm(*minutes));
        }
    });
}

fn graph(ui: &Ui, snap: &Snapshot, rect: Rect) {
    let p = theme::palette(ui);
    let x = |t: f64| {
        let age = ((snap.now - t) / RIBBON_SECS).clamp(0.0, 1.0) as f32;
        rect.right() - age * rect.width()
    };
    let what = "The line is the load of the PC, a block is a finished job, a mark is where a running job started.";
    ui.interact(rect, Id::NULL.with("half-hour"), Sense::hover())
        .on_hover_text(what);
    let painter = ui.painter();
    painter.hline(rect.x_range(), rect.bottom(), Stroke::new(1.0, p.line));
    let step = (snap.points.len() / (rect.width().max(2.0) as usize / 2)).max(1);
    let load = snap.points.iter().step_by(step).map(|point| {
        let height = rect.height() * (point.cpu / 100.0).clamp(0.0, 1.0);
        pos2(x(point.t), rect.bottom() - height)
    });
    painter.add(Shape::line(load.collect(), Stroke::new(1.0, p.mut_)));
    for (i, d) in snap.ribbon.iter().enumerate() {
        let (height, color) = block(p, d.outcome);
        let (left, right) = (x(d.start), x(d.end));
        let top = pos2(left.min(right - 3.0), rect.bottom() - height);
        let r = Rect::from_min_max(top, pos2(right, rect.bottom()));
        painter.rect_filled(r, 1.0, color);
        let Some(job) = d.job.as_deref() else {
            continue;
        };
        let response = ui.interact(r, Id::NULL.with(("done", i)), Sense::hover());
        if response.hovered() {
            let named = crate::naming::name(&job.into());
            let words = result(d, job, named.cat).0;
            let who = snap.projects.label(&job.cwd, &job.requester);
            response.on_hover_text(format!("{}, {who}: {words}", named.name));
        }
    }
    for r in &snap.running {
        let stroke = Stroke::new(1.0, cat_colors(p, r.named.cat)[0]);
        painter.vline(x(snap.now - r.elapsed), rect.y_range(), stroke);
    }
}

/// Percent of the questions answered without a run; None before the first one.
pub(super) fn hit_rate(c: crate::state::CacheStats) -> Option<u32> {
    let answered = c.hits + c.joined;
    (answered * 100).checked_div(answered + c.misses)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wait_reason_reads_in_a_few_words() {
        for (why, short) in [
            ("Needs 2 free cores; 0.8 are free.", "Waits for free cores"),
            (
                "Needs 3.0 GB of RAM above the 2.0 GB reserve; 2.8 GB is free for it.",
                "Waits for free memory",
            ),
            ("Waits behind 1 job(s) ahead in the queue.", "Behind 1 job"),
            (
                "Waits behind 12 job(s) ahead in the queue.",
                "Behind 12 jobs",
            ),
            (
                "Waits for memory: needs 4.8 GB, 3.2 GB is free.",
                "Waits for free memory",
            ),
            (
                "Waits for room: 36 workers run and this run needs 12; 45 is the most.",
                "Waits for running jobs",
            ),
            ("The queue is paused.", "Waits until you resume"),
            (
                "CPU is at 97 %; new jobs wait from 95 %.",
                "Waits for a calmer PC",
            ),
            (
                "Waits for the whole PC: 2 job(s) still run.",
                "Waits for the whole PC",
            ),
            (
                "Waits for Allow: you are using the PC.",
                "Waits for your answer",
            ),
            (
                "Waits for the gate to finish.",
                "Waits for the gate to finish",
            ),
            (
                "Waits for the graphics card: #4 (wA) holds it.",
                "Waits for the graphics card",
            ),
        ] {
            assert_eq!(plain_why(why), short);
        }
    }

    #[test]
    fn a_row_shows_progress_only_from_what_is_known() {
        let row = |usual| RunRow {
            elapsed: 60.0,
            expected_secs: usual,
            ..Default::default()
        };
        let files = |done, expected| JobProgress {
            done,
            expected,
            ..Default::default()
        };
        let f = far(&row(None), None);
        assert_eq!((f.share, &*f.big, &*f.small), (None, "", ""));
        assert_eq!(f.left, None, "no usual time: no fill and nothing left");

        let f = far(&row(Some(240.0)), None);
        assert_eq!((f.share, f.guess), (Some(0.25), true));
        assert_eq!((&*f.big, &*f.small), ("about 3 min", "left"));
        let f = far(&row(Some(50.0)), None);
        assert_eq!((f.share, &*f.big), (Some(0.97), "longer than"));
        assert_eq!(f.small, "usual 0:50");

        let f = far(&row(None), Some(&files(10, Some(20))));
        assert_eq!((f.share, f.guess), (Some(0.5), false));
        assert_eq!((&*f.big, &*f.small), ("10 of 20", "files"));
        assert_eq!(f.left.as_deref(), Some("about 1 min left"));
        let f = far(&row(None), Some(&files(10, None)));
        assert_eq!((f.share, &*f.big, f.left), (None, "10", None));
        // More files than expected: the expectation was another run's.
        let f = far(&row(None), Some(&files(30, Some(20))));
        assert_eq!((f.share, &*f.big), (None, "30"));

        let mut lane = row(Some(100.0));
        lane.phase = Some("lane-wait".into());
        let f = far(&lane, None);
        assert_eq!((f.share, &*f.big), (None, "Waits"));
    }
}
