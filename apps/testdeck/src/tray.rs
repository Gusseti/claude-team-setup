//! Tray icon and menu (Open, Pause queue, User mode, the gate answers, Start with Windows, Quit) and the window
//! calls that hide the window instead of closing it.
//!
//! Tray and menu events are handled in the `tray-icon` event handlers, which run on the main thread inside the message
//! loop that eframe pumps. They act on the shared state and on the window through Win32 directly, so they work while
//! the window is hidden and eframe runs no frames.
use crate::state::Shared;
use std::cell::RefCell;
use std::sync::Mutex;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, MessageBoxW,
    SetForegroundWindow, ShowWindow, MB_ICONINFORMATION, MB_OK, SW_HIDE, SW_RESTORE, SW_SHOW,
};

/// Window title and app name; `find_window` looks the eframe window up by it.
pub const TITLE: &str = "Testdeck";

struct Tray {
    icon: TrayIcon,
    user: CheckMenuItem,
    pause: CheckMenuItem,
    autostart: CheckMenuItem,
    allow: MenuItem,
    later: MenuItem,
    tip: String,
}

thread_local! {
    static TRAY: RefCell<Option<Tray>> = const { RefCell::new(None) };
}

/// The running queue the menu acts on; None while Testdeck did not start (the menu then only has Open and Quit).
static SHARED: Mutex<Option<Shared>> = Mutex::new(None);

/// Tells the tray which queue is running (None when there is none).
pub fn set_shared(shared: Option<Shared>) {
    *SHARED.lock().unwrap_or_else(|e| e.into_inner()) = shared;
}

fn shared() -> Option<Shared> {
    SHARED.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Builds the tray on the eframe main thread (which pumps its messages).
pub fn install(ctx: egui::Context, hwnd: isize) -> anyhow::Result<()> {
    let open = MenuItem::new("Open", true, None);
    let user = CheckMenuItem::new("User mode", true, false, None);
    let pause = CheckMenuItem::new("Pause queue", true, false, None);
    let allow = MenuItem::new("Allow waiting gate", false, None);
    let later = MenuItem::new("Gate later (30 min)", false, None);
    let autostart = CheckMenuItem::new("Start with Windows", true, false, None);
    let quit_item = MenuItem::new("Quit", true, None);
    let menu = Menu::new();
    menu.append_items(&[
        &open,
        &user,
        &pause,
        &allow,
        &later,
        &PredefinedMenuItem::separator(),
        &autostart,
        &quit_item,
    ])?;
    let icon = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .with_tooltip(TITLE)
        .with_icon(icon()?)
        .build()?;
    let ids = (
        open.id().clone(),
        user.id().clone(),
        pause.id().clone(),
        quit_item.id().clone(),
        autostart.id().clone(),
    );
    let gate_ids = (allow.id().clone(), later.id().clone());
    TRAY.with(|t| {
        *t.borrow_mut() = Some(Tray {
            icon,
            user,
            pause,
            autostart,
            allow,
            later,
            tip: String::new(),
        })
    });
    sync();

    let c = ctx.clone();
    // The handler only flips state; the check marks follow on the next hover (`sync`), so it never touches a menu item
    // while the menu dispatches that item's click.
    MenuEvent::set_event_handler(Some(move |e: MenuEvent| {
        let s = shared();
        if e.id == ids.0 {
            open_window(hwnd, &c);
        } else if e.id == ids.1 {
            if let Some(s) = &s {
                let on = !s.lock().user_mode_manual;
                s.set_user_mode(on);
            }
        } else if e.id == ids.2 {
            if let Some(s) = &s {
                let paused = !s.lock().sched.paused;
                s.set_paused(paused);
            }
        } else if e.id == ids.4 {
            if let Err(err) = crate::autostart::set(!crate::autostart::is_enabled()) {
                eprintln!("testdeck: cannot change start with Windows: {err:#}");
            }
        } else if e.id == gate_ids.0 || e.id == gate_ids.1 {
            if let Some((t, _)) = s.as_ref().and_then(|s| s.gate_asking()) {
                let s = s.as_ref().expect("gate_asking came from it");
                if e.id == gate_ids.0 {
                    s.allow_gate(t);
                } else {
                    s.snooze_gate(t);
                }
            }
        } else if e.id == ids.3 {
            quit();
        }
        c.request_repaint();
    }));
    TrayIconEvent::set_event_handler(Some(move |e: TrayIconEvent| match e {
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } => open_window(hwnd, &ctx),
        TrayIconEvent::Enter { .. } | TrayIconEvent::Move { .. } => sync(),
        _ => {}
    }));
    Ok(())
}

