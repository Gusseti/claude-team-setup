//! The groups Landings and Teams of the Jobs page: their plain words and their rows.
use super::theme::{self, cat_colors, line, put, Weight};
use super::{clock, plural, QueueRow, RunRow};
use crate::naming::Cat;
use crate::steps::{Landing, Step, Stop};
use egui::{pos2, vec2, Align, Align2, Id, Rect, Role, Sense, Stroke, StrokeKind, Ui, WidgetInfo};
use std::collections::BTreeMap;

/// From this width of a landing's row the four steps stand beside the words; under it they stand below.
const BESIDE: f32 = 640.0;
const STEPS: f32 = 290.0;
/// The steps: a bar, then its word.
const STEPS_HIGH: f32 = 30.0;
/// Holds "under 1 min".
const TIME: f32 = 104.0;

/// Where a landing is, for a person who is no programmer. `turn`: the PR that has the turn to merge.
pub(super) fn words(
    l: &Landing,
    turn: Option<u32>,
    running: &[RunRow],
    queue: &[QueueRow],
) -> String {
    if let Some(stop) = &l.stop {
        return stopped(stop);
    }
    match l.step {
        Step::Check => check(l, running, queue),
        Step::Turn => match turn.filter(|pr| *pr != l.pr) {
            Some(pr) => format!("Waits for its turn, #{pr} is landing"),
            None => "Waits for its turn".into(),
        },
        Step::Merge => "Has the turn and merges".into(),
        Step::Live => "Merged. Waits until it is live".into(),
    }
}

fn stopped(stop: &Stop) -> String {
    let why = match &*stop.place {
        "live" => return "Merged, but it did not come live".into(),
        "process" => "its process ended",
        "check" => "its check is red",
        "conflict" => "a conflict with the newest version",
        "merge guard" if stop.message.contains("did not answer") => "merge guard",
        "merge guard" | "issues" => "the review or a line in the PR text is missing",
        place => place,
    };
    format!("Stopped: {why}")
}

/// The check of a landing is the jobs of its worktree.
fn check(l: &Landing, running: &[RunRow], queue: &[QueueRow]) -> String {
    let own = |requester: &str| !l.folder.is_empty() && requester == l.folder;
    if let Some(r) = running.iter().find(|r| own(&r.requester)) {
        return format!("Its check runs: {}", kind(&r.named.name));
    }
    match queue.iter().find(|q| own(&q.requester)) {
        Some(q) => format!("Its check waits: {}", kind(&q.named.name)),
        None => "Its check runs".into(),
    }
}

/// The kind of a job inside a sentence: "Types, tests" reads "types".
fn kind(name: &str) -> String {
    let head = name.split(',').next().unwrap_or(name);
    let mut rest = head.chars();
    match (rest.next(), rest.clone().next()) {
        (Some(first), Some(second)) if second.is_lowercase() => {
            first.to_lowercase().chain(rest).collect()
        }
        _ => head.into(),
    }
}

/// How many are on the way, and how many stopped.
fn counts(landings: &[Landing]) -> (usize, usize) {
    let stopped = landings.iter().filter(|l| l.stop.is_some()).count();
    (landings.len() - stopped, stopped)
}

/// "2 on the way, 1 stopped".
pub(super) fn count(landings: &[Landing]) -> String {
    match counts(landings) {
        (open, 0) => format!("{open} on the way"),
        (0, stopped) => format!("{stopped} stopped"),
        (open, stopped) => format!("{open} on the way, {stopped} stopped"),
    }
}

/// "2 changes are landing, 1 stopped."; None without a landing.
pub(super) fn sentence(landings: &[Landing]) -> Option<String> {
    let are = |n: usize| if n == 1 { "is" } else { "are" };
    let change = |n| plural(n, "change");
    match counts(landings) {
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
        0 => "under 1 min".into(),
        1..=59 => format!("{minutes} min"),
        _ => format!("{} h {} min", minutes / 60, minutes % 60),
    }
}

/// The group of the landings; `list` is in the order of the page.
pub(super) fn show(
    ui: &mut Ui,
    list: &[Landing],
    turn: Option<u32>,
    now: f64,
    running: &[RunRow],
    queue: &[QueueRow],
) {
    theme::title(ui, "Landings", &count(list));
    theme::boxed(ui, |ui| {
        for (i, l) in list.iter().enumerate() {
            row(ui, l, &words(l, turn, running, queue), now, i == 0);
        }
    });
    ui.add_space(14.0);
}

