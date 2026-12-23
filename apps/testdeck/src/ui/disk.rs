//! The test folders on Cleanup: what jest and `jt.sh` leave behind (see `folders.rs`), the sizes against the limit, and
//! the page's Clean up button, which lists what goes and asks first. Measuring, grouping and deleting run off
//! the UI thread; a frame draws the finished summary.
use super::theme::{self, cat_colors, Button, Look, Weight};
use super::{plural, Snapshot};
use crate::folders::{self, Folder, Kind, GB};
use crate::history::History;
use crate::naming::Cat;
use crate::state::Shared;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const RESCAN: Duration = Duration::from_secs(120);
/// Most jest caches listed one by one; the rest share a row.
const LISTED: usize = 40;

/// One row of the full list: a jest cache, or a group of folders.
struct Line {
    name: String,
    count: usize,
    size: u64,
    partial: bool,
    newest: u64,
    belongs: String,
}

/// How many folders, and their bytes.
#[derive(Clone, Copy, Default)]
struct Sum {
    count: usize,
    size: u64,
}

impl Sum {
    fn add(&mut self, f: &Folder) {
        self.count += 1;
        self.size += f.size;
    }
}

#[derive(Default)]
struct View {
    lines: Vec<Line>,
    /// Bytes in jest caches and in `jt-*` run folders.
    caches: u64,
    runs: u64,
    /// What Clean up removes, by kind, and what stays.
    old_runs: Sum,
    old_caches: Sum,
    stays: Sum,
    partial: bool,
    /// What Clean up removes.
    todo: Vec<Folder>,
}

#[derive(Default)]
struct Inner {
    view: Arc<View>,
    scanned_at: Option<Instant>,
    busy: bool,
    note: String,
}

#[derive(Default)]
pub(crate) struct State {
    inner: Arc<Mutex<Inner>>,
    /// The temp folder to look in; None is this PC's. Tests give a scratch folder.
    pub(super) temp: Option<PathBuf>,
    /// The folders the Confirm / Cancel list asks about.
    confirm: Option<Vec<Folder>>,
    /// The full list of folders is shown.
    listed: bool,
}

impl State {
    #[cfg(test)]
    pub(super) fn ready(&self) -> bool {
        let i = lock(&self.inner);
        !i.busy && i.scanned_at.is_some()
    }

    #[cfg(test)]
    pub(super) fn show_list(&mut self) {
        self.listed = true;
    }
}

pub(crate) fn fmt_bytes(b: u64) -> String {
    let (gb, mb) = (b as f64 / GB as f64, b as f64 / (1u64 << 20) as f64);
    if gb >= 1.0 {
        format!("{gb:.1} GB")
    } else if mb >= 1.0 {
        format!("{mb:.0} MB")
    } else {
        format!("{} KB", b.div_ceil(1024))
    }
}

/// "Now", "12 min ago", "3 h ago", "6 days ago".
pub(super) fn ago(newest: u64, now: u64) -> String {
    let s = now.saturating_sub(newest);
    match s {
        _ if newest == 0 => "-".into(),
        0..=299 => "Now".into(),
        300..=3599 => format!("{} min ago", s / 60),
        3600..=86_399 => format!("{} h ago", s / 3600),
        86_400..=172_799 => "1 day ago".into(),
        _ => format!("{} days ago", s / 86_400),
    }
}

pub(crate) fn shown_path(path: &Path, temp: &Path) -> String {
    match path.strip_prefix(temp) {
        Ok(rest) => format!("%TEMP%\\{}", rest.display()),
        Err(_) => path.display().to_string(),
    }
}

