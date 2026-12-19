//! "Scripts of the agents" in Settings: whether the scripts agents run are there and current, and the instruction text
//! for CLAUDE.md. The scripts belong to claude-team-setup; nothing here writes them.
use super::theme::{self, Button, Weight};
use crate::scripts::{self, Dirs, Script, Status};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

/// One source for the page and the docs.
const SNIPPET: &str = include_str!("../../docs/AGENTS-SNIPPET.md");

#[derive(Default)]
pub(crate) struct State {
    /// Where to look; None is this user's `.claude`. Tests give a scratch folder.
    pub(super) dirs: Option<Dirs>,
    scripts: Option<Vec<Script>>,
    pending: Option<Receiver<Vec<Script>>>,
    error: Option<String>,
}

impl State {
    fn dirs(&self) -> Dirs {
        self.dirs.clone().unwrap_or_else(Dirs::from_env)
    }

    /// Reads the scripts off the UI thread.
    fn refresh(&mut self) {
        let dirs = self.dirs();
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let _ = tx.send(scripts::check(&dirs));
        });
        self.pending = Some(rx);
    }

    #[cfg(test)]
    pub(super) fn ready(&self) -> bool {
        self.scripts.is_some()
    }
}

pub(crate) fn show(ui: &mut egui::Ui, st: &mut State, script_seen: Option<u32>) {
    if st.scripts.is_none() && st.pending.is_none() {
        st.refresh();
    }
    if let Some(rx) = &st.pending {
        match rx.try_recv() {
            Ok(s) => {
                st.scripts = Some(s);
                st.pending = None;
            }
            Err(_) => ui.ctx().request_repaint_after(Duration::from_secs(1)),
        }
    }
    theme::group(
        ui,
        "Scripts of the agents",
        "from claude-team-setup",
        |ui| {
            let p = theme::palette(ui);
            for s in st.scripts.iter().flatten() {
                let (word, color, why) = match s.status {
                    Status::Present => ("Present", p.btn, None),
                    Status::Missing => ("Missing", p.late, Some("Not found.")),
                    Status::Older(why) => ("Older than the broker", p.short, Some(why)),
                    Status::Unregistered => (
                        "Not registered",
                        p.short,
                        Some("settings.json does not run it before Bash commands."),
                    ),
                };
                let help = why.map_or(String::new(), |why| {
                    format!("{why} Update claude-team-setup and run its install.sh.")
                });
                let word = theme::line(ui, word, 15.0, Weight::Semi, color, 200.0);
                theme::row(ui, &s.name, &help, word.size().x, |ui, _| {
                    ui.add(egui::Label::new(word));
                });
            }
            let seen = script_seen.map_or_else(|| "-".into(), super::hhmm);
            theme::value_row(ui, "Last request from a script", "", &seen);
            let help = "Testdeck only looks whether they are there and talk to this version.";
            let looking = st.pending.is_some();
            let name = if looking { "Looking" } else { "Look again" };
            theme::row(ui, "Check the scripts", help, 120.0, |ui, _| {
                if Button::new(name).enabled(!looking).clicked(ui, "ai-check") {
                    st.refresh();
                    ui.ctx().request_repaint();
                }
            });
            let help = "Tells an agent how to ask for a turn; put them in CLAUDE.md.";
            theme::row(ui, "Lines for CLAUDE.md", help, 74.0, |ui, _| {
                if Button::new("Copy").clicked(ui, "ai-copy") {
                    ui.ctx().copy_text(SNIPPET.into());
                }
            });
            let gate = st.dirs().gate;
            let error = st.error.clone();
            let help = match &error {
                Some(e) => (&**e, p.late),
                None => (&*gate.display().to_string(), p.mut_),
            };
            theme::row_colored(ui, "Folder of the scripts", help, 78.0, |ui, _| {
                if Button::new("Open").clicked(ui, "ai-folder") {
                    st.error = open_folder(&gate).err();
                }
            });
        },
    );
}

fn open_folder(dir: &std::path::Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(format!("No folder at {}", dir.display()));
    }
    std::process::Command::new("explorer.exe")
        .arg(dir)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not open the folder: {e}"))
}
