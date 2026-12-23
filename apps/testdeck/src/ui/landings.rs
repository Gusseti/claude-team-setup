//! The groups Changes and Teams of the Jobs page: their plain words and their rows.
use super::theme::{self, cat_colors, line, put, Weight};
use super::{clock, plural, QueueRow, RunRow};
use crate::changes::{running, waiting, Change};
use crate::naming::Cat;
use crate::steps::{Step, Stop};
use egui::{pos2, vec2, Align2, Id, Rect, Role, Sense, Stroke, StrokeKind, Ui, WidgetInfo};
use std::collections::BTreeMap;

/// The row with the names of the steps, and a bar under a change.
const NAMES: f32 = 36.0;
const BAR: f32 = 8.0;

/// What stands after the name of the step, for a person who is no programmer. `turn`: the PR that has the turn to merge.
pub(super) fn words(c: &Change, turn: Option<u32>, run: &[RunRow], queue: &[QueueRow]) -> String {
    if let Some(stop) = &c.stop {
        return format!(" stopped: {}", stopped(stop));
    }
    let said = match c.step {
        Step::Check => check(c, run, queue),
        Step::Turn => match turn.filter(|pr| Some(*pr) != c.pr) {
            Some(pr) => format!("waits for #{pr}, which is landing"),
            None => "waits for its turn".into(),
        },
        Step::Merge => "has the turn and merges".into(),
        Step::Live => "merged, waits until it is live".into(),
        _ => c.note.clone(),
    };
    format!(": {said}")
}

fn stopped(stop: &Stop) -> &str {
    match &*stop.place {
        "live" => "merged, but it did not come live",
        "process" => "its process ended",
        "check" => "its check is red",
        "conflict" => "a conflict with the newest version",
        "merge guard" if stop.message.contains("did not answer") => "merge guard",
        "merge guard" | "issues" => "the review or a line in the PR text is missing",
        place => place,
    }
}

/// The check of a landing is the jobs of its worktree.
fn check(c: &Change, run: &[RunRow], queue: &[QueueRow]) -> String {
    let own = |requester: &str| !c.folder.is_empty() && requester == c.folder;
    if let Some(r) = run.iter().find(|r| own(&r.requester)) {
        return running(&r.named.name);
    }
    match queue.iter().find(|q| own(&q.requester)) {
        Some(q) => waiting(&q.named.name),
        None => "running".into(),
    }
}

/// How many are on the way, and how many stopped.
fn counts<'a>(changes: impl Iterator<Item = &'a Change>) -> (usize, usize) {
    changes.fold((0, 0), |(open, stopped), c| match c.stop {
        None => (open + 1, stopped),
        Some(_) => (open, stopped + 1),
    })
}

/// "2 on the way, 1 stopped".
fn count(changes: &[Change]) -> String {
    match counts(changes.iter()) {
        (open, 0) => format!("{open} on the way"),
        (0, stopped) => format!("{stopped} stopped"),
        (open, stopped) => format!("{open} on the way, {stopped} stopped"),
    }
}

/// "2 changes are landing, 1 stopped."; None without a landing.
pub(super) fn sentence(changes: &[Change]) -> Option<String> {
    let are = |n: usize| if n == 1 { "is" } else { "are" };
    let change = |n| plural(n, "change");
    match counts(changes.iter().filter(|c| c.landing())) {
        (0, 0) => None,
        (0, stopped) => Some(format!("{} stopped.", change(stopped))),
        (open, 0) => Some(format!("{} {} landing.", change(open), are(open))),
        (open, stopped) => Some(format!(
            "{} {} landing, {stopped} stopped.",
            change(open),
            are(open)
        )),
    }
}

/// How long ago it stopped.
fn ago(secs: f64) -> String {
    let minutes = (secs.max(0.0) / 60.0) as u64;
    match minutes {
        0 => "under 1 min ago".into(),
        1..=59 => format!("{minutes} min ago"),
        _ => format!("{} h {} min ago", minutes / 60, minutes % 60),
    }
}

/// The group of the changes; `list` is in the order of the page.
pub(super) fn show(
    ui: &mut Ui,
    list: &[Change],
    turn: Option<u32>,
    now: f64,
    run: &[RunRow],
    queue: &[QueueRow],
) {
    theme::title(ui, "Changes", &count(list));
    theme::boxed(ui, |ui| {
        names(ui);
        for c in list {
            row(ui, c, &words(c, turn, run, queue), now);
        }
    });
    ui.add_space(14.0);
}

