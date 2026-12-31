use crate::tray;
use crate::{ui, Core, Options, PAGES};
use egui::{vec2, Align2, Id, Role, Sense, Ui, WidgetInfo};
use ui::theme::{self, Weight};

pub struct App {
    opts: Options,
    core: Option<Core>,
    /// Why Slipway is not running; shown in place of the pages.
    error: Option<String>,
    pages: Option<ui::TestdeckApp>,
    page: usize,
}

impl App {
    pub fn new(ctx: &egui::Context, opts: Options, hwnd: isize) -> anyhow::Result<Self> {
        crate::style::apply(ctx);
        tray::install(ctx.clone(), hwnd)?;
        let mut app = Self {
            opts,
            core: None,
            error: None,
            pages: None,
            page: 0,
        };
        app.start();
        Ok(app)
    }

    /// Whether the queue did not start; the window says why.
    pub fn failed(&self) -> bool {
        self.error.is_some()
    }

    /// Starts the queue; a failure becomes the message of the window, not an exit.
    fn start(&mut self) {
        match crate::start(&self.opts) {
            Ok(core) => {
                tray::set_shared(Some(core.shared.clone()));
                self.core = Some(core);
                self.error = None;
            }
            Err(e) => {
                eprintln!("slipway: {e:#}");
                tray::set_shared(None);
                self.core = None;
                self.pages = None;
                self.error = Some(format!("{e:#}"));
            }
        }
    }

    /// The bar: the name, the pages and the controls of the page, which go under them in a narrow window.
    fn bar(&mut self, ui: &mut Ui) {
        let p = theme::palette(ui);
        let narrow = ui.available_width() < theme::NARROW - 32.0;
        ui.spacing_mut().item_spacing = vec2(0.0, 0.0);
        ui.horizontal(|ui| {
            let word = theme::line(ui, tray::TITLE, 16.0, Weight::Extra, p.ink, 200.0);
            let size = vec2(word.size().x + 16.0, theme::PRESS);
            let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
            theme::put(ui, rect.left_center(), Align2::LEFT_CENTER, word);
            self.nav(ui, 13.0, if narrow { 10.0 } else { 16.0 });
            if !narrow {
                self.controls(ui);
            }
        });
        if narrow {
            self.controls(ui);
        }
    }

    fn controls(&mut self, ui: &mut Ui) {
        if let Some(pages) = &self.pages {
            pages.controls(ui, self.page);
        }
    }

    fn nav(&mut self, ui: &mut Ui, size: f32, gap: f32) {
        let p = theme::palette(ui);
        for (i, name) in PAGES.iter().enumerate() {
            let on = self.page == i;
            let (weight, ink) = match on {
                true => (Weight::Semi, p.ink),
                false => (Weight::Regular, p.mut_),
            };
            let galley = theme::line(ui, name, size, weight, ink, 200.0);
            let width = galley.size().x;
            let space = if i + 1 < PAGES.len() { gap } else { 0.0 };
            let (rect, _) = ui.allocate_exact_size(vec2(width, theme::PRESS), Sense::hover());
            ui.add_space(space);
            let r = ui.interact(rect, Id::NULL.with(("page", i)), Sense::click());
            r.widget_info(|| WidgetInfo::selected(Role::Button, true, on, *name));
            theme::put(ui, rect.left_center(), Align2::LEFT_CENTER, galley);
            if on || r.hovered() {
                let mut line = rect;
                line.set_top(rect.bottom() - 4.0);
                line.set_bottom(rect.bottom() - 2.0);
                let color = if on { p.btn } else { p.line };
                ui.painter().rect_filled(line, 1.0, color);
            }
            theme::focus_ring(ui, &r, 8);
            if r.clicked() {
                self.page = i;
                ui.ctx().request_repaint();
            }
        }
    }

    /// One frame: the bar and the page under it.
    pub fn ui(&mut self, ui: &mut Ui) {
        if let Some(core) = &self.core {
            let look = core.shared.lock().config.look;
            crate::style::set_look(ui.ctx(), look);
        }
        if let (Some(core), None) = (&self.core, &self.pages) {
            let (shared, history) = (core.shared.clone(), core.history.clone());
            self.pages = Some(ui::TestdeckApp::new(shared, history));
        }
        let p = theme::palette(ui);
        let narrow = ui.available_width() < theme::NARROW;
        let side = if narrow { 10 } else { 14 };
        let margin = egui::Margin {
            left: side,
            right: side,
            top: 6,
            bottom: 0,
        };
        let bar = egui::Frame::new().fill(p.bg).inner_margin(margin);
        egui::Panel::top("bar")
            .resizable(false)
            .show_separator_line(false)
            .frame(bar)
            .show(ui, |ui| self.bar(ui));
        let margin = egui::Margin { top: 4, ..margin };
        let page = egui::Frame::new().fill(p.bg).inner_margin(margin);
        let mut retry = false;
        egui::CentralPanel::default().frame(page).show(ui, |ui| {
            if let Some(e) = &self.error {
                retry = ui::error_card(ui, e);
                return;
            }
            let Some(core) = &self.core else { return };
            let broker_error = core.broker_error.lock().ok().and_then(|e| e.clone());
            let Some(app) = &mut self.pages else { return };
            let page = self.page;
            app.show(ui, page, broker_error.as_deref());
            if let Some(p) = app.take_page() {
                self.page = p;
            }
        });
        if retry {
            self.start();
            ui.ctx().request_repaint();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_page_name_fits_the_narrowest_window() {
        let ctx = egui::Context::default();
        crate::style::apply(&ctx);
        let size = vec2(400.0, 480.0);
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(Default::default(), size)),
            ..Default::default()
        };
        let room = size.x - 20.0;
        for (page, name) in PAGES.iter().enumerate() {
            let mut app = App {
                opts: Options::default(),
                core: None,
                error: None,
                pages: None,
                page,
            };
            let mut width = 0.0;
            for _ in 0..2 {
                let mut output = ctx.run_ui(input.clone(), |ui| {
                    ui.set_max_width(room);
                    width = ui.scope(|ui| app.bar(ui)).response.rect.width();
                });
                output.textures_delta.clear();
            }
            assert!(width <= room, "{name}: {width} of {room}");
        }
    }
}
