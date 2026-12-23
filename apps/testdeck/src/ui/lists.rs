//! The list of flaky suites, edited as plain text; it is part of the config and saved as the rest of Settings.
use super::theme;
use egui::Ui;

#[derive(Default)]
pub(crate) struct State {
    flaky_text: String,
    /// The flaky text was typed in and is not in the config yet.
    flaky_unsaved: bool,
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