/// The place of each step across a row.
fn columns(rect: Rect) -> impl Iterator<Item = (Step, Rect)> {
    let gap = 4.0;
    let steps = Step::ALL.len() as f32;
    let width = (rect.width() - 2.0 * theme::PAD - (steps - 1.0) * gap) / steps;
    Step::ALL.into_iter().enumerate().map(move |(i, step)| {
        let x = rect.left() + theme::PAD + i as f32 * (width + gap);
        let at = Rect::from_min_size(pos2(x, rect.top()), vec2(width, rect.height()));
        (step, at)
    })
}

fn names(ui: &mut Ui) {
    let p = theme::palette(ui);
    let size = vec2(ui.available_width(), NAMES);
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    for (step, at) in columns(rect) {
        let word = line(ui, step.word(), 14.0, Weight::Regular, p.mut_, at.width());
        put(ui, at.center(), Align2::CENTER_CENTER, word);
    }
}

fn row(ui: &mut Ui, c: &Change, said: &str, now: f64) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let room = width - 2.0 * theme::PAD;
    let time = match &c.stop {
        Some(stop) => ago(now - stop.at),
        None => clock(now - c.since),
    };
    let time = line(ui, &time, 15.0, Weight::Regular, p.mut_, room * 0.4);
    let left = room - time.size().x - 14.0;
    let team = line(ui, &c.team, 15.0, Weight::Regular, p.mut_, left * 0.4);
    let name = match c.pr {
        Some(pr) => format!("#{pr} {}", c.title),
        None => c.title.clone(),
    };
    let most = left - team.size().x - 8.0;
    let title = line(ui, &name, 15.0, Weight::Semi, p.ink, most);
    let (weight, step, ink) = match c.stop {
        Some(_) => (Weight::Semi, p.late, p.late),
        None => (Weight::Regular, p.ink, p.mut_),
    };
    let parts = [
        (c.step.word(), 15.0, Weight::Semi, step),
        (said, 15.0, weight, ink),
    ];
    let words = theme::layout(ui, &parts, room, 3);
    let height = 11.0 + title.size().y + 2.0 + words.size().y + 8.0 + BAR + 13.0;
    let (rect, r) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
    theme::divider(ui, rect);
    let start = rect.min + vec2(theme::PAD, 11.0);
    let after = vec2(title.size().x + 8.0, 0.0);
    let under = vec2(0.0, title.size().y + 2.0);
    let end = pos2(rect.right() - theme::PAD, start.y);
    put(ui, start, Align2::LEFT_TOP, title);
    put(ui, start + after, Align2::LEFT_TOP, team);
    put(ui, end, Align2::RIGHT_TOP, time);
    put(ui, start + under, Align2::LEFT_TOP, words);
    // What is done in green, where it is now in blue or, stopped, in red.
    for (step, mut at) in columns(rect) {
        at.max.y = rect.bottom() - 13.0;
        at.min.y = at.max.y - BAR;
        let color = match (step.cmp(&c.step), &c.stop) {
            (std::cmp::Ordering::Less, _) => p.btn,
            (std::cmp::Ordering::Greater, _) => p.line,
            (std::cmp::Ordering::Equal, Some(_)) => p.late,
            (std::cmp::Ordering::Equal, None) => p.checks[0],
        };
        ui.painter().rect_filled(at, BAR / 2.0, color);
    }
    let said = format!("{name}, {}, {}{said}", c.team, c.step.word());
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, &said));
    if let Some(stop) = &c.stop {
        r.on_hover_text(&stop.message);
    }
}

/// A team that has a running or waiting job, or a change, or was started just now.
#[derive(Debug, Default)]
pub(super) struct Team {
    pub name: String,
    /// What runs and waits, by category: "2 tests run".
    pub jobs: Vec<(Cat, String)>,
    pub changes: usize,
    /// How many of its changes are stopped.
    pub stopped: usize,
    /// It shows nothing else yet: when it was started.
    pub reading: Option<f64>,
}

