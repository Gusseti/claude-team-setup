//! The window: a side bar with the four pages, the page itself, and what makes it a tray app: closing hides the window,
//! `--hidden` starts it hidden, and a failed start (a taken port) is explained in the window with a Try again button.
use crate::tray;
use crate::{ui, Core, Options, PAGES};
use egui::{Color32, RichText};

/// Width of the side bar.
const NAV: f32 = 168.0;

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

    fn nav(&mut self, ui: &mut egui::Ui) {
        ui.add_space(6.0);
        ui.label(
            RichText::new("Testdeck")
                .size(16.0)
                .strong()
                .color(crate::style::TEXT),
        );
        ui.label(
            RichText::new(status_line(self.core.as_ref()))
                .small()
                .color(crate::style::MUTED),
        );
        ui.add_space(12.0);
        for (i, name) in PAGES.iter().enumerate() {
            let selected = self.page == i;
            let text = RichText::new(*name).color(if selected {
                Color32::WHITE
            } else {
                crate::style::TEXT
            });
            let button = egui::Button::new(text)
                .fill(if selected {
                    crate::style::SELECTED_BG
                } else {
                    Color32::TRANSPARENT
                })
                .stroke(egui::Stroke::new(
                    1.0,
                    if selected {
                        crate::style::ACCENT
                    } else {
                        Color32::TRANSPARENT
                    },
                ))
                .min_size(egui::vec2(ui.available_width(), 30.0));
            if ui.add(button).clicked() {
                self.page = i;
            }
        }
    }
}

/// "2 running, 1 queued" for the side bar.
fn status_line(core: Option<&Core>) -> String {
    let Some(core) = core else {
        return "Not running".into();
    };
    let c = core.shared.lock();
    let mut line = format!(
        "{} running, {} queued",
        c.sched.running.len(),
        c.sched.queue.len()
    );
    if c.sched.paused {
        line.push_str(", paused");
    }
    line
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

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let nav_frame = egui::Frame::new()
            .fill(crate::style::BAR_BG)
            .inner_margin(egui::Margin::symmetric(10, 8));
        egui::Panel::left("nav")
            .exact_size(NAV)
            .resizable(false)
            .frame(nav_frame)
            .show(ui, |ui| self.nav(ui));
        let page_frame = egui::Frame::new()
            .fill(crate::style::WINDOW_BG)
            .inner_margin(egui::Margin::same(14));
        let mut retry = false;
        egui::CentralPanel::default()
            .frame(page_frame)
            .show(ui, |ui| {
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
        // The side bar's counts follow the queue once a second.
        ui.ctx()
            .request_repaint_after(std::time::Duration::from_secs(1));
    }
}
