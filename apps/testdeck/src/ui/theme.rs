//! The parts every page is made of: text, buttons, switches, boxes with rows and the orange notes. Colours and fonts
//! come from `crate::style`. Text is placed by hand where the design fixes the place, so a row costs a few text layouts
//! and no nested panels.
use crate::naming::Cat;
pub(crate) use crate::style::{mix, palette, Palette, Weight, BOX_RADIUS, BUTTON_RADIUS, PRESS};
use egui::{
    pos2, vec2, Align, Align2, Color32, CornerRadius, Frame, Galley, Id, Layout, Rect, Response,
    RichText, Role, Sense, Shape, Stroke, StrokeKind, Ui, UiBuilder, WidgetInfo,
};
use std::sync::Arc;

/// Under this width the window is the small one that can stay in a corner.
pub(crate) const NARROW: f32 = 760.0;
/// Space between the edge of a box and its text.
pub(crate) const PAD: f32 = 18.0;

pub(crate) fn cat_colors(p: &Palette, cat: Cat) -> [Color32; 2] {
    match cat {
        Cat::Tests => p.tests,
        Cat::Checks => p.checks,
        Cat::Builds => p.builds,
        Cat::Browser => p.browser,
        Cat::Scripts => p.scripts,
        Cat::Gate => p.gate,
    }
}

/// Text for a label of egui.
pub(crate) fn text(text: impl Into<String>, size: f32, weight: Weight, color: Color32) -> RichText {
    RichText::new(text).font(weight.font(size)).color(color)
}

/// One line laid out for a given width; what does not fit becomes an ellipsis.
pub(crate) fn line(
    ui: &Ui,
    text: &str,
    size: f32,
    weight: Weight,
    color: Color32,
    width: f32,
) -> Arc<Galley> {
    layout(ui, &[(text, size, weight, color)], width, 1)
}

/// Text that wraps within `width`.
pub(crate) fn wrapped(
    ui: &Ui,
    text: &str,
    size: f32,
    weight: Weight,
    color: Color32,
    width: f32,
) -> Arc<Galley> {
    layout(ui, &[(text, size, weight, color)], width, usize::MAX)
}

/// Pieces of text after each other, each in its own size, weight and colour.
pub(crate) fn layout(
    ui: &Ui,
    parts: &[(&str, f32, Weight, Color32)],
    width: f32,
    rows: usize,
) -> Arc<Galley> {
    let mut job = egui::text::LayoutJob::default();
    for (text, size, weight, color) in parts {
        let mut format = egui::TextFormat::simple(weight.font(*size), *color);
        format.line_height = Some((size * 1.4).round());
        if *size >= 18.0 {
            format.extra_letter_spacing = -0.02 * size;
            let share = if *size < 36.0 { 1.15 } else { 1.1 };
            format.line_height = Some((size * share).round());
        }
        job.append(text, 0.0, format);
    }
    job.wrap.max_width = width.max(1.0);
    job.wrap.max_rows = rows;
    job.wrap.break_anywhere = rows == 1;
    ui.painter().layout_job(job)
}

/// Draws `galley` with its `align` point at `pos`.
pub(crate) fn put(ui: &Ui, pos: egui::Pos2, align: Align2, galley: Arc<Galley>) -> Rect {
    let rect = align.anchor_size(pos, galley.size());
    ui.painter().galley(rect.min, galley, Color32::PLACEHOLDER);
    rect
}

