//! The look of every page: the light and the dark palette, the font and the one `apply` call that sets fonts, spacing and
//! visuals. A page never writes a colour of its own; it asks `palette` for the one of the theme it is drawn in.
use crate::config::Look;
use egui::{Color32, FontFamily, FontId, Stroke, Theme, ThemePreference, Vec2};

/// The colours of one theme.
#[derive(Debug)]
pub struct Palette {
    /// The window, and the boxes on it.
    pub bg: Color32,
    pub sur: Color32,
    /// A button, and the empty part of a bar.
    pub sunk: Color32,
    pub line: Color32,
    pub ink: Color32,
    pub mut_: Color32,
    /// The main button, with the text on it; also what went well.
    pub btn: Color32,
    pub on: Color32,
    /// Failed or destructive, and what needs a look.
    pub late: Color32,
    pub short: Color32,
    /// A switch that is off.
    pub off: Color32,
    /// A row under the pointer.
    pub hover: Color32,
    /// The categories, each with the tint behind a row.
    pub tests: [Color32; 2],
    pub checks: [Color32; 2],
    pub builds: [Color32; 2],
    pub browser: [Color32; 2],
    pub scripts: [Color32; 2],
    pub gate: [Color32; 2],
    /// Other programs, and test work without a ticket.
    pub other: Color32,
    pub leak: Color32,
}

const fn hex(c: u32) -> Color32 {
    Color32::from_rgb((c >> 16) as u8, (c >> 8) as u8, c as u8)
}

pub const LIGHT: Palette = Palette {
    bg: hex(0xF7F7F7),
    sur: hex(0xFFFFFF),
    sunk: hex(0xEDEDED),
    line: hex(0xE2E2E2),
    ink: hex(0x141414),
    mut_: hex(0x545454),
    btn: hex(0x00694A),
    on: hex(0xFFFFFF),
    late: hex(0xA8231B),
    short: hex(0x7A4700),
    off: hex(0x8C8C8C),
    hover: hex(0xF4F4F4),
    tests: [hex(0x00694A), hex(0xD3EDE0)],
    checks: [hex(0x2463B4), hex(0xDAE7F8)],
    builds: [hex(0x6C47AB), hex(0xE8DFF6)],
    browser: [hex(0xA03470), hex(0xF6DEEA)],
    scripts: [hex(0x0B6B7D), hex(0xD2EBF0)],
    gate: [hex(0x141414), hex(0xE2E2E2)],
    other: hex(0xA3A3A3),
    leak: hex(0xC27A12),
};

pub const DARK: Palette = Palette {
    bg: hex(0x0A0A0A),
    sur: hex(0x161616),
    sunk: hex(0x232323),
    line: hex(0x2B2B2B),
    ink: hex(0xF2F2F2),
    mut_: hex(0xABABAB),
    btn: hex(0x45D69C),
    on: hex(0x04231A),
    late: hex(0xFF9A90),
    short: hex(0xF2B65A),
    off: hex(0x5A5A5A),
    hover: hex(0x1D1D1D),
    tests: [hex(0x45D69C), hex(0x1D4434)],
    checks: [hex(0x7FB6F7), hex(0x1B3350)],
    builds: [hex(0xBAA0F4), hex(0x33284D)],
    browser: [hex(0xF290C3), hex(0x4A2138)],
    scripts: [hex(0x62CBDE), hex(0x15404A)],
    gate: [hex(0xF2F2F2), hex(0x383838)],
    other: hex(0x6B6B6B),
    leak: hex(0xF2B65A),
};

/// The colours of the theme `ui` is drawn in.
pub fn palette(ui: &egui::Ui) -> &'static Palette {
    of(ui.visuals().dark_mode)
}

fn of(dark: bool) -> &'static Palette {
    if dark {
        &DARK
    } else {
        &LIGHT
    }
}

/// `share` of `b` in `a`.
pub fn mix(a: Color32, b: Color32, share: f32) -> Color32 {
    a.lerp_to_gamma(b, share)
}