fn row(ui: &mut Ui, l: &Landing, said: &str, now: f64, first: bool) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let beside = width >= BESIDE;
    let steps = if beside { STEPS + 14.0 } else { 0.0 };
    let room = width - 2.0 * theme::PAD - TIME - 14.0 - steps;
    let team = line(ui, &l.team, 15.0, Weight::Regular, p.mut_, room * 0.4);
    let name = format!("#{} {}", l.pr, l.title);
    let name = line(
        ui,
        &name,
        15.0,
        Weight::Semi,
        p.ink,
        room - team.size().x - 8.0,
    );
    let (weight, ink) = match l.stop {
        Some(_) => (Weight::Semi, p.late),
        None => (Weight::Regular, p.mut_),
    };
    let words = theme::layout(ui, &[(said, 15.0, weight, ink)], room, 3);
    let text = name.size().y + 2.0 + words.size().y;
    let below = if beside { 0.0 } else { STEPS_HIGH + 8.0 };
    let height = (text + below + 22.0).max(64.0);
    let (rect, r) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
    if !first {
        theme::divider(ui, rect);
    }
    let (left, right) = (rect.left() + theme::PAD, rect.right() - theme::PAD);
    let top = match beside {
        true => rect.center().y - text / 2.0,
        false => rect.top() + 11.0,
    };
    let after = name.size().x + 8.0;
    let under = top + name.size().y + 2.0;
    put(ui, pos2(left, top), Align2::LEFT_TOP, name);
    put(ui, pos2(left + after, top), Align2::LEFT_TOP, team);
    put(ui, pos2(left, under), Align2::LEFT_TOP, words);
    let middle = top + text / 2.0;
    let (time, small) = match &l.stop {
        Some(stop) => (ago(now - stop.at), "ago"),
        None => (clock(now - l.since), "so far"),
    };
    let (time, small) = ((&*time, p.ink), (small, p.mut_));
    theme::two_lines(ui, right, middle, Align::Max, TIME, time, small);
    let at = match beside {
        true => Rect::from_min_size(
            pos2(
                right - TIME - 14.0 - STEPS,
                rect.center().y - STEPS_HIGH / 2.0,
            ),
            vec2(STEPS, STEPS_HIGH),
        ),
        false => Rect::from_min_size(
            pos2(left, rect.bottom() - 11.0 - STEPS_HIGH),
            vec2(right - left, STEPS_HIGH),
        ),
    };
    bars(ui, l, at);
    let said = format!("#{} {}, {}, {said}", l.pr, l.title, l.team);
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, &said));
    if let Some(stop) = &l.stop {
        r.on_hover_text(&stop.message);
    }
}

/// Check, Turn, Merge, Live: what is done in green, where it is now in blue or, stopped, in red.
fn bars(ui: &Ui, l: &Landing, at: Rect) {
    let p = theme::palette(ui);
    let width = (at.width() - 3.0 * 4.0) / 4.0;
    for (i, step) in Step::ALL.into_iter().enumerate() {
        let x = at.left() + i as f32 * (width + 4.0);
        let (color, weight, ink) = match (step.cmp(&l.step), &l.stop) {
            (std::cmp::Ordering::Less, _) => (p.btn, Weight::Regular, p.mut_),
            (std::cmp::Ordering::Greater, _) => (p.line, Weight::Regular, p.mut_),
            (std::cmp::Ordering::Equal, Some(_)) => (p.late, Weight::Semi, p.late),
            (std::cmp::Ordering::Equal, None) => (p.checks[0], Weight::Semi, p.ink),
        };
        let bar = Rect::from_min_size(pos2(x, at.top()), vec2(width, 6.0));
        ui.painter().rect_filled(bar, 3.0, color);
        let word = line(ui, step.word(), 14.0, weight, ink, width);
        put(ui, pos2(x, at.top() + 10.0), Align2::LEFT_TOP, word);
    }
}

/// A team that has a running or waiting job, or a landing.
#[derive(Debug, Default)]
pub(super) struct Team {
    pub name: String,
    /// What runs and waits, by category: "2 tests run".
    pub jobs: Vec<(Cat, String)>,
    pub landings: usize,
    /// One of its landings is stopped.
    pub stopped: bool,
}

