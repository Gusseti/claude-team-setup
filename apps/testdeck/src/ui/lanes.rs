//! Databases: the test databases ("lanes" in the scripts) as the broker's poller sees them, with who uses each one and
//! Start or Stop (both through the gate's own lane script), what they cost the PC, and the recent lines of the lane log.
use super::theme::{self, cat_colors, line, put, Button, Weight};
use super::{clock, plural, size, Snapshot};
use crate::lanes::{Event, Lane, Status};
use crate::naming::Cat;
use crate::state::Shared;
use egui::{pos2, vec2, Align2, Rect, Sense, Ui};

#[derive(Default)]
pub(crate) struct State {
    /// Why the last click did nothing.
    error: Option<String>,
}

/// Bars of the CPU history; the 30 minutes of samples are averaged into them.
const HISTORY_BARS: usize = 40;

/// "Database 1" for lane A.
pub(super) fn database(lane: &str) -> String {
    match lane.as_bytes() {
        [c @ b'A'..=b'Z'] => format!("Database {}", c - b'A' + 1),
        _ => format!("Database {lane}"),
    }
}

/// Opens the log in notepad; a missing file is reported, as notepad would offer to create it.
fn open_log(log: &std::path::Path) -> Result<(), String> {
    if !log.is_file() {
        return Err(format!("No log file at {}", log.display()));
    }
    std::process::Command::new("notepad.exe")
        .arg(log)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not open the log: {e}"))
}

pub(crate) fn show(ui: &mut Ui, st: &mut State, snap: &Snapshot, shared: &Shared) {
    let p = theme::palette(ui);
    let lanes = &snap.lanes;
    super::page(ui, "databases", |ui| {
        let (title, about) = headline(snap);
        theme::head(ui, &title, &about, |_| {});
        ui.spacing_mut().item_spacing.y = 0.0;
        ui.add_space(22.0);
        for e in st.error.iter().chain(lanes.note.iter()) {
            theme::note(ui, e, p.late, e, "", false);
        }
        theme::group(ui, "Databases", "", |ui| {
            if lanes.lanes.is_empty() {
                let why = lanes.error.as_deref().unwrap_or("Looking for them.");
                theme::row(ui, "No test databases", why, 0.0, |_, _| {});
            }
            for (i, l) in lanes.lanes.iter().enumerate() {
                row(ui, st, l, i, snap, shared);
            }
            let mut config = snap.config.clone();
            let help = "When a job that needs one waits, so it can begin at once.";
            let on = &mut config.lane_prewarm;
            if theme::switch_row(ui, "Start a database early", help, on) {
                st.error = shared.set_config(config).err().map(|e| e.to_string());
            }
        });
        let shown = |l: &&Lane| l.log.is_some() || !l.cpu_history.is_empty();
        if lanes.lanes.iter().any(|l| shown(&l)) {
            let servers = || lanes.lanes.iter().filter_map(|l| l.mysqld.as_ref());
            let cores: f32 = servers().filter_map(|m| m.cores).sum();
            let ram: f32 = servers().map(|m| m.ram_mb).sum();
            let about = format!("together {cores:.1} cores and {} now", size(ram));
            theme::group(ui, "Last 30 minutes", &about, |ui| {
                for l in lanes.lanes.iter().filter(shown) {
                    load(ui, st, l);
                }
            });
        }
        if !lanes.events.is_empty() {
            theme::group(ui, "Earlier", "", |ui| {
                for e in &lanes.events {
                    theme::value_row(ui, &event_words(&e.text), "", &local_time(e));
                }
            });
        }
    });
}

fn headline(snap: &Snapshot) -> (String, String) {
    let l = &snap.lanes;
    if l.lanes.is_empty() {
        let about = "Jobs that need one run without them here.";
        return ("No test databases".into(), about.into());
    }
    let held = l.lanes.iter().filter(|l| l.status == Status::Held).count();
    let all = l.lanes.len();
    let is = if held == 1 || all == 1 { "is" } else { "are" };
    let quiet = match l.idle_min {
        0 => "keep running".to_string(),
        m => format!("stop after {}", plural(m as usize, "quiet minute")),
    };
    let wait = match l.waiting {
        0 => String::new(),
        1 => " 1 job waits for one.".into(),
        n => format!(" {n} jobs wait for one."),
    };
    (
        format!("{held} of {} {is} in use", plural(all, "test database")),
        format!("They start when a job needs one and {quiet}.{wait}"),
    )
}