/// By name; jobs without a team are left out. `reading` holds only teams without a job and a change.
pub(super) fn teams(
    running: &[RunRow],
    queue: &[QueueRow],
    changes: &[Change],
    reading: &[(String, f64)],
) -> Vec<Team> {
    /// Running and waiting jobs per category, then the changes.
    #[derive(Default)]
    struct Count {
        jobs: [[usize; 2]; Cat::ALL.len()],
        changes: usize,
        stopped: usize,
        reading: Option<f64>,
    }
    let mut teams: BTreeMap<&str, Count> = BTreeMap::new();
    for r in running {
        teams.entry(&r.team).or_default().jobs[r.named.cat as usize][0] += 1;
    }
    for q in queue {
        teams.entry(&q.team).or_default().jobs[q.named.cat as usize][1] += 1;
    }
    for c in changes {
        let team = teams.entry(&c.team).or_default();
        team.changes += 1;
        team.stopped += usize::from(c.stop.is_some());
    }
    for (team, since) in reading {
        teams.entry(team).or_default().reading = Some(*since);
    }
    teams.remove("");
    teams
        .into_iter()
        .map(|(name, count)| Team {
            name: name.into(),
            jobs: Cat::ALL
                .into_iter()
                .flat_map(|cat| {
                    let [run, wait] = count.jobs[cat as usize];
                    [(run, "runs", "run"), (wait, "waits", "wait")]
                        .into_iter()
                        .filter(|(n, ..)| *n > 0)
                        .map(move |(n, one, many)| {
                            let verb = if n == 1 { one } else { many };
                            (cat, format!("{} {verb}", plural(n, noun(cat))))
                        })
                })
                .collect(),
            changes: count.changes,
            stopped: count.stopped,
            reading: count.reading,
        })
        .collect()
}

fn noun(cat: Cat) -> &'static str {
    match cat {
        Cat::Tests => "test",
        Cat::Checks => "check",
        Cat::Builds => "build",
        Cat::Browser => "browser check",
        Cat::Scripts => "script",
        Cat::Gate => "release gate",
    }
}

/// The group of the teams. A press on a team picks it, a second press lets it go.
pub(super) fn show_teams(ui: &mut Ui, teams: &[Team], now: f64, picked: &mut Option<String>) {
    theme::title(ui, "Teams", &format!("{} at work", teams.len()));
    theme::boxed(ui, |ui| {
        let on = |i: usize| picked.as_deref() == Some(&*teams[i].name);
        let mut pressed = None;
        for (i, team) in teams.iter().enumerate() {
            let after_picked = i > 0 && on(i - 1);
            let corners = theme::corners(i == 0, i + 1 == teams.len());
            let line_above = i > 0 && !after_picked;
            if team_row(ui, team, now, on(i), corners, line_above) {
                pressed = Some(i);
            }
        }
        if let Some(i) = pressed {
            *picked = (!on(i)).then(|| teams[i].name.clone());
            ui.ctx().request_repaint();
        }
    });
    ui.add_space(14.0);
}