/// A name over a smaller line, both cut to `width`, centred on `y`. The text is drawn from `x` to the right, or to the
/// left when `align` says so.
pub(crate) fn two_lines(
    ui: &Ui,
    x: f32,
    y: f32,
    align: Align,
    width: f32,
    name: (&str, Color32),
    small: (&str, Color32),
) {
    let top = line(ui, name.0, 16.0, Weight::Semi, name.1, width);
    if small.0.is_empty() {
        put(ui, pos2(x, y), Align2([align, Align::Center]), top);
        return;
    }
    // Coloured words are the ones to see.
    let weight = match small.1 == palette(ui).mut_ {
        true => Weight::Regular,
        false => Weight::Semi,
    };
    let bottom = line(ui, small.0, 14.0, weight, small.1, width);
    let start = y - (top.size().y + bottom.size().y) / 2.0;
    let middle = start + top.size().y;
    put(ui, pos2(x, start), Align2([align, Align::Min]), top);
    put(ui, pos2(x, middle), Align2([align, Align::Min]), bottom);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Icon {
    Tick,
    Cross,
    Pause,
    Play,
    Next,
    Back,
}

pub(crate) fn icon(ui: &Ui, icon: Icon, middle: egui::Pos2, size: f32, color: Color32) {
    let lines: &[&[(f32, f32)]] = match icon {
        Icon::Tick => &[&[(5.0, 12.5), (9.5, 17.0), (19.0, 7.5)]],
        Icon::Cross => &[&[(6.0, 6.0), (18.0, 18.0)], &[(18.0, 6.0), (6.0, 18.0)]],
        Icon::Pause => &[&[(9.0, 5.0), (9.0, 19.0)], &[(15.0, 5.0), (15.0, 19.0)]],
        Icon::Play => &[&[
            (7.0, 5.0),
            (19.0, 12.0),
            (7.0, 19.0),
            (7.0, 5.0),
            (19.0, 12.0),
        ]],
        Icon::Next => &[&[(9.0, 5.0), (16.0, 12.0), (9.0, 19.0)]],
        Icon::Back => &[&[(15.0, 5.0), (8.0, 12.0), (15.0, 19.0)]],
    };
    let stroke = Stroke::new(size / 12.0, color);
    for points in lines {
        let points = points
            .iter()
            .map(|(x, y)| middle + vec2(x - 12.0, y - 12.0) * (size / 24.0))
            .collect();
        ui.painter().add(Shape::line(points, stroke));
    }
}

/// The ring of the keyboard focus.
pub(crate) fn focus_ring(ui: &Ui, r: &Response, radius: impl Into<CornerRadius>) {
    if r.has_focus() {
        let stroke = Stroke::new(3.0, palette(ui).btn);
        ui.painter()
            .rect_stroke(r.rect, radius, stroke, StrokeKind::Inside);
    }
}

/// The small square that shows a category's colour.
pub(crate) fn swatch(ui: &Ui, middle: egui::Pos2, color: Color32) {
    let r = Rect::from_center_size(middle, vec2(12.0, 12.0));
    ui.painter().rect_filled(r, 4.0, color);
}

/// How a button looks.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Look {
    #[default]
    Plain,
    /// The one thing to do now.
    Main,
    /// It stops or deletes something.
    Red,
}

/// A button. Its id is fixed by the caller: an automatic id shifts when an earlier widget comes or goes between two
/// frames, and a press and release on different ids is lost.
pub(crate) struct Button<'a> {
    pub text: &'a str,
    pub icon: Option<Icon>,
    pub look: Look,
    pub enabled: bool,
    /// 0 = as wide as the text.
    pub width: f32,
}

impl<'a> Button<'a> {
    pub fn new(text: &'a str) -> Self {
        Self {
            text,
            icon: None,
            look: Look::Plain,
            enabled: true,
            width: 0.0,
        }
    }

    pub fn look(mut self, look: Look) -> Self {
        self.look = look;
        self
    }

    pub fn icon(mut self, icon: Icon) -> Self {
        self.icon = Some(icon);
        self
    }

    pub fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub fn width(mut self, width: f32) -> Self {
        self.width = width;
        self
    }