/// Ends the program: running jobs must not keep limits nobody will lift, and the icon must not stay behind.
pub fn quit() -> ! {
    if let Some(s) = shared() {
        s.lift_limits();
    }
    TRAY.with(|t| {
        if let Some(t) = &*t.borrow() {
            let _ = t.icon.set_visible(false);
        }
    });
    std::process::exit(0);
}

/// Brings the tooltip (running and queued counts) and the check marks up to date.
fn sync() {
    let s = shared();
    let (tip, user, paused, asking) = match &s {
        Some(s) => {
            let asking = s.gate_asking().is_some();
            let c = s.lock();
            let mut tip = format!(
                "{TITLE}: {} running, {} queued",
                c.sched.running.len(),
                c.sched.queue.len()
            );
            if c.sched.paused {
                tip.push_str(", paused");
            }
            if c.user_mode() {
                tip.push_str(", user mode");
            }
            (tip, c.user_mode_manual, c.sched.paused, asking)
        }
        None => (format!("{TITLE}: not running"), false, false, false),
    };
    let started = s.is_some();
    TRAY.with(|t| {
        let Ok(mut t) = t.try_borrow_mut() else {
            return;
        };
        let Some(t) = t.as_mut() else { return };
        if t.tip != tip {
            let _ = t.icon.set_tooltip(Some(&tip));
            t.tip = tip;
        }
        t.user.set_checked(user);
        t.user.set_enabled(started);
        t.pause.set_checked(paused);
        t.pause.set_enabled(started);
        t.autostart.set_checked(crate::autostart::is_enabled());
        t.allow.set_enabled(asking);
        t.later.set_enabled(asking);
    });
}

fn open_window(hwnd: isize, ctx: &egui::Context) {
    show(hwnd, true);
    ctx.request_repaint();
}

/// Shows or hides the window.
pub fn show(hwnd: isize, visible: bool) {
    let h = HWND(hwnd as *mut core::ffi::c_void);
    unsafe {
        if !visible {
            let _ = ShowWindow(h, SW_HIDE);
            return;
        }
        let _ = ShowWindow(h, SW_SHOW);
        if IsIconic(h).as_bool() {
            let _ = ShowWindow(h, SW_RESTORE);
        }
        let _ = SetForegroundWindow(h);
    }
}

/// Whether the window is on screen (not hidden to the tray).
pub fn is_visible(hwnd: isize) -> bool {
    unsafe { IsWindowVisible(HWND(hwnd as *mut core::ffi::c_void)) }.as_bool()
}

/// The eframe window: the top-level window titled `TITLE` that belongs to this process.
pub fn find_window() -> anyhow::Result<isize> {
    find_titled(w!("Testdeck"))
}

fn find_titled(title: PCWSTR) -> anyhow::Result<isize> {
    let mut after = None;
    loop {
        let h = unsafe { FindWindowExW(None, after, PCWSTR::null(), title) }
            .map_err(|e| anyhow::anyhow!("cannot find the window: {e}"))?;
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
        if pid == std::process::id() {
            return Ok(h.0 as isize);
        }
        after = Some(h);
    }
}

/// The 32x32 icon as RGBA: a teal tile with three white bars (a deck of jobs).
pub fn icon_rgba() -> Vec<u8> {
    const N: u32 = 32;
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    for y in 0..N {
        for x in 0..N {
            let bar = (7..25).contains(&x) && matches!(y, 8..=11 | 14..=17 | 20..=23);
            let edge = x < 2 || y < 2 || x >= N - 2 || y >= N - 2;
            let px = if bar {
                [255, 255, 255, 255]
            } else if edge {
                [10, 90, 90, 255]
            } else {
                [20, 150, 140, 255]
            };
            rgba.extend_from_slice(&px);
        }
    }
    rgba
}

fn icon() -> anyhow::Result<Icon> {
    Ok(Icon::from_rgba(icon_rgba(), 32, 32)?)
}

/// A message box, for errors before a window exists.
pub fn alert(text: &str) {
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(text),
            w!("Testdeck"),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}