pub const BOX_RADIUS: u8 = 16;
pub const BUTTON_RADIUS: u8 = 14;
/// The height of everything that can be pressed.
pub const PRESS: f32 = 44.0;

/// The weights the pages use; egui draws one weight per font family.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weight {
    Regular,
    Medium,
    Semi,
    Bold,
    Extra,
}

impl Weight {
    const ALL: [(Weight, f32, &'static str); 5] = [
        (Weight::Regular, 400.0, "onest-400"),
        (Weight::Medium, 500.0, "onest-500"),
        (Weight::Semi, 600.0, "onest-600"),
        (Weight::Bold, 700.0, "onest-700"),
        (Weight::Extra, 800.0, "onest-800"),
    ];

    pub fn font(self, size: f32) -> FontId {
        let name = Self::ALL[self as usize].2;
        match self {
            Weight::Regular => FontId::proportional(size),
            _ => FontId::new(size, FontFamily::Name(name.into())),
        }
    }
}

/// Onest, packed in the app (`assets/README.md`).
static ONEST: &[u8] = include_bytes!("../assets/Onest.ttf");

/// Onest in five weights, then the Windows UI font and egui's bundled fonts for what Onest has no letter for. Consolas
/// is the fixed-width one. The two Windows fonts are read from the system font folder when they are there.
fn fonts() -> egui::FontDefinitions {
    let mut fonts = egui::FontDefinitions::default();
    let dir = std::env::var_os("WINDIR").or_else(|| std::env::var_os("SystemRoot"));
    let system = |file: &str| {
        let dir = std::path::Path::new(dir.as_ref()?).join("Fonts");
        std::fs::read(dir.join(file)).ok()
    };
    let put = |fonts: &mut egui::FontDefinitions, name: &str, data: egui::FontData| {
        let data = std::sync::Arc::new(data);
        fonts.font_data.insert(name.to_owned(), data);
    };
    let mut fallback = fonts.families[&FontFamily::Proportional].clone();
    if let Some(bytes) = system("segoeui.ttf") {
        put(&mut fonts, "segoe-ui", egui::FontData::from_owned(bytes));
        fallback.insert(0, "segoe-ui".into());
    }
    if let Some(bytes) = system("consola.ttf") {
        put(&mut fonts, "consolas", egui::FontData::from_owned(bytes));
        let mono = fonts.families.entry(FontFamily::Monospace).or_default();
        mono.insert(0, "consolas".into());
    }
    for (weight, value, name) in Weight::ALL {
        let mut data = egui::FontData::from_static(ONEST);
        data.tweak.coords = egui::epaint::text::VariationCoords::new([(b"wght", value)]);
        put(&mut fonts, name, data);
        let mut list = vec![name.to_owned()];
        list.extend(fallback.iter().cloned());
        fonts.families.insert(weight.font(1.0).family, list);
    }
    fonts
}

/// Follows Windows, or the theme the owner chose.
pub fn set_look(ctx: &egui::Context, look: Look) {
    let (pages, frame) = match look {
        Look::Windows => (ThemePreference::System, egui::SystemTheme::SystemDefault),
        Look::Light => (ThemePreference::Light, egui::SystemTheme::Light),
        Look::Dark => (ThemePreference::Dark, egui::SystemTheme::Dark),
    };
    if ctx.options(|o| o.theme_preference) != pages {
        ctx.set_theme(pages);
        // The title bar.
        ctx.send_viewport_cmd(egui::ViewportCommand::SetTheme(frame));
    }
}

/// Sets fonts, text sizes, spacing, rounding and the visuals of both themes. Call once at start-up.
pub fn apply(ctx: &egui::Context) {
    use egui::TextStyle;

    ctx.set_fonts(fonts());
    for theme in [Theme::Light, Theme::Dark] {
        let p = of(theme == Theme::Dark);
        ctx.style_mut_of(theme, |style| {
            style.text_styles = [
                (TextStyle::Small, FontId::proportional(14.0)),
                (TextStyle::Body, FontId::proportional(15.0)),
                (TextStyle::Button, Weight::Semi.font(15.0)),
                (TextStyle::Heading, Weight::Bold.font(18.0)),
                (TextStyle::Monospace, FontId::monospace(13.0)),
            ]
            .into();

            let sp = &mut style.spacing;
            sp.item_spacing = Vec2::new(8.0, 4.0);
            sp.button_padding = Vec2::new(14.0, 6.0);
            sp.interact_size.y = 36.0;
            sp.menu_margin = 8.0.into();
            sp.scroll.floating = true;

            let v = &mut style.visuals;
            v.override_text_color = None;
            v.panel_fill = p.bg;
            v.window_fill = p.sur;
            v.window_stroke = Stroke::new(1.0, p.line);
            v.window_corner_radius = BUTTON_RADIUS.into();
            v.menu_corner_radius = BUTTON_RADIUS.into();
            v.extreme_bg_color = p.sunk;
            v.text_edit_bg_color = Some(p.sunk);
            v.faint_bg_color = p.sunk;
            v.code_bg_color = p.sunk;
            v.hyperlink_color = p.btn;
            v.error_fg_color = p.late;
            v.warn_fg_color = p.short;
            v.weak_text_color = Some(p.mut_);
            v.selection.bg_fill = mix(p.sur, p.btn, 0.3);
            // Also the keyboard focus ring.
            v.selection.stroke = Stroke::new(2.0, p.btn);

            let w = &mut v.widgets;
            let pressed = mix(p.sunk, p.ink, 0.14);
            let hovered = mix(p.sunk, p.ink, 0.08);
            for (state, fill) in [
                (&mut w.noninteractive, p.sur),
                (&mut w.inactive, p.sunk),
                (&mut w.hovered, hovered),
                (&mut w.active, pressed),
                (&mut w.open, hovered),
            ] {
                state.bg_fill = fill;
                state.weak_bg_fill = fill;
                state.bg_stroke = Stroke::NONE;
                state.fg_stroke = Stroke::new(1.5, p.ink);
                state.corner_radius = 10.into();
                state.expansion = 0.0;
            }
            w.noninteractive.bg_stroke = Stroke::new(1.0, p.line);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// WCAG contrast of two opaque colours.
    fn contrast(a: Color32, b: Color32) -> f32 {
        let light = |c: Color32| {
            let [r, g, b, _] = egui::Rgba::from(c).to_array();
            0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05
        };
        let (a, b) = (light(a), light(b));
        a.max(b) / a.min(b)
    }

    #[test]
    fn every_text_colour_reads_on_what_it_is_drawn_on() {
        for (name, p) in [("light", &LIGHT), ("dark", &DARK)] {
            let tints = [p.tests, p.checks, p.builds, p.browser, p.gate].map(|c| c[1]);
            let on = [p.bg, p.sur, p.sunk].into_iter().chain(tints);
            for (i, ground) in on.enumerate() {
                for text in [p.ink, p.mut_, p.late, p.short] {
                    let got = contrast(text, ground);
                    assert!(got >= 4.5, "{name}: {text:?} on ground {i}: {got:.2}");
                }
            }
            assert!(contrast(p.on, p.btn) >= 4.5, "{name}: the main button");
        }
    }

    #[test]
    fn the_packed_font_has_five_weights_and_the_letters_of_the_pages() {
        let ctx = egui::Context::default();
        apply(&ctx);
        ctx.run_ui(egui::RawInput::default(), |ui| {
            let mut widths = Vec::new();
            for (w, _, name) in Weight::ALL {
                let font = w.font(40.0);
                ui.fonts_mut(|f| {
                    assert!(
                        f.has_glyphs(&font, "Ææ Øø Åå ąćęłńóśźż … 0123456789"),
                        "{name}"
                    );
                    widths.push(f.glyph_width(&font, 'n'));
                    let digits: Vec<f32> = ('0'..='9').map(|c| f.glyph_width(&font, c)).collect();
                    assert!(digits.iter().all(|d| *d == digits[0]), "{name}: {digits:?}");
                });
            }
            assert!(widths.windows(2).all(|w| w[0] < w[1]), "{widths:?}");
        })
        .textures_delta
        .clear();
    }
}