    pub fn show(self, ui: &mut Ui, id: impl egui::AsIdSalt) -> Response {
        let p = palette(ui);
        let (mut fill, mut ink) = match self.look {
            Look::Plain => (p.sunk, p.ink),
            Look::Main => (p.btn, p.on),
            Look::Red => (p.sunk, p.late),
        };
        let galley = line(
            ui,
            self.text,
            15.0,
            Weight::Semi,
            Color32::PLACEHOLDER,
            600.0,
        );
        let gap = self.icon.map_or(0.0, |_| 27.0);
        let content = galley.size().x + gap;
        let size = vec2((content + 36.0).max(self.width), PRESS);
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        let sense = match self.enabled {
            true => Sense::click(),
            false => Sense::hover(),
        };
        let r = ui.interact(rect, Id::NULL.with(id), sense);
        let (enabled, name) = (self.enabled && ui.is_enabled(), self.text);
        r.widget_info(|| WidgetInfo::labeled(Role::Button, enabled, name));
        if !ui.is_rect_visible(rect) {
            return r;
        }
        if !self.enabled {
            (fill, ink) = (mix(p.sur, fill, 0.45), mix(p.sur, ink, 0.45));
        } else if r.is_pointer_button_down_on() {
            fill = mix(fill, p.ink, 0.2);
        } else if r.hovered() {
            fill = mix(
                fill,
                p.ink,
                if self.look == Look::Main { 0.14 } else { 0.08 },
            );
        }
        ui.painter().rect_filled(rect, BUTTON_RADIUS, fill);
        let left = rect.center().x - content / 2.0;
        if let Some(i) = self.icon {
            icon(ui, i, pos2(left + 9.0, rect.center().y), 18.0, ink);
        }
        let at = pos2(left + gap, rect.center().y - galley.size().y / 2.0);
        ui.painter().galley(at, galley, ink);
        focus_ring(ui, &r, BUTTON_RADIUS);
        r
    }

    /// `show`, and whether it was pressed.
    pub fn clicked(self, ui: &mut Ui, id: impl egui::AsIdSalt) -> bool {
        self.show(ui, id).clicked()
    }
}

/// A switch; `name` is what a screen reader says.
pub(crate) fn toggle(ui: &mut Ui, on: &mut bool, name: &str) -> Response {
    let p = palette(ui);
    let (rect, _) = ui.allocate_exact_size(vec2(52.0, 32.0), Sense::hover());
    let mut r = ui.interact(rect, Id::NULL.with(("switch", name)), Sense::click());
    if r.clicked() {
        *on = !*on;
        r.mark_changed();
    }
    let state = *on;
    r.widget_info(|| WidgetInfo::selected(Role::CheckBox, ui.is_enabled(), state, name));
    let way = ui.ctx().animate_bool_responsive(r.id, state);
    let painter = ui.painter();
    painter.rect_filled(rect, 16.0, mix(p.off, p.btn, way));
    let knob = pos2(rect.left() + 16.0 + 20.0 * way, rect.center().y);
    painter.circle_filled(knob, 12.0, mix(Color32::WHITE, p.on, way));
    focus_ring(ui, &r, 16);
    r
}

/// A list to pick from, as wide as `width`.
pub(crate) fn select(
    ui: &mut Ui,
    id: &str,
    name: &str,
    shown: &str,
    width: f32,
    items: impl FnOnce(&mut Ui),
) -> Response {
    let ink = palette(ui).ink;
    ui.scope(|ui| {
        ui.spacing_mut().interact_size.y = PRESS;
        for w in {
            let w = &mut ui.visuals_mut().widgets;
            [&mut w.inactive, &mut w.hovered, &mut w.active, &mut w.open]
        } {
            w.corner_radius = BUTTON_RADIUS.into();
        }
        let chevron = move |ui: &Ui, r: Rect, _: &egui::style::WidgetVisuals, _: bool| {
            let m = r.center();
            let points = vec![
                m + vec2(-4.0, -2.0),
                m + vec2(0.0, 2.0),
                m + vec2(4.0, -2.0),
            ];
            ui.painter().add(Shape::line(points, Stroke::new(2.0, ink)));
        };
        let r = egui::ComboBox::from_id_salt(id)
            .selected_text(text(shown, 15.0, Weight::Semi, ink))
            .width(width)
            .icon(chevron)
            .show_ui(ui, |ui| {
                ui.spacing_mut().interact_size.y = 36.0;
                items(ui);
            })
            .response;
        r.widget_info(|| WidgetInfo::labeled(Role::ComboBox, true, name));
        r
    })
    .inner
}

