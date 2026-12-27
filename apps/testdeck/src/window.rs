//! The window: winit's event loop, egui's input and output, and the pixels of `raster` put on the screen with GDI.
//! Closing the window hides it to the tray; while it is hidden nothing is drawn and the pixels are given back.
use crate::app::App;
use crate::raster::Canvas;
use crate::{icon, tray, Options};
use anyhow::anyhow;
use egui::{ViewportId, ViewportInfo};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    GetDC, ReleaseDC, SetDIBitsToDevice, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use winit::application::ApplicationHandler;
use winit::event::WindowEvent;
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::platform::windows::WindowExtWindows;
use winit::window::{Window, WindowId};

/// The shortest time between two frames, about 60 a second.
const FRAME: Duration = Duration::from_millis(16);

/// egui wants a new frame at `at`; it asked after `pass` frames.
struct Repaint {
    at: Instant,
    pass: u64,
}

struct Open {
    window: Window,
    hwnd: isize,
    input: egui_winit::State,
    info: ViewportInfo,
    app: App,
    canvas: Canvas,
    /// winit was told that the window is visible. The tray shows it without winit, which would hide it again.
    told_visible: bool,
    last: Option<Instant>,
    next: Option<Instant>,
}

struct Handler {
    ctx: egui::Context,
    /// What the window is made from, until it is there.
    start: Option<(Options, bool)>,
    open: Option<Open>,
    error: Option<anyhow::Error>,
}

/// Opens the window (in the tray with `hidden`) and runs until the program ends.
pub fn run(opts: Options, hidden: bool) -> anyhow::Result<()> {
    let events = EventLoop::<Repaint>::with_user_event().build()?;
    let ctx = egui::Context::default();
    let proxy = events.create_proxy();
    ctx.set_request_repaint_callback(move |info| {
        if let Some(at) = Instant::now().checked_add(info.delay) {
            let pass = info.current_cumulative_pass_nr;
            let _ = proxy.send_event(Repaint { at, pass });
        }
    });
    let mut handler = Handler {
        ctx,
        start: Some((opts, hidden)),
        open: None,
        error: None,
    };
    events.run_app(&mut handler)?;
    handler.error.map_or(Ok(()), Err)
}

impl Open {
    fn new(
        ctx: &egui::Context,
        events: &ActiveEventLoop,
        opts: Options,
        hidden: bool,
    ) -> anyhow::Result<Self> {
        let picture = egui::IconData {
            rgba: icon::rgba(64),
            width: 64,
            height: 64,
        };
        let builder = egui::ViewportBuilder::default()
            .with_title(tray::TITLE)
            .with_icon(picture)
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([400.0, 480.0])
            .with_visible(false);
        let window = egui_winit::create_window(ctx, events, &builder)?;
        let big = winit::window::Icon::from_rgba(icon::rgba(64), 64, 64)?;
        window.set_taskbar_icon(Some(big));
        let mut info = ViewportInfo::default();
        egui_winit::update_viewport_info(&mut info, ctx, &window, true);
        let input = egui_winit::State::new(
            ctx.clone(),
            ViewportId::ROOT,
            events,
            Some(window.scale_factor() as f32),
            window.theme(),
            None,
        );
        let hwnd = tray::find_window()?;
        let app = App::new(ctx, opts, hwnd)?;
        // A failed start is explained in the window, so it opens then.
        let show = !hidden || app.failed();
        if show {
            window.set_visible(true);
        }
        Ok(Self {
            window,
            hwnd,
            input,
            info,
            app,
            canvas: Canvas::default(),
            told_visible: show,
            last: None,
            next: None,
        })
    }

    /// Whether somebody can see the window.
    fn seen(&self) -> bool {
        tray::is_visible(self.hwnd) && self.window.is_minimized() != Some(true)
    }

    fn plan(&mut self, at: Instant) {
        let at = self.last.map_or(at, |last| at.max(last + FRAME));
        self.next = Some(self.next.map_or(at, |next| next.min(at)));
    }