/// Groups the measured folders into the rows and totals the section shows.
fn view(found: &[Folder], ctx: &folders::Ctx) -> View {
    let mut v = View::default();
    // Run folders by why they are here: young, ready for a cleanup, or old and still kept.
    let group = |name: &str, belongs: &str| Line {
        name: format!("%TEMP%\\jt-* ({name})"),
        count: 0,
        size: 0,
        partial: false,
        newest: 0,
        belongs: belongs.into(),
    };
    let mut groups = [
        group("newer than 1 day", "stays, other scripts read result.json"),
        group("older than 1 day", "goes with Clean up"),
        group("kept", "in use, a link or not measured yet"),
    ];
    // `found` is not in size order (run folders are measured first).
    let mut caches: Vec<&Folder> = Vec::new();
    for f in found {
        v.partial |= f.partial;
        let auto = folders::auto_safe(f, ctx);
        let sum = match (auto, f.kind) {
            (false, _) => &mut v.stays,
            (true, Kind::Cache) => &mut v.old_caches,
            (true, _) => &mut v.old_runs,
        };
        sum.add(f);
        if auto {
            v.todo.push(f.clone());
        }
        if f.kind == Kind::Cache {
            v.caches += f.size;
            caches.push(f);
            continue;
        }
        v.runs += f.size;
        let young = ctx.now_unix.saturating_sub(f.newest_unix) < folders::JT_MIN_AGE_SECS;
        let g = &mut groups[if auto {
            1
        } else if young {
            0
        } else {
            2
        }];
        g.count += 1;
        g.size += f.size;
        g.partial |= f.partial;
        g.newest = g.newest.max(f.newest_unix);
    }
    caches.sort_by_key(|f| std::cmp::Reverse(f.size));
    for f in caches.iter().take(LISTED) {
        let gone = f.cwd.as_ref().is_some_and(|c| !c.exists());
        let belongs = if folders::guard(f, ctx).is_err() {
            format!("{}, in use", f.owner)
        } else if gone {
            format!("{}, whose folder is gone", f.owner)
        } else {
            f.owner.clone()
        };
        v.lines.push(Line {
            name: shown_path(&f.path, &ctx.temp),
            count: 1,
            size: f.size,
            partial: f.partial,
            newest: f.newest_unix,
            belongs,
        });
    }
    let rest = &caches[caches.len().min(LISTED)..];
    if !rest.is_empty() {
        v.lines.push(Line {
            name: "Smaller jest caches".into(),
            count: rest.len(),
            size: rest.iter().map(|f| f.size).sum(),
            partial: rest.iter().any(|f| f.partial),
            newest: rest.iter().map(|f| f.newest_unix).max().unwrap_or(0),
            belongs: String::new(),
        });
    }
    v.lines.extend(groups.into_iter().filter(|g| g.count > 0));
    v
}

fn lock(inner: &Mutex<Inner>) -> MutexGuard<'_, Inner> {
    inner.lock().unwrap_or_else(|e| e.into_inner())
}

/// Deletes `todo` (when given), then measures everything again, on a background thread. Ignored while one runs.
fn spawn(st: &State, shared: &Shared, history: &Arc<History>, todo: Option<Vec<Folder>>) {
    {
        let mut i = lock(&st.inner);
        if i.busy {
            return;
        }
        i.busy = true;
    }
    let (inner, shared, history) = (Arc::clone(&st.inner), shared.clone(), Arc::clone(history));
    let temp = st.temp.clone().unwrap_or_else(std::env::temp_dir);
    std::thread::spawn(move || {
        let jobs = history.job_paths();
        let note = todo.map(|todo| {
            let todo: Vec<_> = todo.iter().map(|f| (f, "you clicked Clean up")).collect();
            let out = folders::clean_now(&shared, &temp, &jobs, &todo);
            let kept = out.failed.first().map_or(String::new(), |(_, why)| {
                format!("; {} kept or failed ({why})", out.failed.len())
            });
            format!(
                "Freed {} from {}{kept}.",
                fmt_bytes(out.freed),
                plural(out.removed.len(), "folder")
            )
        });
        let found = folders::scan(&shared, &temp, &jobs);
        let view = folders::with_ctx(&shared, &temp, &jobs, |_, ctx| view(&found, ctx));
        let mut i = lock(&inner);
        (i.view, i.scanned_at, i.busy) = (Arc::new(view), Some(Instant::now()), false);
        if let Some(n) = note {
            i.note = n;
        }
    });
}