/// The top of a page: the sentence, the line under it, and controls at the right edge, or under it in a narrow window.
pub(crate) fn head(ui: &mut Ui, title: &str, about: &str, controls: impl FnOnce(&mut Ui)) {
    let p = palette(ui);
    let narrow = ui.available_width() < NARROW - 32.0;
    let (size, small) = if narrow { (25.0, 15.0) } else { (32.0, 16.0) };
    let words = |ui: &mut Ui, width: f32| {
        let title = wrapped(ui, title, size, Weight::Bold, p.ink, width);
        let about = wrapped(ui, about, small, Weight::Regular, p.mut_, width);
        let height = title.size().y + 5.0 + about.size().y;
        let (rect, r) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
        r.widget_info(|| WidgetInfo::labeled(Role::Label, true, title.text()));
        let top = title.size().y;
        put(ui, rect.min, Align2::LEFT_TOP, title);
        put(ui, rect.min + vec2(0.0, top + 5.0), Align2::LEFT_TOP, about);
    };
    ui.spacing_mut().item_spacing = vec2(14.0, 12.0);
    if narrow {
        ui.spacing_mut().item_spacing.y = 0.0;
        words(ui, ui.available_width());
        let mut under = ui.available_rect_before_wrap();
        under.min.y += 14.0;
        let mut row = ui.new_child(UiBuilder::new().max_rect(under));
        row.spacing_mut().item_spacing.y = 12.0;
        let used = row.horizontal_wrapped(controls).response.rect;
        // A page without controls has no empty line.
        if used.width() > 1.0 {
            ui.add_space(14.0 + used.height());
        }
        return;
    }
    // The controls first: the words get what is left.
    let start = ui.cursor().min;
    let full = ui.available_width();
    let row = Rect::from_min_size(start, vec2(full, 64.0));
    let mut right = ui.new_child(
        UiBuilder::new()
            .max_rect(row)
            .layout(Layout::right_to_left(Align::Center)),
    );
    controls(&mut right);
    ui.spacing_mut().item_spacing.y = 0.0;
    let used = match right.min_rect().width() {
        w if w < 1.0 => 0.0,
        w => w + 14.0,
    };
    words(ui, full - used);
    let below = row.bottom() - ui.min_rect().bottom();
    if below > 0.0 {
        ui.add_space(below);
    }
}

/// The heading of a group: its name and, muted, what there is to say about it.
pub(crate) fn title(ui: &mut Ui, name: &str, about: &str) {
    let p = palette(ui);
    let width = ui.available_width();
    let parts = [
        (name, 18.0, Weight::Bold, p.ink),
        ("  ", 15.0, Weight::Regular, p.mut_),
        (about, 15.0, Weight::Regular, p.mut_),
    ];
    let parts = if about.is_empty() {
        &parts[..1]
    } else {
        &parts[..]
    };
    let galley = layout(ui, parts, width - 4.0, 1);
    let (rect, r) = ui.allocate_exact_size(vec2(width, 27.0), Sense::hover());
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, name));
    put(
        ui,
        rect.left_top() + vec2(2.0, 0.0),
        Align2::LEFT_TOP,
        galley,
    );
}

/// A box on the page; its rows fill it from edge to edge.
pub(crate) fn boxed(ui: &mut Ui, rows: impl FnOnce(&mut Ui)) {
    Frame::new()
        .fill(palette(ui).sur)
        .corner_radius(BOX_RADIUS)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.spacing_mut().item_spacing.y = 0.0;
            rows(ui);
        });
}

/// A heading with its box, and the space before the next group.
pub(crate) fn group(ui: &mut Ui, name: &str, about: &str, rows: impl FnOnce(&mut Ui)) {
    ui.spacing_mut().item_spacing.y = 0.0;
    title(ui, name, about);
    boxed(ui, rows);
    ui.add_space(22.0);
}

/// The line between two rows of a box.
pub(crate) fn divider(ui: &Ui, row: Rect) {
    let x = row.left() + PAD..=row.right() - PAD;
    let stroke = Stroke::new(1.0, palette(ui).line);
    ui.painter().hline(x, row.top(), stroke);
}

/// One row of a box: a name, a smaller line under it and `control` at the right edge, which gets at most `room`. The
/// control goes under the words when the row is too narrow for both. Returns the id of the name, to label the control.
pub(crate) fn row(
    ui: &mut Ui,
    name: &str,
    help: &str,
    room: f32,
    control: impl FnOnce(&mut Ui, Id),
) {
    let color = palette(ui).mut_;
    row_colored(ui, name, (help, color), room, control);
}