/// What a database does now, and whether that is bad news.
fn state(l: &Lane) -> (String, bool) {
    let usual = l.usual_start_secs.map_or(String::new(), |s| {
        format!(", usually starts in {}", clock(s as f64))
    });
    match l.status {
        Status::Down => (format!("Off{usual}"), false),
        Status::Failed => ("Did not start".into(), true),
        Status::WrongServer => ("Another server answers here".into(), true),
        Status::Idle => {
            let stops = l.stops_in_secs;
            let stops = stops.map_or(String::new(), |s| {
                format!(", stops in {} min", s.div_ceil(60))
            });
            (format!("Ready{stops}"), false)
        }
        Status::Starting => {
            let job = l.started_for.as_ref();
            let job = job.map_or(String::new(), |j| format!(" for {j}"));
            let so_far = l.starting_secs;
            let so_far = so_far.map_or(String::new(), |s| format!(", {}", clock(s as f64)));
            (format!("Starting{job}{so_far}"), false)
        }
        Status::Held => {
            let Some(h) = &l.holder else {
                return ("In use".into(), false);
            };
            let who = match (&h.requester, h.ticket) {
                (Some(r), _) => r.clone(),
                (None, Some(t)) => format!("ticket {t}"),
                _ if h.pid.is_empty() => "a run that is starting".into(),
                _ => format!("process {}", h.pid),
            };
            let age = h.age_secs;
            let age = age.map_or(String::new(), |a| format!(" for {}", clock(a as f64)));
            (format!("In use by {who}{age}"), false)
        }
    }
}

/// The line under a database's name: its ports, its job, and what it uses.
fn about(l: &Lane, snap: &Snapshot) -> String {
    let mut parts = vec![format!("MySQL {}, Redis {}", l.mysql_port, l.redis_port)];
    if let Some(h) = &l.holder {
        // The job's own name when the broker knows the ticket, else the command the lock holder recorded.
        let job = snap.running.iter().find(|r| Some(r.ticket) == h.ticket);
        match job {
            Some(r) => parts.push(format!("{}, ticket {}", r.named.name, r.ticket)),
            None if h.cmd.is_empty() => {}
            None => parts.push(crate::naming::shown_command(&h.cmd)),
        }
    }
    if let Some(m) = &l.mysqld {
        let cores = m.cores.map_or(String::new(), |c| format!("{c:.1} cores, "));
        let up = clock(m.up_secs as f64);
        parts.push(format!("{cores}{}, up for {up}", size(m.ram_mb)));
    }
    if let (Status::Idle, Some(used)) = (l.status, l.used_unix) {
        let ago = (snap.now_unix - used as f64).max(0.0);
        parts.push(format!("last used {} ago", clock(ago)));
    }
    // Said in words too: a button that does not work alone does not tell why.
    if let (Status::Idle, Some(why)) = (l.status, l.stop_refused) {
        parts.push(why.to_string());
    }
    parts.join(" \u{B7} ")
}

fn row(ui: &mut Ui, st: &mut State, l: &Lane, i: usize, snap: &Snapshot, shared: &Shared) {
    const BUTTON: f32 = 88.0;
    let p = theme::palette(ui);
    let (words, bad) = state(l);
    let (weight, ink) = match bad {
        true => (Weight::Semi, p.late),
        false => (Weight::Regular, p.mut_),
    };
    let room = ui.available_width() - 2.0 * theme::PAD - BUTTON - 10.0;
    let words = line(ui, &words, 15.0, weight, ink, room.min(340.0));
    let help = match &l.failure {
        Some(why) => (why.clone(), p.late),
        None => (about(l, snap), p.mut_),
    };
    let room = BUTTON + 10.0 + words.size().x;
    let name = database(l.name);
    theme::row_colored(ui, &name, (&help.0, help.1), room, |ui, _| {
        let up = matches!(l.status, Status::Idle | Status::Held);
        let can = if up {
            l.stop_refused.is_none()
        } else {
            l.can_start
        };
        let button = Button::new(if up { "Stop" } else { "Start" });
        let r = button.width(BUTTON).enabled(can).show(ui, ("lane", i, up));
        let r = match l.stop_refused.filter(|_| up) {
            Some(why) => r.on_hover_text(why),
            None => r,
        };
        if r.clicked() && up {
            st.error = None;
            shared.lanes.stop(i);
        } else if r.clicked() {
            st.error = shared.lanes.start(i, shared.now()).err();
        }
        ui.add(egui::Label::new(words));
    });
}

