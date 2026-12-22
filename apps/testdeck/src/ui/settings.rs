//! Settings: groups of rows that change the config at once and save it to config.toml. Two columns, one in a narrow
//! window.
use super::theme::{self, Weight, PRESS};
use super::{ai, Snapshot};
use crate::config::{Config, Look, LOAD_LEVELS};
use crate::state::Shared;
use egui::{vec2, DragValue, Id, Ui};

/// From this width the groups stand in two columns.
const TWO: f32 = 820.0;
const GAP: f32 = 24.0;
/// The width a number and a list need at the right edge of a row.
const NUMBER: f32 = 90.0;
const LIST: f32 = 120.0;

#[derive(Default)]
pub(crate) struct State {
    /// An edit still being dragged: applied when the pointer is let go.
    pending: Option<Config>,
    /// The two gate window texts as typed; only a valid time reaches the config.
    night: [String; 2],
    /// Why the last change was not saved.
    error: Option<String>,
    lists: super::lists::State,
    pub(super) ai: ai::State,
    /// Whether Testdeck starts with Windows, read from the registry when the page opens.
    autostart: Option<bool>,
}

pub(crate) fn show(ui: &mut Ui, st: &mut State, snap: &Snapshot, shared: &Shared) {
    let mut d = st.pending.take().unwrap_or_else(|| snap.config.clone());
    super::page(ui, "settings", |ui| {
        let about = "Changes apply at once and are saved in config.toml.";
        theme::head(ui, "Settings", about, |_| {});
        ui.spacing_mut().item_spacing = vec2(GAP, 0.0);
        ui.add_space(22.0);
        if let Some(e) = &st.error {
            let color = theme::palette(ui).late;
            theme::note(ui, "settings-error", color, e, "", false);
        }
        if ui.available_width() < TWO {
            left(ui, st, &mut d, snap);
            right(ui, st, &mut d, snap, shared);
            return;
        }
        ui.columns(2, |columns| {
            left(&mut columns[0], st, &mut d, snap);
            right(&mut columns[1], st, &mut d, snap, shared);
        });
    });
    if d != snap.config {
        if ui.input(|i| i.pointer.any_down()) {
            st.pending = Some(d);
        } else {
            save(st, shared, d);
            ui.ctx().request_repaint();
        }
    }
}

fn save(st: &mut State, shared: &Shared, d: Config) {
    st.error = shared
        .set_config(d)
        .err()
        .map(|e| format!("Applied, but saving config.toml failed: {e:#}"));
}

/// Saves what the page still holds when it stops being drawn: a dragged value, or a text box that kept the focus.
pub(crate) fn leave(st: &mut State, shared: &Shared) {
    st.autostart = None;
    let pending = st.pending.take();
    if pending.is_none() && !st.lists.unsaved() {
        return;
    }
    let mut d = pending.unwrap_or_else(|| shared.lock().config.clone());
    st.lists.commit(&mut d.flaky_suites);
    save(st, shared, d);
}

fn left(ui: &mut Ui, st: &mut State, d: &mut Config, snap: &Snapshot) {
    theme::group(ui, "How hard tests may work", "", |ui| load(ui, d));
    theme::group(ui, "When you use the PC", "", |ui| pc_use(ui, d));
    theme::group(ui, "The app", "", |ui| app(ui, d, st));
    ai::show(ui, &mut st.ai, snap.script_seen);
}

fn right(ui: &mut Ui, st: &mut State, d: &mut Config, snap: &Snapshot, shared: &Shared) {
    theme::group(ui, "Release gates", "", |ui| gates(ui, d, &mut st.night));
    theme::group(ui, "Housekeeping", "", |ui| housekeeping(ui, d));
    theme::group(ui, "Safety", "", |ui| safety(ui, d));
    theme::group(ui, "Earlier results", "", |ui| cache(ui, d, snap));
    theme::group(ui, "Lists of tests", "", |ui| {
        super::lists::flaky(ui, &mut st.lists, &mut d.flaky_suites);
        super::lists::known_red(ui, &mut st.lists, shared);
    });
}

fn check(ui: &mut Ui, name: &str, help: &str, v: &mut bool) {
    theme::switch_row(ui, name, help, v);
}