/// Name and changes, how many stopped, then what runs and waits, wrapped. True when pressed.
fn team_row(
    ui: &mut Ui,
    team: &Team,
    now: f64,
    picked: bool,
    corners: egui::CornerRadius,
    line_above: bool,
) -> bool {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let room = width - 2.0 * theme::PAD;
    let side = match (team.changes, team.reading) {
        (0, None) => None,
        (0, Some(since)) => Some(clock(now - since)),
        (n, _) => Some(plural(n, "change")),
    };
    let side = side.map(|words| line(ui, &words, 15.0, Weight::Regular, p.mut_, room));
    let taken = side.as_ref().map_or(0.0, |g| g.size().x + 10.0);
    let note = match (team.stopped, team.reading) {
        (0, None) => None,
        (0, _) => {
            let words = "Reading the issues, no change yet";
            Some((words.to_string(), Weight::Regular, p.mut_))
        }
        (n, _) => Some((format!("{n} stopped"), Weight::Semi, p.late)),
    };
    let note = note.map(|(words, weight, ink)| line(ui, &words, 15.0, weight, ink, room));
    let noted = if note.is_some() { 21.0 } else { 0.0 };
    let name = line(ui, &team.name, 15.0, Weight::Semi, p.ink, room - taken);
    // Where each square and its words go: beside the one before, else on a new line.
    let (mut x, mut y) = (0.0, noted);
    let jobs: Vec<_> = team
        .jobs
        .iter()
        .map(|(cat, words)| {
            let words = line(ui, words, 15.0, Weight::Regular, p.mut_, room - 19.0);
            let wide = 19.0 + words.size().x;
            if x > 0.0 && x + wide > room {
                (x, y) = (0.0, y + 21.0);
            }
            let at = vec2(x, y);
            x += wide + 16.0;
            (at, cat_colors(p, *cat)[0], words)
        })
        .collect();
    let bare = jobs.is_empty() && note.is_none();
    let below = match jobs.is_empty() {
        true if bare => 0.0,
        true => noted + 3.0,
        false => y + 24.0,
    };
    let height = (22.0 + name.size().y + below).max(theme::PRESS);
    let (rect, _) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
    let r = ui.interact(rect, Id::NULL.with(("team", &team.name)), Sense::click());
    let said = [&*team.name]
        .into_iter()
        .chain(team.jobs.iter().map(|j| &*j.1))
        .chain(note.as_ref().map(|g| g.text()))
        .chain(side.as_ref().map(|g| g.text()))
        .collect::<Vec<_>>()
        .join(", ");
    r.widget_info(|| WidgetInfo::selected(Role::Button, true, picked, &said));
    if r.hovered() && !picked {
        ui.painter().rect_filled(rect, corners, p.hover);
    }
    if picked {
        let stroke = Stroke::new(2.0, p.ink);
        ui.painter()
            .rect_stroke(rect, theme::BOX_RADIUS, stroke, StrokeKind::Inside);
    } else if line_above {
        theme::divider(ui, rect);
    }
    theme::focus_ring(ui, &r, theme::BOX_RADIUS);
    let left = rect.left() + theme::PAD;
    let top = match bare {
        true => rect.center().y - name.size().y / 2.0,
        false => rect.top() + 11.0,
    };
    let under = top + name.size().y + 3.0;
    put(ui, pos2(left, top), Align2::LEFT_TOP, name);
    if let Some(side) = side {
        let end = pos2(rect.right() - theme::PAD, top);
        put(ui, end, Align2::RIGHT_TOP, side);
    }
    if let Some(note) = note {
        put(ui, pos2(left, under), Align2::LEFT_TOP, note);
    }
    for (at, color, words) in jobs {
        let start = pos2(left, under) + at;
        theme::swatch(ui, start + vec2(6.0, words.size().y / 2.0), color);
        put(ui, start + vec2(19.0, 0.0), Align2::LEFT_TOP, words);
    }
    r.clicked()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::naming::Named;
    use serde_json::json;

    /// The landing of `pr` as its report leaves it.
    fn landing(pr: u32, folder: &str, step: &str, place: &str, message: &str) -> Change {
        let body = json!({"pr": pr, "win_pid": pr, "title": "A change", "folder": folder,
            "step": step, "place": place, "message": message});
        let mut list = crate::steps::Landings::default();
        let body = serde_json::from_value(body).unwrap();
        list.report(body, 0.0, &|_| None, &|_| true);
        let nothing = |_: &str| crate::changes::Job::Nothing;
        let changes = crate::changes::Changes::default();
        changes.list(&list.list(), &nothing, 0.0, 0.0).remove(0)
    }

    fn named(name: &str, cat: Cat) -> Named {
        Named {
            name: name.into(),
            cat,
        }
    }

    fn run(who: &str, team: &str, name: &str, cat: Cat) -> RunRow {
        RunRow {
            requester: who.into(),
            team: team.into(),
            named: named(name, cat),
            ..Default::default()
        }
    }

    fn wait(who: &str, team: &str, name: &str, cat: Cat) -> QueueRow {
        QueueRow {
            requester: who.into(),
            team: team.into(),
            named: named(name, cat),
            ..Default::default()
        }
    }

    #[test]
    fn a_landing_says_where_it_is_in_plain_words() {
        let at = |step: &str| landing(5748, "wb1142-x", step, "", "");
        let running = [
            run("wb9-y", "B9", "Lint, client", Cat::Checks),
            run("wb1142-x", "B1142", "Types, tests", Cat::Checks),
        ];
        let queue = [wait("wb1142-x", "B1142", "Lint, client", Cat::Checks)];
        let words = |c: &Change, turn, run: &[RunRow], queue: &[QueueRow]| {
            format!("{}{}", c.step.word(), words(c, turn, run, queue))
        };
        let said = |c: &Change, turn| words(c, turn, &running, &queue);
        assert_eq!(said(&at("check"), None), "Check: running types");
        assert_eq!(
            words(&at("check"), None, &[], &queue),
            "Check: waiting to run lint"
        );
        assert_eq!(words(&at("check"), None, &[], &[]), "Check: running");
        assert_eq!(said(&at("turn"), None), "Turn: waits for its turn");
        assert_eq!(
            said(&at("turn"), Some(123)),
            "Turn: waits for #123, which is landing"
        );
        assert_eq!(said(&at("turn"), Some(5748)), "Turn: waits for its turn");
        assert_eq!(
            said(&at("merge"), Some(5748)),
            "Merge: has the turn and merges"
        );
        assert_eq!(
            said(&at("live"), None),
            "Live: merged, waits until it is live"
        );
        for (place, message, want) in [
            (
                "check",
                "the combined check did not pass",
                "Check stopped: its check is red",
            ),
            (
                "conflict",
                "origin/staging conflicts in a.txt",
                "Check stopped: a conflict with the newest version",
            ),
            (
                "merge guard",
                "REFUSE #5: no review verdict",
                "Check stopped: the review or a line in the PR text is missing",
            ),
            (
                "issues",
                "the body of PR #5 does not name #8",
                "Check stopped: the review or a line in the PR text is missing",
            ),
            (
                "merge guard",
                "it did not answer in two minutes",
                "Check stopped: merge guard",
            ),
            ("held files", "", "Check stopped: held files"),
            (
                "live",
                "",
                "Check stopped: merged, but it did not come live",
            ),
            (
                "process",
                "its process ended",
                "Check stopped: its process ended",
            ),
        ] {
            let l = landing(5, "wb1142-x", "stopped", place, message);
            assert_eq!(said(&l, None), want, "{place}: {message}");
        }
    }

    #[test]
    fn the_changes_are_counted_in_words() {
        let open = || landing(1, "a", "check", "", "");
        let stopped = || landing(2, "b", "stopped", "check", "");
        for (list, short, long) in [
            (vec![open()], "1 on the way", "1 change is landing."),
            (
                vec![stopped(), open(), open()],
                "2 on the way, 1 stopped",
                "2 changes are landing, 1 stopped.",
            ),
            (vec![stopped()], "1 stopped", "1 change stopped."),
            (
                vec![stopped(), stopped()],
                "2 stopped",
                "2 changes stopped.",
            ),
        ] {
            assert_eq!(count(&list), short);
            assert_eq!(sentence(&list).as_deref(), Some(long));
        }
        assert_eq!(sentence(&[]), None);
        let mut built = open();
        built.step = Step::Build;
        assert_eq!(sentence(&[built.clone()]), None, "it does not land yet");
        assert_eq!(count(&[built, open()]), "2 on the way");
        assert_eq!(ago(30.0), "under 1 min ago");
        assert_eq!(ago(250.0), "4 min ago");
        assert_eq!(ago(3900.0), "1 h 5 min ago");
    }

    #[test]
    fn a_team_row_says_what_runs_and_waits() {
        let running = [
            run("wb22-a", "B22", "Tests", Cat::Tests),
            run("wb22-a", "B22", "Tests", Cat::Tests),
            run("wb10-a", "B10", "Browser check, client", Cat::Browser),
            run("", "", "Tests", Cat::Tests),
        ];
        let queue = [
            wait("wb22-a", "B22", "Types", Cat::Checks),
            wait("wb22-a", "B22", "Tests", Cat::Tests),
            wait("main", "main", "Build", Cat::Builds),
            wait("main", "main", "Build", Cat::Builds),
        ];
        let landings = [
            landing(1, "wb22-a", "check", "", ""),
            landing(2, "wb30-a", "stopped", "check", ""),
            landing(3, "wb10-a", "turn", "", ""),
        ];
        let reading = [("B40".to_string(), 7.0)];
        let found = teams(&running, &queue, &landings, &reading);
        assert!(found
            .iter()
            .all(|t| (t.reading == Some(7.0)) == (t.name == "B40")));
        let rows: Vec<(String, Vec<String>, usize, usize)> = found
            .into_iter()
            .map(|t| {
                let jobs = t.jobs.into_iter().map(|j| j.1).collect();
                (t.name, jobs, t.changes, t.stopped)
            })
            .collect();
        let row = |name: &str, jobs: &[&str], landings, stopped| {
            let jobs: Vec<String> = jobs.iter().map(|j| j.to_string()).collect();
            (name.to_string(), jobs, landings, stopped)
        };
        assert_eq!(
            rows,
            [
                row("B10", &["1 browser check runs"], 1, 0),
                row(
                    "B22",
                    &["2 tests run", "1 test waits", "1 check waits"],
                    1,
                    0
                ),
                row("B30", &[], 1, 1),
                row("B40", &[], 0, 0),
                row("main", &["2 builds wait"], 0, 0),
            ]
        );
    }
}
