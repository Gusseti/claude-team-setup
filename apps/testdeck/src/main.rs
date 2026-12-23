// Release builds use the windows subsystem (no console window); `--headless` attaches to the parent console.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use anyhow::{anyhow, bail};
use testdeck::{icon, tray, Options};

const USAGE: &str = "usage: testdeck [--hidden] [--headless] [--port N]\n  \
    --hidden    start in the tray, without the window\n  \
    --headless  run the queue without a window or a tray icon (for tests)\n  \
    --port N    listen on port N instead of the one in config.toml (0 = any free port)\n\
    Environment: TESTDECK_DATA_DIR moves the data folder; TESTDECK_MIGRATE_FROM names the folder the first start copies \
from.";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let headless = args.iter().any(|a| a == "--headless");
    if headless {
        // A windows-subsystem exe has no console; borrow the caller's so stderr and Ctrl-C work.
        #[cfg(not(debug_assertions))]
        unsafe {
            let _ = windows::Win32::System::Console::AttachConsole(
                windows::Win32::System::Console::ATTACH_PARENT_PROCESS,
            );
        }
    }
    if let Err(e) = run(&args, headless) {
        eprintln!("slipway: {e:#}");
        if !headless {
            tray::alert(&format!("Slipway could not start:\n{e:#}"));
        }
        std::process::exit(1);
    }
}

fn run(args: &[String], headless: bool) -> anyhow::Result<()> {
    let (mut opts, mut hidden) = (Options::default(), false);
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--headless" => {}
            "--hidden" => hidden = true,
            "--port" => {
                let v = it.next().ok_or_else(|| anyhow!("--port needs a value"))?;
                opts.port = Some(v.parse::<u16>()?);
            }
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(());
            }
            other => bail!("unknown argument {other}\n{USAGE}"),
        }
    }
    if headless {
        let core = testdeck::start(&opts)?;
        // The broker runs on its own threads; this one only waits for the process to be ended.
        let _keep = core;
        loop {
            std::thread::park();
        }
    }
    gui(opts, hidden)
}

fn gui(opts: Options, hidden: bool) -> anyhow::Result<()> {
    let icon = egui::IconData {
        rgba: icon::rgba(64),
        width: 64,
        height: 64,
    };
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(tray::TITLE)
            .with_icon(icon)
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([400.0, 480.0]),
        ..Default::default()
    };
    eframe::run_native(
        tray::TITLE,
        options,
        Box::new(move |cc| Ok(Box::new(testdeck::app::App::new(cc, opts, hidden)?))),
    )
    .map_err(|e| anyhow!("{e}"))
}