pub(crate) fn row_colored(
    ui: &mut Ui,
    name: &str,
    help: (&str, Color32),
    room: f32,
    control: impl FnOnce(&mut Ui, Id),
) {
    let p = palette(ui);
    let first = ui.min_rect().height() < 1.0;
    let full = ui.available_width();
    let beside = full - 2.0 * PAD - room - 16.0;
    let stacked = room > 0.0 && beside < 170.0;
    let width = if stacked || room <= 0.0 {
        full - 2.0 * PAD
    } else {
        beside
    };
    let name_text = wrapped(ui, name, 15.0, Weight::Semi, p.ink, width);
    let help_text =
        (!help.0.is_empty()).then(|| wrapped(ui, help.0, 14.0, Weight::Regular, help.1, width));
    let words = name_text.size().y + help_text.as_ref().map_or(0.0, |h| h.size().y);
    let height = if stacked {
        words + 16.0 + PRESS + 8.0
    } else {
        (words + 16.0).max(60.0)
    };
    let (rect, _) = ui.allocate_exact_size(vec2(full, height), Sense::hover());
    if !first {
        divider(ui, rect);
    }
    let inner = rect.shrink2(vec2(PAD, 8.0));
    let top = if stacked {
        inner.top()
    } else {
        inner.center().y - words / 2.0
    };
    let id = ui.scope_id().with(("row", name));
    let label = Rect::from_min_size(pos2(inner.left(), top), vec2(width, words));
    let r = ui.interact(label, id, Sense::hover());
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, name));
    let below = top + name_text.size().y;
    put(ui, pos2(inner.left(), top), Align2::LEFT_TOP, name_text);
    if let Some(h) = help_text {
        put(ui, pos2(inner.left(), below), Align2::LEFT_TOP, h);
    }
    if room <= 0.0 {
        return;
    }
    let (place, layout) = if stacked {
        let at = Rect::from_min_max(pos2(inner.left(), inner.bottom() - PRESS), inner.max);
        (at, Layout::left_to_right(Align::Center))
    } else {
        let at = Rect::from_min_max(pos2(inner.right() - room, inner.top()), inner.max);
        (at, Layout::right_to_left(Align::Center))
    };
    let mut right = ui.new_child(UiBuilder::new().max_rect(place).layout(layout));
    right.spacing_mut().item_spacing.x = 10.0;
    control(&mut right, id);
}

/// A row that only says something, with a value at the right edge.
pub(crate) fn value_row(ui: &mut Ui, name: &str, help: &str, value: &str) {
    let p = palette(ui);
    let galley = line(
        ui,
        value,
        15.0,
        Weight::Semi,
        p.ink,
        ui.available_width() / 2.0,
    );
    row(ui, name, help, galley.size().x.max(1.0), |ui, _| {
        ui.add(egui::Label::new(galley));
    });
}

/// A row with a switch; true when it was pressed.
pub(crate) fn switch_row(ui: &mut Ui, name: &str, help: &str, on: &mut bool) -> bool {
    let mut changed = false;
    row(ui, name, help, 52.0, |ui, _| {
        changed = toggle(ui, on, name).changed();
    });
    changed
}

/// A line that needs a look, in its own tinted box: a swatch, bold words, a muted rest. With `open` it is a button with
/// an arrow. True when it was pressed.
pub(crate) fn note(
    ui: &mut Ui,
    id: &str,
    color: Color32,
    bold: &str,
    rest: &str,
    open: bool,
) -> bool {
    let p = palette(ui);
    let full = ui.available_width();
    let width = full - 44.0 - if open { 46.0 } else { 18.0 };
    let parts = [
        (bold, 15.0, Weight::Semi, p.ink),
        (" ", 15.0, Weight::Regular, p.mut_),
        (rest, 15.0, Weight::Regular, p.mut_),
    ];
    let galley = layout(ui, &parts, width, usize::MAX);
    let height = (galley.size().y + 16.0).max(46.0);
    let (rect, _) = ui.allocate_exact_size(vec2(full, height), Sense::hover());
    let sense = if open { Sense::click() } else { Sense::hover() };
    let r = ui.interact(rect, Id::NULL.with(("note", id)), sense);
    let kind = if open { Role::Button } else { Role::Label };
    r.widget_info(|| WidgetInfo::labeled(kind, true, galley.text()));
    let share = if open && r.hovered() { 0.22 } else { 0.15 };
    ui.painter()
        .rect_filled(rect, BOX_RADIUS, mix(p.sur, color, share));
    swatch(ui, pos2(rect.left() + 24.0, rect.center().y), color);
    put(
        ui,
        pos2(rect.left() + 44.0, rect.center().y),
        Align2::LEFT_CENTER,
        galley,
    );
    if open {
        let at = pos2(rect.right() - 24.0, rect.center().y);
        icon(ui, Icon::Next, at, 20.0, p.ink);
    }
    focus_ring(ui, &r, BOX_RADIUS);
    ui.add_space(14.0);
    r.clicked()
}

