//! What uses the PC: one square per core and one bar of memory, coloured by category, with the names below as key and
//! filter. Squares and numbers come from the same whole numbers, so they always match.
use super::theme::{self, cat_colors, line, put, Palette, Weight};
use super::Snapshot;
use crate::naming::Cat;
use crate::others::Part;
use egui::{
    pos2, vec2, Align2, Color32, Id, Rect, Role, Sense, Stroke, StrokeKind, Ui, WidgetInfo,
};

/// The height of a name below the squares.
const CHIP: f32 = 24.0;

/// Who uses a core, in the order of the squares.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum User {
    Job(Cat),
    /// Test work without a ticket.
    Leak,
    Other,
}

const USERS: [User; 8] = [
    User::Job(Cat::Tests),
    User::Job(Cat::Checks),
    User::Job(Cat::Builds),
    User::Job(Cat::Browser),
    User::Job(Cat::Scripts),
    User::Job(Cat::Gate),
    User::Leak,
    User::Other,
];

/// The places of the two last ones in `USERS`.
const LEAK: usize = USERS.len() - 2;
const OTHER: usize = USERS.len() - 1;
type PerUser<T> = [T; USERS.len()];

/// What the list below shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub(crate) enum Filter {
    #[default]
    All,
    Only(Cat),
    Other,
}

impl Filter {
    fn shows(self, user: User) -> bool {
        match self {
            Filter::All => true,
            Filter::Only(cat) => user == User::Job(cat),
            Filter::Other => matches!(user, User::Leak | User::Other),
        }
    }
}

/// Cores and GB per user, in the order of `USERS`; the test databases count with the tests.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Usage {
    cores: PerUser<f32>,
    ram_gb: PerUser<f32>,
}

impl Usage {
    pub fn of(snap: &Snapshot) -> Self {
        let mut u = Self::default();
        for r in &snap.running {
            let i = USERS.iter().position(|x| *x == User::Job(r.named.cat));
            let i = i.unwrap_or(0);
            u.cores[i] += r.cores.unwrap_or(0.0);
            u.ram_gb[i] += r.ram_gb.unwrap_or(0.0);
        }
        u.cores[0] += snap.databases.cores;
        u.ram_gb[0] += snap.databases.ram_gb;
        for g in &snap.others {
            let at = match g.part {
                Part::Untracked | Part::Browsers => LEAK,
                _ => OTHER,
            };
            u.cores[at] += g.cores;
            u.ram_gb[at] += g.ram_gb;
        }
        if snap.others.is_empty() {
            u.cores[OTHER] = snap.cores_other;
        }
        // Memory no program owns (caches, the kernel) is not free either.
        let named: f32 = u.ram_gb[..OTHER].iter().sum();
        u.ram_gb[OTHER] = (snap.ram_total_gb - snap.ram_free_gb - named).max(0.0);
        u
    }

    /// Cores of the test work without a ticket.
    pub fn leak(&self) -> f32 {
        self.cores[LEAK]
    }
}

/// Whole cores per user that add up to the rounded sum, at most `total`: the parts with the largest remainder are
/// rounded up.
pub(crate) fn squares(cores: &PerUser<f32>, total: u32) -> PerUser<u32> {
    let sum: f32 = cores.iter().sum();
    let most = total as f32;
    let scale = if sum > most { most / sum } else { 1.0 };
    let exact = cores.map(|c| c.max(0.0) * scale);
    let mut whole = exact.map(|c| c.floor() as u32);
    let mut left = ((sum * scale).round() as u32).saturating_sub(whole.iter().sum());
    let mut order: Vec<usize> = (0..USERS.len()).collect();
    order.sort_by(|&a, &b| exact[b].fract().total_cmp(&exact[a].fract()));
    for i in order {
        if left == 0 {
            break;
        }
        whole[i] += 1;
        left -= 1;
    }
    whole
}

fn color(p: &Palette, user: User) -> Color32 {
    match user {
        User::Job(cat) => cat_colors(p, cat)[0],
        User::Leak => p.leak,
        User::Other => p.other,
    }
}

