//! The two suite lists, edited as plain text: flaky suites (part of the config, saved as the rest of Settings) and the
//! known-red list (`known-red.txt` in the data folder, saved on its own).
use super::theme::{self, Button};
use crate::state::Shared;
use egui::Ui;
use std::path::Path;

const KNOWN_RED_HEADER: &str =
    "# Suites that are red on a clean origin/staging: one path or path fragment per line.\n";

#[derive(Default)]
pub(crate) struct State {
    flaky_text: String,
    /// The flaky text was typed in and is not in the config yet.
    flaky_unsaved: bool,
    known: Known,
}

impl State {
    pub(super) fn unsaved(&self) -> bool {
        self.flaky_unsaved
    }

    /// Puts the typed flaky suites into `list`, when there are any.
    pub(super) fn commit(&mut self, list: &mut Vec<String>) {
        if std::mem::take(&mut self.flaky_unsaved) {
            *list = parse(&self.flaky_text);
        }
    }
}

#[derive(Default)]
struct Known {
    text: String,
    /// What the file held at the last Load or Save, to tell unsaved edits.
    on_disk: String,
    loaded: bool,
    /// Ok = what happened, Err = what went wrong.
    note: Option<Result<String, String>>,
}

fn parse(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect()
}

/// One suite path or fragment per line; the list is `flaky_suites` of the config.
pub(crate) fn flaky(ui: &mut Ui, st: &mut State, list: &mut Vec<String>) {
    let help = "A run that fails only on these runs them once more alone. One path or part of a path per line. Saved \
                when you leave the box.";
    theme::row(ui, "Tests that fail now and then", help, 0.0, |_, _| {});
    // A list that changed from outside wins over the text, but never over an edit not saved yet.
    if !st.flaky_unsaved && parse(&st.flaky_text) != *list {
        st.flaky_text = list.join("\n");
    }
    let r = editor(ui, "flaky", &mut st.flaky_text, 4);
    st.flaky_unsaved |= r.changed();
    // Also when the window loses the focus: the process may end while the box still has it.
    if !r.has_focus() || !ui.input(|i| i.focused) {
        st.commit(list);
    }
}

pub(crate) fn known_red(ui: &mut Ui, st: &mut State, shared: &Shared) {
    let path = shared.data_dir().join("known-red.txt");
    let k = &mut st.known;
    if !k.loaded {
        load(k, &path);
    }
    let help = "Their failures are marked as known in the summary of a run. One path or part of a path per line; # \
                starts a comment.";
    theme::row(ui, "Tests that are red on staging", help, 0.0, |_, _| {});
    editor(ui, "known-red", &mut k.text, 6);
    let dirty = k.text != k.on_disk;
    let p = theme::palette(ui);
    let file = path.display().to_string();
    let help = match &k.note {
        Some(Err(e)) => (e.clone(), p.late),
        _ if dirty => (format!("Not saved yet. {file}"), p.short),
        Some(Ok(m)) => (format!("{m} {file}"), p.mut_),
        None => (file, p.mut_),
    };
    theme::row_colored(
        ui,
        "The file of this list",
        (&help.0, help.1),
        190.0,
        |ui, _| {
            let save_it = Button::new("Save").enabled(dirty);
            if save_it.clicked(ui, "known-save") {
                k.note = Some(save(k, &path));
            }
            let again = Button::new("Read again").show(ui, "known-load");
            let tip = "Reads the file and drops what is not saved.";
            if again.on_hover_text(tip).clicked() {
                load(k, &path);
            }
        },
    );
}

/// A box for lines of text, as wide as the rows.
fn editor(ui: &mut Ui, id: &str, text: &mut String, rows: usize) -> egui::Response {
    let side = theme::PAD as i8;
    let margin = egui::Margin {
        left: side,
        right: side,
        top: 0,
        bottom: 12,
    };
    let frame = egui::Frame::new().inner_margin(margin);
    frame
        .show(ui, |ui| {
            let edit = egui::TextEdit::multiline(text)
                .id(egui::Id::NULL.with(id))
                .font(egui::TextStyle::Monospace)
                .margin(egui::Margin::same(10))
                .desired_rows(rows)
                .desired_width(f32::INFINITY);
            ui.add(edit)
        })
        .inner
}

/// Reads the file; a missing one is created with a header comment.
fn load(k: &mut Known, path: &Path) {
    k.loaded = true;
    match read_or_create(path) {
        Ok(t) => {
            k.on_disk = t.clone();
            k.text = t;
            k.note = Some(Ok("Read.".into()));
        }
        Err(e) => k.note = Some(Err(format!("Could not read known-red.txt: {e}"))),
    }
}

fn read_or_create(path: &Path) -> std::io::Result<String> {
    match std::fs::read_to_string(path) {
        Ok(t) => Ok(t.replace("\r\n", "\n")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            std::fs::write(path, KNOWN_RED_HEADER)?;
            Ok(KNOWN_RED_HEADER.to_string())
        }
        Err(e) => Err(e),
    }
}

fn save(k: &mut Known, path: &Path) -> Result<String, String> {
    let mut text = k.text.replace("\r\n", "\n");
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    std::fs::write(path, &text).map_err(|e| format!("Could not save known-red.txt: {e}"))?;
    k.text = text.clone();
    k.on_disk = text;
    Ok("Saved.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_suite_is_committed_when_the_window_loses_the_focus() {
        let ctx = egui::Context::default();
        let mut st = State::default();
        let mut list = Vec::new();
        let mut frame = |focused, events: Vec<egui::Event>| {
            let raw = egui::RawInput {
                focused,
                events,
                ..Default::default()
            };
            ctx.run_ui(raw, |ui| flaky(ui, &mut st, &mut list))
                .textures_delta
                .clear();
            list.clone()
        };
        let tab = egui::Event::Key {
            key: egui::Key::Tab,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Default::default(),
        };
        frame(true, Vec::new());
        frame(true, vec![tab]);
        frame(true, Vec::new());
        let typed = frame(true, vec![egui::Event::Text("a/b".into())]);
        assert!(typed.is_empty(), "the box still has the focus");
        assert_eq!(frame(false, Vec::new()), ["a/b"]);
    }
}
