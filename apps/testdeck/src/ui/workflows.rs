use super::theme::{self, line, put, Icon, Weight};
use super::{clock, plural};
use crate::state::Shared;
use crate::workflows::{self, Agent, Is, Reader, Run};
use egui::{pos2, vec2, Align2, Role, Sense, Stroke, Ui, WidgetInfo};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

const RESCAN: Duration = Duration::from_secs(5);
const ROW: f32 = 28.0;
const MARK: f32 = 20.0;

#[derive(Default)]
struct Inner {
    reader: Reader,
    runs: Arc<Vec<Run>>,
    folders: usize,
    scanned: Option<Instant>,
    busy: bool,
}

#[derive(Default)]
pub(crate) struct State {
    pub(super) homes: Option<Vec<PathBuf>>,
    inner: Arc<Mutex<Inner>>,
}

impl State {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn scan(&self, shared: &Shared) {
        let mut reader = {
            let mut i = self.lock();
            i.busy = true;
            std::mem::take(&mut i.reader)
        };
        let (inner, shared) = (Arc::clone(&self.inner), shared.clone());
        let given = self.homes.clone();
        std::thread::spawn(move || {
            let homes = given.unwrap_or_else(|| {
                let profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
                workflows::homes(shared.lanes.config_file(), profile)
            });
            let runs = reader.runs(&homes, SystemTime::now());
            let mut i = inner.lock().unwrap_or_else(|e| e.into_inner());
            *i = Inner {
                reader,
                runs: Arc::new(runs),
                folders: homes.len(),
                scanned: Some(Instant::now()),
                busy: false,
            };
        });
    }
}

pub(super) fn show(ui: &mut Ui, st: &mut State, shared: &Shared) {
    let due = {
        let i = st.lock();
        !i.busy && i.scanned.is_none_or(|t| t.elapsed() >= RESCAN)
    };
    if due {
        st.scan(shared);
    }
    let (runs, folders, scanned, busy) = {
        let i = st.lock();
        (i.runs.clone(), i.folders, i.scanned, i.busy)
    };
    super::wake_for_scan(ui, busy, scanned, RESCAN);
    super::page(ui, "workflows", |ui| {
        let (title, about) = headline(&runs, scanned.map(|_| folders));
        theme::head(ui, &title, &about, |_| {});
        ui.spacing_mut().item_spacing.y = 0.0;
        ui.add_space(8.0);
        for run in runs.iter() {
            group(ui, run);
        }
    });
}

fn headline(runs: &[Run], folders: Option<usize>) -> (String, String) {
    let Some(folders) = folders else {
        return ("Looking for workflows".into(), String::new());
    };
    if folders == 0 {
        let about = "Slipway looks for .claude folders in your user folder.";
        return ("No Claude folder found".into(), about.into());
    }
    let unread = runs.iter().filter(|r| r.agents.is_none()).count();
    let running = runs.iter().filter(|r| r.running && r.agents.is_some());
    let (flows, agents) = running.fold((0, 0), |(flows, agents), run| {
        let at_work = run.agents.iter().flatten().filter(|a| a.is == Is::Running);
        (flows + 1, agents + at_work.count())
    });
    let cannot = format!("Cannot read {}", plural(unread, "run"));
    let mut about = "A finished run stays for a day.".to_string();
    let title = match (flows, agents) {
        (0, _) if unread > 0 => return (cannot, about),
        (0, _) if runs.is_empty() => "No workflow runs".into(),
        (0, _) => "No workflow runs now".into(),
        (n, 0) => format!("{} running", plural(n, "workflow")),
        (n, a) => {
            let verb = if a == 1 { "runs" } else { "run" };
            format!("{} {verb} in {}", plural(a, "agent"), plural(n, "workflow"))
        }
    };
    if unread > 0 {
        about = format!("{cannot}. {about}");
    }
    (title, about)
}

fn group(ui: &mut Ui, run: &Run) {
    let project = &run.project;
    let about = match (&run.agents, run.running) {
        (None, _) => project.clone(),
        (_, true) => format!("{project}, running"),
        (_, false) => format!("{project}, finished"),
    };
    theme::group(ui, &run.name, &about, |ui| match &run.agents {
        None => {
            let why = "Its files do not have the layout Slipway knows.";
            theme::row(ui, "Cannot read this run", why, 0.0, |_, _| {});
        }
        Some(agents) if agents.is_empty() => {
            theme::row(ui, "No agent has started", "", 0.0, |_, _| {});
        }
        Some(agents) => {
            for (i, agent) in agents.iter().enumerate() {
                row(ui, agent, i > 0);
            }
        }
    });
}

fn tokens(n: u64) -> String {
    match n {
        n if n < 1000 => format!("{n} tokens"),
        n if n < 999_500 => format!("{}k tokens", (n + 500) / 1000),
        n => format!("{:.1}M tokens", n as f64 / 1e6),
    }
}

fn row(ui: &mut Ui, agent: &Agent, line_above: bool) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let (rect, r) = ui.allocate_exact_size(vec2(width, ROW), Sense::hover());
    if line_above {
        theme::divider(ui, rect);
    }
    let middle = pos2(rect.left() + theme::PAD + 6.0, rect.center().y);
    let (word, ink) = match agent.is {
        Is::Running => {
            theme::icon(ui, Icon::Play, middle, 13.0, p.checks[0]);
            ("running", p.ink)
        }
        Is::Finished => {
            theme::icon(ui, Icon::Tick, middle, 14.0, p.btn);
            ("finished", p.mut_)
        }
        Is::Stopped => {
            ui.painter()
                .circle_stroke(middle, 3.5, Stroke::new(1.0, p.mut_));
            ("stopped", p.mut_)
        }
    };
    let used = [agent.secs.map(clock), agent.tokens.map(tokens)];
    let used: Vec<String> = used.into_iter().flatten().collect();
    let kind: Vec<&str> = [&agent.phase, &agent.model]
        .into_iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .collect();
    let kind = kind.join(", ");
    let room = width - 2.0 * theme::PAD - MARK;
    let state = line(ui, word, 12.0, Weight::Semi, ink, room * 0.2);
    let numbers = used.join("  ");
    let numbers = line(ui, &numbers, 12.0, Weight::Regular, p.mut_, room * 0.35);
    let left = room - state.size().x - numbers.size().x - 20.0;
    let named = line(ui, &agent.name, 13.0, Weight::Semi, p.ink, left * 0.65);
    let most = left - named.size().x - 8.0;
    let beside = line(ui, &kind, 12.0, Weight::Regular, p.mut_, most);
    let said = format!("{}, {kind}, {word}, {}", agent.name, used.join(", "));
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, &said));
    let at = pos2(rect.left() + theme::PAD + MARK, rect.center().y);
    let after = vec2(named.size().x + 8.0, 0.0);
    put(ui, at, Align2::LEFT_CENTER, named);
    put(ui, at + after, Align2::LEFT_CENTER, beside);
    let end = pos2(rect.right() - theme::PAD, rect.center().y);
    let before = vec2(state.size().x + 10.0, 0.0);
    put(ui, end, Align2::RIGHT_CENTER, state);
    put(ui, end - before, Align2::RIGHT_CENTER, numbers);
}