/// What a list says when there is nothing in it.
pub(crate) fn empty(ui: &mut Ui, title: &str, about: &str) {
    let p = palette(ui);
    boxed(ui, |ui| {
        let width = ui.available_width() - 48.0;
        let title = wrapped(ui, title, 18.0, Weight::Bold, p.ink, width);
        let about = wrapped(ui, about, 15.0, Weight::Regular, p.mut_, width);
        let words = title.size().y + 8.0 + about.size().y;
        let (rect, _) =
            ui.allocate_exact_size(vec2(ui.available_width(), words + 68.0), Sense::hover());
        let top = pos2(rect.center().x, rect.top() + 34.0);
        let below = top + vec2(0.0, title.size().y + 8.0);
        put(ui, top, Align2::CENTER_TOP, title);
        put(ui, below, Align2::CENTER_TOP, about);
    });
}

/// Fixed-width text in a sunk box: a command, a test file.
pub(crate) fn code(ui: &mut Ui, text: &str) -> Response {
    let p = palette(ui);
    let width = ui.available_width();
    let mut format = egui::TextFormat::simple(egui::FontId::monospace(13.0), p.ink);
    format.line_height = Some(20.0);
    format.valign = Align::Center;
    let mut job = egui::text::LayoutJob::single_section(text.to_string(), format);
    job.wrap.max_width = width - 24.0;
    let galley = ui.painter().layout_job(job);
    let size = vec2(width, galley.size().y + 20.0);
    let (rect, r) = ui.allocate_exact_size(size, Sense::hover());
    ui.painter().rect_filled(rect, 12.0, p.sunk);
    put(ui, rect.min + vec2(12.0, 10.0), Align2::LEFT_TOP, galley);
    r
}

/// The corners of row `i` of `n` in a box, for what is painted behind it.
pub(crate) fn corners(first: bool, last: bool) -> CornerRadius {
    let at = |yes: bool| if yes { BOX_RADIUS } else { 0 };
    CornerRadius {
        nw: at(first),
        ne: at(first),
        sw: at(last),
        se: at(last),
    }
}

/// Fills the first `share` of a row, within the rounded corners of its box.
pub(crate) fn fill(ui: &Ui, row: Rect, corners: CornerRadius, share: f32, color: Color32) {
    if share <= 0.0 {
        return;
    }
    let mut part = row;
    part.set_width(row.width() * share.min(1.0));
    ui.painter()
        .with_clip_rect(part.intersect(ui.clip_rect()))
        .rect_filled(row, corners, color);
}

/// A flat bar of parts after each other, each a share of the whole.
pub(crate) fn bar(ui: &mut Ui, height: f32, parts: &[(f32, Color32)]) -> Response {
    let (rect, r) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    let radius = height / 2.0;
    ui.painter().rect_filled(rect, radius, palette(ui).sunk);
    let mut left = rect.left();
    for (share, color) in parts {
        let width = rect.width() * share.clamp(0.0, 1.0);
        let right = (left + width).min(rect.right());
        // A hair of the ground between two parts.
        let part = Rect::from_min_max(
            pos2(left, rect.top()),
            pos2((right - 2.0).max(left), rect.bottom()),
        );
        ui.painter()
            .with_clip_rect(part.intersect(ui.clip_rect()))
            .rect_filled(rect, radius, *color);
        left = right;
    }
    r
}
