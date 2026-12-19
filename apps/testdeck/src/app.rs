//! The window: a bar with the four pages and the test load, the page itself, and what makes it a tray app: closing hides the window,
//! `--hidden` starts it hidden, and a failed start (a taken port) is explained in the window with a Try again button.
use crate::tray;
use crate::{ui, Core, Options, PAGES};
use egui::{vec2, Align, Align2, Id, Layout, Role, Sense, Ui, UiBuilder, WidgetInfo};
use ui::theme::{self, Weight};

pub struct App {
    opts: Options,
    core: Option<Core>,
    /// Why Testdeck is not running; shown in place of the pages.
    error: Option<String>,
    pages: Option<ui::TestdeckApp>,
    page: usize,
    hwnd: isize,
    /// `--hidden`: the window goes to the tray as soon as eframe has shown it. A failed start keeps it open.
    hide_first: bool,
}

impl App {
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        opts: Options,
        hide: bool,
    ) -> anyhow::Result<Self> {
        crate::style::apply(&cc.egui_ctx);
        let hwnd = tray::find_window()?;
        tray::install(cc.egui_ctx.clone(), hwnd)?;
        let mut app = Self {
            opts,
            core: None,
            error: None,
            pages: None,
            page: 0,
            hwnd,
            hide_first: false,
        };
        app.start();
        app.hide_first = hide && app.error.is_none();
        Ok(app)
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
                eprintln!("testdeck: {e:#}");
                tray::set_shared(None);
                self.core = None;
                self.pages = None;
                self.error = Some(format!("{e:#}"));
            }
        }
    }

    /// The bar: the name, the pages and, when there is room, the test load.
    fn bar(&mut self, ui: &mut Ui) {
        let p = theme::palette(ui);
        let narrow = ui.available_width() < theme::NARROW - 32.0;
        ui.spacing_mut().item_spacing = vec2(0.0, 0.0);
        let word = theme::line(ui, "Testdeck", 21.0, Weight::Extra, p.ink, 200.0);
        let word_size = word.size();
        if narrow {
            let size = vec2(word_size.x, 28.0);
            let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
            theme::put(ui, rect.min, Align2::LEFT_TOP, word);
            ui.horizontal(|ui| self.nav(ui, 15.0, 20.0));
            return;
        }
        ui.horizontal(|ui| {
            let size = vec2(word_size.x + 30.0, theme::PRESS);
            let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
            theme::put(ui, rect.left_center(), Align2::LEFT_CENTER, word);
            self.nav(ui, 16.0, 24.0);
            let Some(core) = &self.core else { return };
            let rest = UiBuilder::new()
                .max_rect(ui.available_rect_before_wrap())
                .layout(Layout::right_to_left(Align::Center));
            let mut ui = ui.new_child(rest);
            let before = core.shared.lock().config.clone();
            let mut config = before.clone();
            ui::load_select(&mut ui, "test-load", &mut config, 97.0);
            ui.add_space(10.0);
            ui.label(theme::text("Test load", 15.0, Weight::Regular, p.mut_));
            if config != before {
                if let Err(e) = core.shared.set_config(config) {
                    eprintln!("testdeck: cannot save config.toml: {e:#}");
                }
            }
        });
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
                line.set_top(rect.bottom() - 6.0);
                line.set_bottom(rect.bottom() - 3.0);
                let color = if on { p.btn } else { p.line };
                ui.painter().rect_filled(line, 1.5, color);
            }
            theme::focus_ring(ui, &r, 8);
            if r.clicked() {
                self.page = i;
                ui.ctx().request_repaint();
            }
        }
    }
}

impl eframe::App for App {
    /// Runs also while the window is hidden: closing the window hides it, it never ends the program.
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        if ctx.input(|i| i.viewport().close_requested()) {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            tray::show(self.hwnd, false);
        }
        // eframe shows the window after its first painted frame, so `--hidden` hides it on the first update after that.
        if self.hide_first {
            if tray::is_visible(self.hwnd) {
                tray::show(self.hwnd, false);
                self.hide_first = false;
            } else {
                ctx.request_repaint();
            }
        }
    }

    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        if let Some(core) = &self.core {
            let look = core.shared.lock().config.look;
            crate::style::set_look(ui.ctx(), look);
        }
        let p = theme::palette(ui);
        let narrow = ui.available_width() < theme::NARROW;
        let side = if narrow { 16 } else { 28 };
        let margin = egui::Margin {
            left: side,
            right: side,
            top: if narrow { 10 } else { 14 },
            bottom: 0,
        };
        let bar = egui::Frame::new().fill(p.bg).inner_margin(margin);
        egui::Panel::top("bar")
            .resizable(false)
            .show_separator_line(false)
            .frame(bar)
            .show(ui, |ui| self.bar(ui));
        let margin = egui::Margin {
            top: if narrow { 10 } else { 14 },
            ..margin
        };
        let page = egui::Frame::new().fill(p.bg).inner_margin(margin);
        let mut retry = false;
        egui::CentralPanel::default().frame(page).show(ui, |ui| {
            if let Some(e) = &self.error {
                retry = ui::error_card(ui, e);
                return;
            }
            let Some(core) = &self.core else { return };
            let broker_error = core.broker_error.lock().ok().and_then(|e| e.clone());
            let (shared, history) = (core.shared.clone(), core.history.clone());
            let page = self.page;
            let app = self
                .pages
                .get_or_insert_with(|| ui::TestdeckApp::new(shared, history));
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