/// The CPU of a database over the last 30 minutes, with its log.
fn load(ui: &mut Ui, st: &mut State, l: &Lane) {
    const GRAPH: f32 = 180.0;
    const BUTTON: f32 = 104.0;
    let most = l.cpu_history.iter().copied().fold(0.0, f32::max);
    let help = match l.cpu_history.is_empty() {
        true => String::new(),
        false => format!("at most {most:.1} cores"),
    };
    theme::row(
        ui,
        &database(l.name),
        &help,
        GRAPH + BUTTON + 10.0,
        |ui, _| {
            match &l.log {
                Some(log) => {
                    let open = Button::new("Open log").width(BUTTON);
                    let open = open.show(ui, ("lane-log", l.name));
                    if open.on_hover_text(log.display().to_string()).clicked() {
                        st.error = open_log(log).err();
                    }
                }
                None => {
                    ui.allocate_exact_size(vec2(BUTTON, 1.0), Sense::hover());
                }
            }
            history(ui, &l.cpu_history, GRAPH);
        },
    );
}

/// Bars scaled to the largest sample, at least one core.
fn history(ui: &mut Ui, samples: &[f32], width: f32) {
    let p = theme::palette(ui);
    let (rect, _) = ui.allocate_exact_size(vec2(width, 32.0), Sense::hover());
    if samples.is_empty() {
        let none = line(ui, "not used", 14.0, Weight::Regular, p.mut_, width);
        put(ui, rect.right_center(), Align2::RIGHT_CENTER, none);
        return;
    }
    let peak = samples.iter().copied().fold(1.0, f32::max);
    let per_bar = samples.len().div_ceil(HISTORY_BARS);
    let step = rect.width() / HISTORY_BARS as f32;
    let color = cat_colors(p, Cat::Tests)[0];
    for (i, chunk) in samples.chunks(per_bar).enumerate() {
        let mean = chunk.iter().sum::<f32>() / chunk.len() as f32;
        let left = rect.left() + i as f32 * step;
        let top = rect.bottom() - (rect.height() * mean / peak).max(1.0);
        let bar = Rect::from_min_max(pos2(left, top), pos2(left + step - 1.0, rect.bottom()));
        ui.painter().rect_filled(bar, 0.0, color);
    }
}

/// A line of the lane log as the page says it: "Started Database 2 on demand".
fn event_words(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find("lane ") {
        let (before, after) = rest.split_at(i);
        out.push_str(before);
        let after = &after[5..];
        let letter = after.chars().next().filter(|c| ('A'..='D').contains(c));
        let alone = !after.chars().nth(1).is_some_and(char::is_alphanumeric);
        match letter.filter(|_| alone) {
            Some(c) => {
                out.push_str(&database(&c.to_string()));
                rest = &after[1..];
            }
            None => {
                out.push_str("lane ");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    let first = out.chars().next().map(|c| c.to_uppercase().to_string());
    first.map_or(String::new(), |f| {
        f + &out[out.chars().next().map_or(0, char::len_utf8)..]
    })
}

/// The time of a log line on the clock of this PC; the log is written in UTC.
fn local_time(e: &Event) -> String {
    let utc = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| (d.as_secs() / 60 % 1440) as u32);
    let ahead = crate::winproc::local_minutes() + 1440 - utc;
    in_zone(&e.time, ahead).unwrap_or_else(|| e.time.clone())
}

/// The "HH:MM" in `time` moved `ahead` minutes, within the day.
fn in_zone(time: &str, ahead: u32) -> Option<String> {
    let i = time.find(':')?;
    let hours: u32 = time.get(i.checked_sub(2)?..i)?.parse().ok()?;
    let minutes: u32 = time.get(i + 1..i + 3)?.parse().ok()?;
    Some(super::hhmm((hours * 60 + minutes + ahead) % 1440))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_log_is_reported_and_nothing_is_started() {
        let gone = std::env::temp_dir().join("testdeck-no-such-lane.log");
        let said = open_log(&gone).unwrap_err();
        assert!(said.starts_with("No log file at"), "{said}");
    }

    #[test]
    fn a_log_line_names_the_database_and_the_local_time() {
        for (log, page) in [
            ("started lane B on demand", "Started Database 2 on demand"),
            (
                "stopped lane D (MySQL :3311) after 15 min without a run",
                "Stopped Database 4 (MySQL :3311) after 15 min without a run",
            ),
            ("every lane is down", "Every lane is down"),
            ("no lane Any", "No lane Any"),
            ("", ""),
        ] {
            assert_eq!(event_words(log), page);
        }
        assert_eq!(in_zone("15:21", 60).as_deref(), Some("16:21"));
        assert_eq!(in_zone("23:50", 1440 + 120).as_deref(), Some("01:50"));
        assert_eq!(in_zone("00:10", 1440 - 60).as_deref(), Some("23:10"));
        assert_eq!(in_zone("soon", 60), None);
    }
}