fn user_name(user: User) -> &'static str {
    match user {
        User::Job(cat) => cat.title(),
        User::Leak => "Test work without a ticket",
        User::Other => "Other programs",
    }
}

/// The box. `filter` changes when a name is pressed.
pub(crate) fn show(
    ui: &mut Ui,
    snap: &Snapshot,
    use_: &Usage,
    filter: &mut Filter,
    team: &mut Option<String>,
) {
    let narrow = ui.available_width() < theme::NARROW - 32.0;
    let total = snap.cores_usable + snap.cores_owner;
    let counts = squares(&use_.cores, total);
    theme::boxed(ui, |ui| {
        let side = 12;
        let margin = egui::Margin {
            left: side,
            right: side,
            top: 8,
            bottom: 6,
        };
        egui::Frame::new().inner_margin(margin).show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.spacing_mut().item_spacing.y = 5.0;
            caption(ui, snap, counts.iter().sum(), total, narrow);
            cores(ui, snap, use_, &counts, *filter, narrow);
            memory(ui, snap, use_, *filter);
            if let Some(text) = &snap.card {
                card(ui, text);
            }
            key(ui, snap, &counts, filter, team, narrow);
        });
    });
}

fn caption(ui: &mut Ui, snap: &Snapshot, busy: u32, total: u32, narrow: bool) {
    let p = theme::palette(ui);
    let (rect, r) = ui.allocate_exact_size(vec2(ui.available_width(), 18.0), Sense::hover());
    let left = format!("{busy} of {total} cores busy");
    let right = format!("{:.0} GB of memory free", snap.ram_free_gb);
    let (kept, of) = match narrow {
        true => (String::new(), String::new()),
        false => (
            format!(" {} kept for you", snap.cores_owner),
            format!(" of {:.0}", snap.ram_total_gb),
        ),
    };
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, format!("{left}{kept}, {right}{of}")));
    for (text, rest, x, align) in [
        (&left, &kept, rect.left(), Align2::LEFT_CENTER),
        (&right, &of, rect.right(), Align2::RIGHT_CENTER),
    ] {
        let parts = [
            (text.as_str(), 13.0, Weight::Semi, p.ink),
            (rest.as_str(), 13.0, Weight::Regular, p.mut_),
        ];
        let galley = theme::layout(ui, &parts, rect.width(), 1);
        put(ui, pos2(x, rect.center().y), align, galley);
    }
    r.on_hover_text(format!(
        "{} cores stay free for you, and {:.1} GB of memory stays free",
        snap.cores_owner, snap.config.ram_free_min_gb
    ));
}

/// The squares: the busy ones from the left, then the free ones, then the cores kept for the owner as outlines. When
/// more is busy than the jobs may use, the owner's programs run on the kept ones and fill those too.
fn cores(
    ui: &mut Ui,
    snap: &Snapshot,
    use_: &Usage,
    counts: &PerUser<u32>,
    filter: Filter,
    narrow: bool,
) {
    const GAP: f32 = 2.0;
    let p = theme::palette(ui);
    let total = (snap.cores_usable + snap.cores_owner).max(1) as usize;
    let width = ui.available_width();
    // One row when a square stays wide enough to see, else as many rows as it takes.
    let mut columns = if narrow { total.min(16) } else { total };
    while columns > 16 && (width + GAP) / (columns as f32) < 18.0 {
        columns = columns.div_ceil(2);
    }
    let rows = total.div_ceil(columns);
    let height = if narrow || rows > 1 { 9.0 } else { 12.0 };
    let radius = 3.0;
    let size = vec2(width, rows as f32 * (height + GAP) - GAP);
    let (rect, r) = ui.allocate_exact_size(size, Sense::hover());
    let mut owners: Vec<Option<User>> = USERS
        .iter()
        .zip(counts)
        .flat_map(|(u, n)| std::iter::repeat_n(Some(*u), *n as usize))
        .collect();
    owners.resize(total, None);
    let step = vec2((width + GAP) / columns as f32, height + GAP);
    let place = |i: usize| {
        let at = vec2((i % columns) as f32, (i / columns) as f32);
        Rect::from_min_size(rect.min + at * step, step - vec2(GAP, GAP))
    };
    for (i, owner) in owners.iter().enumerate() {
        let square = place(i);
        match owner {
            Some(user) => {
                let full = color(p, *user);
                let shown = if filter.shows(*user) { 1.0 } else { 0.22 };
                let fill = theme::mix(p.sur, full, shown);
                ui.painter().rect_filled(square, radius, fill);
            }
            None if i >= snap.cores_usable as usize => {
                let stroke = Stroke::new(1.0, p.line);
                ui.painter()
                    .rect_stroke(square, radius, stroke, StrokeKind::Inside);
            }
            None => {
                ui.painter().rect_filled(square, radius, p.sunk);
            }
        }
    }
    r.widget_info(|| {
        let name = format!("The {total} cores, coloured by what uses them");
        WidgetInfo::labeled(Role::Image, true, name)
    });
    let under = r.hover_pos().and_then(|pos| {
        let i = (0..total).find(|&i| place(i).contains(pos))?;
        Some(match owners[i] {
            Some(user) => {
                let at = USERS.iter().position(|u| *u == user).unwrap_or(0);
                format!("{}, {:.1} cores", user_name(user), use_.cores[at])
            }
            None if i >= snap.cores_usable as usize => "Kept for you".into(),
            None => "Free".to_string(),
        })
    });
    if let Some(text) = under {
        r.on_hover_text_at_pointer(text);
    }
}