/// A number: dragged or typed; a typed one counts when the entry is finished. It looks like text until the pointer is
/// on it.
fn number<T: egui::emath::Numeric>(
    ui: &mut Ui,
    name: &str,
    help: &str,
    v: &mut T,
    range: std::ops::RangeInclusive<T>,
    suffix: &str,
) {
    theme::row(ui, name, help, NUMBER, |ui, id| {
        drag(ui, id, v, range, suffix);
    });
}

fn drag<T: egui::emath::Numeric>(
    ui: &mut Ui,
    id: Id,
    v: &mut T,
    range: std::ops::RangeInclusive<T>,
    suffix: &str,
) {
    // Its text ends where the other values do; the ground under the pointer reaches past it.
    ui.add_space(-8.0);
    ui.scope(|ui| {
        let idle = &mut ui.visuals_mut().widgets.inactive;
        idle.weak_bg_fill = egui::Color32::TRANSPARENT;
        idle.bg_fill = egui::Color32::TRANSPARENT;
        ui.spacing_mut().button_padding.x = 8.0;
        ui.spacing_mut().interact_size = vec2(0.0, PRESS);
        let mut drag = DragValue::new(v)
            .range(range)
            .suffix(suffix)
            .clamp_existing_to_range(false)
            .update_while_editing(false);
        if !T::INTEGRAL {
            drag = drag.max_decimals(1);
        }
        ui.add(drag)
            .labelled_by(id)
            .on_hover_text("Drag it, or click and type");
    });
}

/// The test load presets: what `d` has now, and a list to pick another one from.
pub(crate) fn load_select(ui: &mut Ui, id: &str, d: &mut Config, width: f32) {
    let threads = crate::config::threads();
    let level = d.matching_load(threads);
    let shown = level.map_or("Custom", |l| LOAD_LEVELS[usize::from(l.min(3))]);
    let r = theme::select(ui, id, "Test load", shown, width, |ui| {
        for (l, name) in LOAD_LEVELS.iter().enumerate() {
            let l = l as u8;
            let mut preset = d.clone();
            preset.set_load(l, threads);
            let tip = format!(
                "{} cores kept for you, new jobs wait from {:.0} % CPU, {:.0} GB of memory kept free, at most {} \
                 workers per test run",
                preset.cores_reserved,
                preset.cpu_threshold,
                preset.ram_free_min_gb,
                preset.max_workers_per_job,
            );
            let pick = ui.selectable_label(level == Some(l), *name);
            if pick.on_hover_text(tip).clicked() {
                *d = preset;
            }
        }
    });
    r.on_hover_text("How much of this PC the tests may use");
}

fn load(ui: &mut Ui, d: &mut Config) {
    let threads = crate::config::threads();
    theme::row(ui, "Test load", "Sets the values below", LIST, |ui, _| {
        load_select(ui, "load-preset", d, 90.0);
    });
    let rest = threads.saturating_sub(d.cores_reserved);
    let help = format!("Tests may use the other {rest}.");
    let cores = &mut d.cores_reserved;
    number(ui, "Cores kept for you", &help, cores, 0..=64, "");
    let help = "New jobs wait while less than this would be left.";
    let ram = &mut d.ram_free_min_gb;
    number(ui, "Memory kept free", help, ram, 0.0..=128.0, " GB");
    let help = "For a run that names its own worker count, and a gate.";
    let ram = &mut d.ram_per_worker_gb;
    number(ui, "Memory per worker", help, ram, 0.1..=8.0, " GB");
    let help = "For a script that was never measured.";
    let ram = &mut d.ram_script_gb;
    number(ui, "Memory per script", help, ram, 0.1..=8.0, " GB");
    let help = "A run with a database and a build get at most 8.";
    let most = &mut d.max_workers_per_job;
    number(ui, "Workers per test run, at most", help, most, 1..=64, "");
    let help = "Of the whole PC, over 10 seconds.";
    let cpu = &mut d.cpu_threshold;
    number(
        ui,
        "New jobs wait from a CPU load of",
        help,
        cpu,
        5.0..=100.0,
        " %",
    );
}