/// The top of the page: how much can go, with the button that removes it. Starts a scan when one is due.
pub(crate) fn head(ui: &mut egui::Ui, st: &mut State, shared: &Shared, history: &Arc<History>) {
    let due = {
        let i = lock(&st.inner);
        !i.busy && i.scanned_at.is_none_or(|t| t.elapsed() >= RESCAN)
    };
    if due {
        spawn(st, shared, history, None);
    }
    let (view, busy, scanned_at) = {
        let i = lock(&st.inner);
        (i.view.clone(), i.busy, i.scanned_at)
    };
    super::wake_for_scan(ui, busy, scanned_at, RESCAN);
    let bytes = fmt_bytes(view.todo.iter().map(|f| f.size).sum());
    let nothing = view.todo.is_empty();
    let title = match scanned_at {
        None => "Measuring the test folders".to_string(),
        _ if nothing => "Nothing to clean up".into(),
        _ => format!("{bytes} can be cleaned up"),
    };
    let about = "Only folders no job uses. Folders newer than a day stay.";
    theme::head(ui, &title, about, |ui| {
        let can = !busy && st.confirm.is_none();
        let text = match nothing {
            true => "Clean up".to_string(),
            false => format!("Clean up {bytes}"),
        };
        let clean = Button::new(&text).look(Look::Main).enabled(can && !nothing);
        if clean.clicked(ui, "clean-up") {
            st.confirm = Some(view.todo.clone());
        }
        let again = Button::new(if busy { "Measuring" } else { "Measure again" });
        if again.enabled(can).clicked(ui, "measure") {
            spawn(st, shared, history, None);
            // A key press gives no frame of its own to see the scan start.
            ui.ctx().request_repaint();
        }
    });
}