fn memory(ui: &mut Ui, snap: &Snapshot, use_: &Usage, filter: Filter) {
    let p = theme::palette(ui);
    let all = snap.ram_total_gb.max(1.0);
    let parts: Vec<(f32, Color32)> = USERS
        .iter()
        .zip(use_.ram_gb)
        .map(|(user, gb)| {
            let shown = if filter.shows(*user) { 1.0 } else { 0.22 };
            (gb / all, theme::mix(p.sur, color(p, *user), shown))
        })
        .collect();
    let r = theme::bar(ui, 4.0, &parts);
    r.widget_info(|| WidgetInfo::labeled(Role::Image, true, "Memory, coloured by what uses it"));
    let lines: Vec<String> = USERS
        .iter()
        .zip(use_.ram_gb)
        .filter(|(_, gb)| *gb >= 0.05)
        .map(|(user, gb)| format!("{}: {gb:.1} GB", user_name(*user)))
        .collect();
    r.on_hover_text(lines.join("\n"));
}

/// The graphics card's load and memory and who holds it.
fn card(ui: &mut Ui, text: &str) {
    let color = theme::palette(ui).mut_;
    let width = ui.available_width();
    let galley = theme::wrapped(ui, text, 12.0, Weight::Regular, color, width);
    let (rect, r) = ui.allocate_exact_size(galley.size(), Sense::hover());
    ui.painter().galley(rect.min, galley, color);
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, text));
}

/// The names with their colours; pressing one shows only its jobs.
fn key(
    ui: &mut Ui,
    snap: &Snapshot,
    counts: &PerUser<u32>,
    filter: &mut Filter,
    team: &mut Option<String>,
    narrow: bool,
) {
    let jobs = snap.running.len() + snap.queue.len();
    let mut chips = vec![(Filter::All, "All", None, jobs, "job")];
    for (i, user) in USERS.iter().enumerate() {
        let User::Job(cat) = *user else { continue };
        let here = snap.running.iter().any(|r| r.named.cat == cat)
            || snap.queue.iter().any(|q| q.named.cat == cat);
        if cat == Cat::Gate && !here && *filter != Filter::Only(cat) {
            continue;
        }
        let name = match cat {
            Cat::Browser => "Browser",
            Cat::Gate => "Gate",
            _ => cat.title(),
        };
        chips.push((
            Filter::Only(cat),
            name,
            Some(*user),
            counts[i] as usize,
            "core",
        ));
    }
    let rest = (counts[LEAK] + counts[OTHER]) as usize;
    chips.push((
        Filter::Other,
        "Other programs",
        Some(User::Other),
        rest,
        "core",
    ));
    let draw = |ui: &mut Ui| {
        ui.spacing_mut().item_spacing = vec2(4.0, 0.0);
        for (value, name, user, count, of) in chips {
            if chip(ui, name, user, (count, of), *filter == value) {
                *filter = value;
                // All shows every team again too.
                if value == Filter::All {
                    *team = None;
                }
                ui.ctx().request_repaint();
            }
        }
    };
    if narrow {
        use egui::containers::scroll_area::ScrollBarVisibility::AlwaysHidden;
        egui::ScrollArea::horizontal()
            .id_salt("key")
            .scroll_bar_visibility(AlwaysHidden)
            .show(ui, |ui| ui.horizontal(draw));
    } else {
        // The words of the first name start where the squares do.
        let mut row = ui.available_rect_before_wrap();
        row.min.x -= 9.0;
        let mut names = ui.new_child(egui::UiBuilder::new().max_rect(row));
        names.horizontal_wrapped(draw);
        ui.allocate_space(vec2(0.0, names.min_rect().height()));
    }
}