fn pc_use(ui: &mut Ui, d: &mut Config) {
    let help = "From the keyboard and the mouse.";
    check(ui, "Notice it by itself", help, &mut d.auto_user_mode);
    let help = format!("Instead of {}. Running jobs keep theirs.", d.cores_reserved);
    let cores = &mut d.cores_reserved_user;
    number(ui, "Cores kept for you then", &help, cores, 0..=64, "");
    let help = "So long after the last key or mouse move.";
    let minutes = &mut d.idle_minutes;
    number(
        ui,
        "You count as away after",
        help,
        minutes,
        1..=240,
        " min",
    );
}

fn gates(ui: &mut Ui, d: &mut Config, night: &mut [String; 2]) {
    let help = "It starts when nothing else runs.";
    check(ui, "A gate takes the whole PC", help, &mut d.gate_exclusive);
    let help = "Before every job that waits.";
    check(ui, "A gate goes first", help, &mut d.gate_first);
    let help = "You can put it off for 30 minutes.";
    let ask = &mut d.gate_ask_in_user_mode;
    check(ui, "Ask me first when I use the PC", help, ask);
    let name = format!("Only between {} and {}", d.night_start, d.night_end);
    check(ui, &name, "", &mut d.night_window_enabled);
    let p = theme::palette(ui);
    let help = match night.iter().all(|t| t.is_empty() || valid_time(t)) {
        true => ("They may pass midnight.", p.mut_),
        false => ("Not a time. Write it as 22:00.", p.late),
    };
    theme::row_colored(ui, "Those hours", help, 150.0, |ui, _| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let times = [
            ("Gates until", &mut d.night_end),
            ("Gates from", &mut d.night_start),
        ];
        // Right to left: until, then from.
        for (i, (name, saved)) in times.into_iter().enumerate() {
            time(ui, name, &mut night[1 - i], saved);
        }
    });
}

/// A time field: `typed` follows the config while it has no focus, and reaches it once it is a time.
fn time(ui: &mut Ui, name: &str, typed: &mut String, saved: &mut String) {
    let id = Id::NULL.with(name);
    if !ui.memory(|m| m.has_focus(id)) {
        typed.clone_from(saved);
    }
    let p = theme::palette(ui);
    let color = if valid_time(typed) { p.ink } else { p.late };
    let edit = egui::TextEdit::singleline(typed)
        .id(id)
        .char_limit(5)
        .font(Weight::Semi.font(15.0))
        .margin(egui::Margin::symmetric(12, 10))
        .desired_width(70.0)
        .hint_text("HH:MM")
        .text_color(color);
    if ui.add(edit).on_hover_text(name).changed() && valid_time(typed) {
        saved.clone_from(typed);
    }
}

fn housekeeping(ui: &mut Ui, d: &mut Config) {
    let help = "30 seconds after it ended. Off: they show on Cleanup.";
    let name = "Stop what a finished job leaves behind";
    check(ui, name, help, &mut d.kill_leftovers);
    let help = "Run folders older than a day, every 30 minutes.";
    let clean = &mut d.disk_auto_clean_jt;
    check(ui, "Clean up old test folders", help, clean);
    let help = "The oldest unused cache goes first.";
    let name = "Keep the test caches small";
    check(ui, name, help, &mut d.disk_cache_cap_enabled);
    let cap = &mut d.disk_cache_cap_gb;
    number(ui, "Test caches, at most", "", cap, 1.0..=2000.0, " GB");
    let help = "Cleanup says so when they pass it.";
    let limit = &mut d.disk_limit_gb;
    number(
        ui,
        "All test folders, at most",
        help,
        limit,
        1.0..=2000.0,
        " GB",
    );
}

fn safety(ui: &mut Ui, d: &mut Config) {
    let help = "Without work or new output.";
    let minutes = &mut d.stall_minutes;
    number(
        ui,
        "Mark a job as stuck after",
        help,
        minutes,
        1..=240,
        " min",
    );
    let help = "It goes back to the front of the queue.";
    let name = "Stop the newest job when free memory is under";
    number(ui, name, help, &mut d.ram_kill_free_gb, 0.0..=128.0, " GB");
    let help = "Its script stopped answering. What it left still counts as load.";
    let name = "Give up a silent job after";
    let secs = &mut d.heartbeat_timeout_secs;
    number(ui, name, help, secs, 5..=600, " s");
}