/// By name; jobs without a team are left out.
pub(super) fn teams(running: &[RunRow], queue: &[QueueRow], landings: &[Landing]) -> Vec<Team> {
    /// Running and waiting jobs per category, then the landings.
    #[derive(Default)]
    struct Count {
        jobs: [[usize; 2]; Cat::ALL.len()],
        landings: usize,
        stopped: bool,
    }
    let mut teams: BTreeMap<&str, Count> = BTreeMap::new();
    for r in running {
        teams.entry(&r.team).or_default().jobs[r.named.cat as usize][0] += 1;
    }
    for q in queue {
        teams.entry(&q.team).or_default().jobs[q.named.cat as usize][1] += 1;
    }
    for l in landings {
        let team = teams.entry(&l.team).or_default();
        team.landings += 1;
        team.stopped |= l.stop.is_some();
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
            landings: count.landings,
            stopped: count.stopped,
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
pub(super) fn show_teams(ui: &mut Ui, teams: &[Team], picked: &mut Option<String>) {
    theme::title(ui, "Teams", &format!("{} at work", teams.len()));
    theme::boxed(ui, |ui| {
        let on = |i: usize| picked.as_deref() == Some(&*teams[i].name);
        let mut pressed = None;
        for (i, team) in teams.iter().enumerate() {
            let after_picked = i > 0 && on(i - 1);
            let corners = theme::corners(i == 0, i + 1 == teams.len());
            let line_above = i > 0 && !after_picked;
            if team_row(ui, team, on(i), corners, line_above) {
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

/// Name and landings, then what runs and waits, wrapped. True when pressed.
fn team_row(
    ui: &mut Ui,
    team: &Team,
    picked: bool,
    corners: egui::CornerRadius,
    line_above: bool,
) -> bool {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let room = width - 2.0 * theme::PAD;
    let landing = match (team.stopped, team.landings) {
        (true, _) => Some(("landing stopped".to_string(), Weight::Semi, p.late)),
        (_, 0) => None,
        (_, n) => Some((plural(n, "landing"), Weight::Regular, p.mut_)),
    };
    let landing = landing.map(|(words, weight, ink)| line(ui, &words, 15.0, weight, ink, room));
    let taken = landing.as_ref().map_or(0.0, |g| g.size().x + 10.0);
    let name = line(ui, &team.name, 15.0, Weight::Semi, p.ink, room - taken);
    // Where each square and its words go: beside the one before, else on a new line.
    let (mut x, mut y) = (0.0, 0.0);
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
    let below = if jobs.is_empty() { 0.0 } else { y + 24.0 };
    let height = (22.0 + name.size().y + below).max(theme::PRESS);
    let (rect, _) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
    let r = ui.interact(rect, Id::NULL.with(("team", &team.name)), Sense::click());
    let said = [&*team.name]
        .into_iter()
        .chain(team.jobs.iter().map(|j| &*j.1))
        .chain(landing.as_ref().map(|g| g.text()))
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
    let top = match jobs.is_empty() {
        true => rect.center().y - name.size().y / 2.0,
        false => rect.top() + 11.0,
    };
    let under = top + name.size().y + 3.0;
    put(ui, pos2(left, top), Align2::LEFT_TOP, name);
    if let Some(landing) = landing {
        put(
            ui,
            pos2(rect.right() - theme::PAD, top),
            Align2::RIGHT_TOP,
            landing,
        );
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
    fn landing(pr: u32, folder: &str, step: &str, place: &str, message: &str) -> Landing {
        let body = json!({"pr": pr, "win_pid": pr, "title": "A change", "folder": folder,
            "step": step, "place": place, "message": message});
        let mut list = crate::steps::Landings::default();
        let body = serde_json::from_value(body).unwrap();
        list.report(body, 0.0, &|_| None, &|_| true);
        list.list().remove(0)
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
        let said = |l: &Landing, turn| words(l, turn, &running, &queue);
        assert_eq!(said(&at("check"), None), "Its check runs: types");
        assert_eq!(
            words(&at("check"), None, &[], &queue),
            "Its check waits: lint"
        );
        assert_eq!(words(&at("check"), None, &[], &[]), "Its check runs");
        assert_eq!(said(&at("turn"), None), "Waits for its turn");
        assert_eq!(
            said(&at("turn"), Some(123)),
            "Waits for its turn, #123 is landing"
        );
        assert_eq!(said(&at("turn"), Some(5748)), "Waits for its turn");
        assert_eq!(said(&at("merge"), Some(5748)), "Has the turn and merges");
        assert_eq!(said(&at("live"), None), "Merged. Waits until it is live");
        for (place, message, want) in [
            (
                "check",
                "the combined check did not pass",
                "Stopped: its check is red",
            ),
            (
                "conflict",
                "origin/staging conflicts in a.txt",
                "Stopped: a conflict with the newest version",
            ),
            (
                "merge guard",
                "REFUSE #5: no review verdict",
                "Stopped: the review or a line in the PR text is missing",
            ),
            (
                "issues",
                "the body of PR #5 does not name #8",
                "Stopped: the review or a line in the PR text is missing",
            ),
            (
                "merge guard",
                "it did not answer in two minutes",
                "Stopped: merge guard",
            ),
            ("held files", "", "Stopped: held files"),
            ("live", "", "Merged, but it did not come live"),
            ("process", "its process ended", "Stopped: its process ended"),
        ] {
            let l = landing(5, "wb1142-x", "stopped", place, message);
            assert_eq!(said(&l, None), want, "{place}: {message}");
        }
    }

    #[test]
    fn the_landings_are_counted_in_words() {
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
        assert_eq!(ago(30.0), "under 1 min");
        assert_eq!(ago(250.0), "4 min");
        assert_eq!(ago(3900.0), "1 h 5 min");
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
        let rows: Vec<(String, Vec<String>, usize, bool)> = teams(&running, &queue, &landings)
            .into_iter()
            .map(|t| {
                let jobs = t.jobs.into_iter().map(|j| j.1).collect();
                (t.name, jobs, t.landings, t.stopped)
            })
            .collect();
        let row = |name: &str, jobs: &[&str], landings, stopped| {
            let jobs: Vec<String> = jobs.iter().map(|j| j.to_string()).collect();
            (name.to_string(), jobs, landings, stopped)
        };
        assert_eq!(
            rows,
            [
                row("B10", &["1 browser check runs"], 1, false),
                row(
                    "B22",
                    &["2 tests run", "1 test waits", "1 check waits"],
                    1,
                    false
                ),
                row("B30", &[], 1, true),
                row("main", &["2 builds wait"], 0, false),
            ]
        );
    }
}