fn chip(ui: &mut Ui, name: &str, user: Option<User>, count: (usize, &str), on: bool) -> bool {
    let p = theme::palette(ui);
    let (ink, muted) = match on {
        true => (p.bg, theme::mix(p.ink, p.bg, 0.78)),
        false => (p.ink, p.mut_),
    };
    let name_text = line(ui, name, 13.0, Weight::Semi, ink, 300.0);
    let count_text = line(
        ui,
        &count.0.to_string(),
        13.0,
        Weight::Regular,
        muted,
        300.0,
    );
    let dot = if user.is_some() { 14.0 } else { 0.0 };
    let width = 18.0 + dot + name_text.size().x + 5.0 + count_text.size().x;
    let (rect, _) = ui.allocate_exact_size(vec2(width, CHIP), Sense::hover());
    let r = ui.interact(rect, Id::NULL.with(("chip", name)), Sense::click());
    r.widget_info(|| {
        let said = format!("{name}, {}", super::plural(count.0, count.1));
        WidgetInfo::selected(Role::Button, true, on, said)
    });
    if on || r.hovered() {
        let fill = if on { p.ink } else { p.sunk };
        ui.painter().rect_filled(rect, CHIP / 2.0, fill);
    }
    let (mut x, y) = (rect.left() + 9.0, rect.center().y);
    if let Some(user) = user {
        let middle = pos2(x + 4.5, y);
        if on {
            let ring = Rect::from_center_size(middle, vec2(13.0, 13.0));
            ui.painter().rect_filled(ring, 4.0, p.bg);
        }
        theme::swatch(ui, middle, color(p, user));
        x += dot;
    }
    let after = x + name_text.size().x + 5.0;
    put(ui, pos2(x, y), Align2::LEFT_CENTER, name_text);
    put(ui, pos2(after, y), Align2::LEFT_CENTER, count_text);
    theme::focus_ring(ui, &r, 12);
    r.clicked()
}

#[cfg(test)]
mod tests {
    use super::squares;

    #[test]
    fn the_squares_add_up_to_the_whole_cores_and_never_pass_the_pc() {
        let sum = |c: &super::PerUser<f32>, total| squares(c, total).iter().sum::<u32>();
        assert_eq!(
            squares(&[14.6, 2.4, 3.4, 0.0, 0.0, 0.0, 2.6, 4.4], 32),
            [15, 2, 3, 0, 0, 0, 3, 4]
        );
        assert_eq!(
            sum(&[0.4, 0.4, 0.4, 0.0, 0.0, 0.0, 0.0, 0.0], 32),
            1,
            "1.2 cores are one square"
        );
        assert_eq!(
            sum(&[30.0, 2.0, 5.0, 0.0, 0.0, 0.0, 1.0, 9.0], 32),
            32,
            "never more than the PC has"
        );
        assert_eq!(sum(&[0.0; 8], 8), 0);
        assert_eq!(
            sum(&[9.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], 8),
            8,
            "a PC with 8 cores"
        );
    }
}