fn cache(ui: &mut Ui, d: &mut Config, snap: &Snapshot) {
    let c = snap.cache;
    let rate = super::jobs::hit_rate(c).map_or(String::new(), |r| format!(" Hit rate {r} %."));
    let help = format!(
        "Since Testdeck started: {} answered from an earlier run, {} joined the same run.{rate}",
        c.hits, c.joined
    );
    let name = "Use the result of the same run again";
    check(ui, name, &help, &mut d.cache_enabled);
    let hours = &mut d.cache_ttl_hours;
    number(ui, "Keep a result for", "", hours, 1..=720, " h");
}

fn app(ui: &mut Ui, d: &mut Config, st: &mut State) {
    const LOOKS: [(Look, &str); 3] = [
        (Look::Windows, "As Windows"),
        (Look::Light, "Light"),
        (Look::Dark, "Dark"),
    ];
    theme::row(ui, "Look", "", LIST + 10.0, |ui, _| {
        let shown = LOOKS.iter().find(|(l, _)| *l == d.look);
        let shown = shown.map_or("", |(_, name)| name);
        theme::select(ui, "look", "Look", shown, 110.0, |ui| {
            for (look, name) in LOOKS {
                ui.selectable_value(&mut d.look, look, name);
            }
        });
    });
    let before = *st
        .autostart
        .get_or_insert_with(crate::autostart::is_enabled);
    let mut on = before;
    let help = "In the tray, when you sign in.";
    check(ui, "Start with Windows", help, &mut on);
    if on != before {
        match crate::autostart::set(on) {
            Ok(()) => st.autostart = Some(on),
            Err(e) => st.error = Some(format!("Could not change start with Windows: {e:#}")),
        }
    }
    let help = "On 127.0.0.1 only. Agents must use the new port after a change.";
    number(ui, "Port", help, &mut d.port, 1024..=65535, "");
}

/// "HH:MM", 00:00 to 23:59.
fn valid_time(t: &str) -> bool {
    let b = t.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && [0, 1, 3, 4].iter().all(|&i| b[i].is_ascii_digit())
        && t[..2].parse::<u8>().is_ok_and(|h| h < 24)
        && t[3..].parse::<u8>().is_ok_and(|m| m < 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_applies_at_once_but_not_while_it_is_dragged() {
        let dir = std::env::temp_dir().join(format!("testdeck-settings-{}", std::process::id()));
        let _scratch_dir = crate::mirror::Scratch(dir.clone());
        let path = dir.join("config.toml");
        let base = Config {
            mirror_dir: dir.join("mirror").to_string_lossy().into_owned(),
            // Out of the field's range, as a hand edit can be: showing the page must not change it.
            disk_limit_gb: 5000.0,
            ..Config::default()
        };
        let shared =
            crate::state::AppState::new(base, Some(path.clone()), crate::state::Deps::fake());
        let hub = super::super::Hub {
            shared: shared.clone(),
            history: std::sync::Arc::new(
                crate::history::History::open(std::path::Path::new(":memory:")).unwrap(),
            ),
        };
        let mut st = State::default();
        st.ai.dirs = Some(crate::scripts::Dirs {
            gate: dir.join("gate"),
            claude: dir.clone(),
        });
        let mut draft = hub.snapshot().config;
        draft.stall_minutes = 33;
        st.pending = Some(draft);
        let ctx = egui::Context::default();
        let frame = |st: &mut State, events: Vec<egui::Event>| {
            let raw = egui::RawInput {
                events,
                ..Default::default()
            };
            ctx.run_ui(raw, |ui| show(ui, st, &hub.snapshot(), &shared))
                .textures_delta
                .clear();
        };
        let button = |pressed| egui::Event::PointerButton {
            pos: egui::pos2(1.0, 1.0),
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Default::default(),
        };
        frame(&mut st, vec![button(true)]);
        assert_eq!(shared.lock().config.stall_minutes, 10, "still held");
        frame(&mut st, vec![button(false)]);
        assert_eq!(shared.lock().config.stall_minutes, 33);
        assert_eq!(Config::load(&path).unwrap().stall_minutes, 33, "saved");
        frame(&mut st, Vec::new());
        assert_eq!(shared.lock().config.disk_limit_gb, 5000.0);
        // A value still held when the page stops being drawn is saved too.
        let mut held = hub.snapshot().config;
        held.stall_minutes = 44;
        st.pending = Some(held);
        leave(&mut st, &shared);
        assert_eq!(Config::load(&path).unwrap().stall_minutes, 44);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
