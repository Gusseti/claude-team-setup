//! The group Steps of the Jobs page: each running command that said its steps, with what is done, what runs and what
//! comes after, in order.
use super::clock;
use super::theme::{self, line, put, Icon, Weight};
use crate::steps::{Is, Plan};
use egui::{pos2, vec2, Align2, Role, Sense, Stroke, Ui, WidgetInfo};

/// The height of the row that names the command, and of the row of a step.
const HEAD: f32 = 26.0;
const STEP: f32 = 20.0;
/// The space a step keeps for its mark.
const MARK: f32 = 20.0;

pub(super) fn show(ui: &mut Ui, plans: &[&Plan], now: f64) {
    theme::title(ui, "Steps", "of each command that runs, in order");
    theme::boxed(ui, |ui| {
        for (i, plan) in plans.iter().enumerate() {
            head(ui, plan, i > 0, now);
            for (step, words) in plan.rows(now) {
                row(ui, &step.name, step.is, step.with, &words);
            }
            ui.add_space(4.0);
        }
    });
    ui.add_space(8.0);
}

/// The command: its title, its team and how long ago it began.
fn head(ui: &mut Ui, plan: &Plan, line_above: bool, now: f64) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let (rect, r) = ui.allocate_exact_size(vec2(width, HEAD), Sense::hover());
    if line_above {
        theme::divider(ui, rect);
    }
    let room = width - 2.0 * theme::PAD;
    let time = clock(now - plan.since);
    let time = line(ui, &time, 13.0, Weight::Regular, p.mut_, room * 0.3);
    let left = room - time.size().x - 10.0;
    let team = line(ui, &plan.team, 13.0, Weight::Regular, p.mut_, left * 0.4);
    let most = left - team.size().x - 8.0;
    let title = line(ui, &plan.title, 13.0, Weight::Semi, p.ink, most);
    let said = format!("{}, {}", plan.title, plan.team);
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, &said));
    let at = pos2(rect.left() + theme::PAD, rect.center().y);
    let after = vec2(title.size().x + 8.0, 0.0);
    put(ui, at, Align2::LEFT_CENTER, title);
    put(ui, at + after, Align2::LEFT_CENTER, team);
    let end = pos2(rect.right() - theme::PAD, rect.center().y);
    put(ui, end, Align2::RIGHT_CENTER, time);
}

/// One step: a mark, its name and how it is. The words say it too, so the colour is never alone.
fn row(ui: &mut Ui, name: &str, is: Is, with: bool, words: &str) {
    let p = theme::palette(ui);
    let width = ui.available_width();
    let (rect, r) = ui.allocate_exact_size(vec2(width, STEP), Sense::hover());
    let middle = pos2(rect.left() + theme::PAD + 6.0, rect.center().y);
    match is {
        Is::Passed => theme::icon(ui, Icon::Tick, middle, 14.0, p.btn),
        Is::Failed => theme::icon(ui, Icon::Cross, middle, 14.0, p.late),
        Is::Run => theme::icon(ui, Icon::Play, middle, 13.0, p.checks[0]),
        Is::Waiting => {
            let stroke = Stroke::new(1.0, p.mut_);
            ui.painter().circle_stroke(middle, 3.5, stroke);
        }
    }
    let (weight, ink) = match is {
        Is::Failed => (Weight::Semi, p.late),
        Is::Run => (Weight::Semi, p.ink),
        _ => (Weight::Regular, p.mut_),
    };
    let room = width - 2.0 * theme::PAD - MARK;
    let state = line(ui, words, 12.0, weight, ink, room * 0.45);
    let left = room - state.size().x - 10.0;
    let beside = if with { "at the same time" } else { "" };
    let beside = line(ui, beside, 11.0, Weight::Regular, p.mut_, left * 0.4);
    let most = left - beside.size().x - 8.0;
    let ink = if is == Is::Waiting { p.mut_ } else { p.ink };
    let named = line(ui, name, 12.0, Weight::Regular, ink, most);
    let said = match with {
        true => format!("{name}, at the same time, {words}"),
        false => format!("{name}, {words}"),
    };
    r.widget_info(|| WidgetInfo::labeled(Role::Label, true, &said));
    let at = pos2(rect.left() + theme::PAD + MARK, rect.center().y);
    let after = vec2(named.size().x + 8.0, 0.0);
    put(ui, at, Align2::LEFT_CENTER, named);
    put(ui, at + after, Align2::LEFT_CENTER, beside);
    let end = pos2(rect.right() - theme::PAD, rect.center().y);
    put(ui, end, Align2::RIGHT_CENTER, state);
}