    fn frame(&mut self, ctx: &egui::Context, events: &ActiveEventLoop) {
        let size = self.window.inner_size();
        if !self.seen() || size.width == 0 || size.height == 0 {
            self.canvas.release();
            return;
        }
        if !self.told_visible {
            self.window.set_visible(true);
            self.told_visible = true;
        }
        self.last = Some(Instant::now());
        self.next = None;
        let mut input = self.input.take_egui_input(&self.window);
        egui_winit::update_viewport_info(&mut self.info, ctx, &self.window, false);
        input.viewports.insert(ViewportId::ROOT, self.info.clone());
        let output = ctx.run_ui(input, |ui| self.app.ui(ui));
        self.input.handle_platform_output_with_event_loop(
            &self.window,
            events,
            output.platform_output,
        );
        let commands = output
            .viewport_output
            .into_values()
            .flat_map(|v| v.commands);
        egui_winit::process_viewport_commands(
            ctx,
            &mut self.info,
            commands,
            &self.window,
            &mut Vec::new(),
        );
        let scale = output.pixels_per_point;
        let shapes = ctx.tessellate(output.shapes, scale);
        let size = [size.width as usize, size.height as usize];
        if self.canvas.size != size {
            // egui gives a panel the height it had in the frame before, so a new width is right in the second frame.
            self.plan(Instant::now());
        }
        self.canvas
            .paint(size, scale, output.textures_delta, &shapes);
        show(self.hwnd, &self.canvas);
    }
}

/// Puts the pixels in the window.
fn show(hwnd: isize, canvas: &Canvas) {
    let [width, height] = canvas.size.map(|n| n as i32);
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // Negative: the top row is first.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let hwnd = Some(HWND(hwnd as *mut core::ffi::c_void));
    // SAFETY: the buffer holds exactly width * height pixels of 4 bytes, as `info` says.
    unsafe {
        let dc = GetDC(hwnd);
        SetDIBitsToDevice(
            dc,
            0,
            0,
            width as u32,
            height as u32,
            0,
            0,
            0,
            height as u32,
            canvas.pixels.as_ptr().cast(),
            &info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(hwnd, dc);
    }
}

impl ApplicationHandler<Repaint> for Handler {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        let Some((opts, hidden)) = self.start.take() else {
            return;
        };
        match Open::new(&self.ctx, events, opts, hidden) {
            Ok(open) => self.open = Some(open),
            Err(e) => {
                self.error = Some(anyhow!("cannot open the window: {e:#}"));
                events.exit();
            }
        }
    }

    fn user_event(&mut self, _: &ActiveEventLoop, wish: Repaint) {
        let pass = self.ctx.cumulative_pass_nr_for(ViewportId::ROOT);
        // An older wish was met by a frame since.
        if let (Some(open), true) = (&mut self.open, pass <= wish.pass + 1) {
            open.plan(wish.at);
        }
    }

    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        let Some(open) = &mut self.open else { return };
        match event {
            WindowEvent::RedrawRequested => open.frame(&self.ctx, events),
            WindowEvent::CloseRequested => {
                tray::show(open.hwnd, false);
                open.canvas.release();
            }
            event => {
                if open.input.on_window_event(&open.window, &event).repaint {
                    open.plan(Instant::now());
                }
                // While the edge is dragged Windows runs its own loop, without `about_to_wait`.
                if matches!(event, WindowEvent::Resized(_)) {
                    open.window.request_redraw();
                }
            }
        }
    }

    fn about_to_wait(&mut self, events: &ActiveEventLoop) {
        let Some(open) = &mut self.open else { return };
        if open.next.is_some_and(|at| at <= Instant::now()) {
            open.next = None;
            // Windows asks for a frame itself when the window is shown again.
            if open.seen() {
                open.window.request_redraw();
            }
        }
        events.set_control_flow(open.next.map_or(ControlFlow::Wait, ControlFlow::WaitUntil));
    }
}