/// The folders and the automatic rules. True when the owner asked for Settings.
pub(crate) fn show(ui: &mut egui::Ui, st: &mut State, snap: &Snapshot) -> bool {
    let (view, note) = {
        let i = lock(&st.inner);
        (i.view.clone(), i.note.clone())
    };
    theme::group(ui, "Test folders", &note, |ui| {
        let folders = |s: Sum| plural(s.count, "folder");
        for (name, help, sum) in [
            ("Run folders older than a day", "", view.old_runs),
            ("Test caches no job uses", "", view.old_caches),
            ("New or in use", ", these stay", view.stays),
        ] {
            let help = format!("{}{help}", folders(sum));
            theme::value_row(ui, name, &help, &fmt_bytes(sum.size));
        }
        total(ui, &view, snap.config.disk_limit_gb);
        let help = "Where it is, whose it is and when it was written.";
        theme::row(ui, "Every folder", help, 74.0, |ui, _| {
            let text = if st.listed { "Hide" } else { "Show" };
            if Button::new(text).width(74.0).clicked(ui, "folders") {
                st.listed = !st.listed;
                ui.ctx().request_repaint();
            }
        });
        if !st.listed {
            return;
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        for l in &view.lines {
            let mut help = vec![ago(l.newest, now)];
            if l.count > 1 {
                help.insert(0, plural(l.count, "folder"));
            }
            if !l.belongs.is_empty() {
                help.push(l.belongs.clone());
            }
            let plus = if l.partial { "+" } else { "" };
            let size = format!("{}{plus}", fmt_bytes(l.size));
            theme::value_row(ui, &l.name, &help.join(", "), &size);
        }
    });
    rules(ui, snap)
}

/// All folders against the limit of Settings, with a bar of caches and run folders.
fn total(ui: &mut egui::Ui, view: &View, limit_gb: f32) {
    let p = theme::palette(ui);
    let total = view.caches + view.runs;
    let limit = (f64::from(limit_gb.max(0.0)) * GB as f64) as u64;
    let more = if view.partial { " or more" } else { "" };
    let over = total > limit;
    let help = format!(
        "Test caches {}, run folders {}. {} {limit_gb:.0} GB.",
        fmt_bytes(view.caches),
        fmt_bytes(view.runs),
        if over {
            "That is over the limit of"
        } else {
            "The limit is"
        },
    );
    let color = if over { p.short } else { p.mut_ };
    let size = format!("{}{more}", fmt_bytes(total));
    let size = theme::line(ui, &size, 15.0, Weight::Semi, p.ink, 200.0);
    let room = size.size().x.max(1.0);
    theme::row_colored(ui, "Together", (&help, color), room, |ui, _| {
        ui.add(egui::Label::new(size));
    });
    let whole = limit.max(total).max(1) as f32;
    let side = theme::PAD as i8;
    let margin = egui::Margin {
        left: side,
        right: side,
        top: 0,
        bottom: 14,
    };
    egui::Frame::new().inner_margin(margin).show(ui, |ui| {
        let parts = [
            (view.caches as f32 / whole, cat_colors(p, Cat::Checks)[0]),
            (view.runs as f32 / whole, cat_colors(p, Cat::Tests)[0]),
        ];
        theme::bar(ui, 10.0, &parts);
    });
}

/// The automatic rules. True when the owner asked for Settings.
fn rules(ui: &mut egui::Ui, snap: &Snapshot) -> bool {
    let cfg = &snap.config;
    let state = |on: bool| if on { "On" } else { "Off" };
    let last = match snap.jt_cleaned {
        _ if !cfg.disk_auto_clean_jt => String::new(),
        Some((m, n, bytes)) => format!(
            " The last time at {}: {}, {}.",
            super::hhmm(m),
            plural(n, "folder"),
            fmt_bytes(bytes)
        ),
        None => " The first time is 30 minutes after Slipway starts.".into(),
    };
    let mut settings = false;
    theme::group(ui, "Cleaned up automatically", "", |ui| {
        let help = format!("Every 30 minutes.{last}");
        let on = state(cfg.disk_auto_clean_jt);
        theme::value_row(ui, "Run folders older than a day", &help, on);
        let name = format!("Test caches above {:.0} GB", cfg.disk_cache_cap_gb);
        let on = state(cfg.disk_cache_cap_enabled);
        theme::value_row(ui, &name, "The oldest unused one first.", on);
        let last = match snap.removed {
            Some((m, n, bytes)) if cfg.auto_remove => format!(
                " The last time at {}: {}, {}.",
                super::hhmm(m),
                plural(n, "removal"),
                fmt_bytes(bytes)
            ),
            _ => String::new(),
        };
        let help = format!(
            "And browser profiles and caches nothing uses. removed.log lists each one.{last}"
        );
        let on = state(cfg.auto_remove);
        theme::value_row(ui, "Finished worktrees", &help, on);
        theme::row(ui, "These rules", "", 168.0, |ui, _| {
            settings = Button::new("Change in Settings").clicked(ui, "rules");
        });
    });
    settings
}

/// What Clean up would delete, with the question; the deleting runs on a background thread.
pub(crate) fn confirm(ui: &mut egui::Ui, st: &mut State, shared: &Shared, history: &Arc<History>) {
    let Some(list) = &st.confirm else { return };
    let mut decision = None;
    let total: u64 = list.iter().map(|f| f.size).sum();
    let ask = format!(
        "Delete {}, about {}?",
        plural(list.len(), "folder"),
        fmt_bytes(total)
    );
    theme::group(ui, "Clean up", "", |ui| {
        let help = "They cannot be brought back. Tests build the caches again.";
        theme::row(ui, &ask, help, 160.0, |ui, _| {
            if Button::new("Delete")
                .look(Look::Red)
                .clicked(ui, "clean-yes")
            {
                decision = Some(true);
            }
            if Button::new("Keep").clicked(ui, "clean-no") {
                decision = Some(false);
            }
        });
        egui::ScrollArea::vertical()
            .id_salt("disk-confirm")
            .max_height(220.0)
            .show(ui, |ui| {
                for f in list {
                    let path = f.path.display().to_string();
                    theme::value_row(ui, &path, "", &fmt_bytes(f.size));
                }
            });
    });
    match decision {
        Some(true) => {
            let todo = st.confirm.take();
            spawn(st, shared, history, todo);
            // A key press gives no frame of its own to see the scan start.
            ui.ctx().request_repaint();
        }
        Some(false) => st.confirm = None,
        None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cache_says_whether_it_is_in_use_or_its_worktree_is_gone() {
        let root = std::env::temp_dir().join(format!("testdeck-disk-view-{}", std::process::id()));
        let _scratch_root = crate::mirror::Scratch(root.clone());
        let temp = root.join("temp");
        let cache = temp.join("caches").join("wb461");
        std::fs::create_dir_all(&cache).unwrap();
        let src = folders::Sources {
            temp,
            jobs: vec![folders::JobPath {
                cwd: root.join("gone").display().to_string(),
                requester: "wB461".into(),
                command: format!("--cacheDirectory \"{}\"", cache.display()),
            }],
        };
        let alive = |_| false;
        let belongs = |busy: folders::Busy| {
            let ctx = src.ctx(busy, &alive);
            let v = view(&src.discover(&ctx), &ctx);
            assert_eq!(v.lines[0].name, "%TEMP%\\caches\\wb461");
            (v.lines[0].belongs.clone(), v.todo.len())
        };
        assert_eq!(
            belongs(Default::default()),
            ("wB461, whose folder is gone".into(), 1)
        );
        let busy = folders::Busy {
            cache_dirs: vec![cache.clone()],
            ..Default::default()
        };
        assert_eq!(belongs(busy), ("wB461, in use".into(), 0));
        let _ = std::fs::remove_dir_all(&root);
    }
}
