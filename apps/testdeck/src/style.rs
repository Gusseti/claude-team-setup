//! The look of every page: dark graphite surfaces, one violet accent, cards on an 8 px grid. Colours, sizes and the one
//! `apply` call that sets fonts, spacing and visuals live here; a page never writes a hex value of its own.
use egui::{Color32, Stroke, Vec2};

pub const SPACE_XS: f32 = 4.0;
pub const GAP: f32 = 8.0;
pub const CARD_PAD: f32 = 10.0;
pub const CARD_RADIUS: u8 = 10;
pub const CONTROL_RADIUS: u8 = 6;

pub const TEXT_SECTION: f32 = 14.0;
pub const TEXT_BODY: f32 = 12.0;
pub const TEXT_CAPTION: f32 = 11.0;

pub const WINDOW_BG: Color32 = Color32::from_rgb(0x0e, 0x0f, 0x11);
/// Side bar and status strip.
pub const BAR_BG: Color32 = Color32::from_rgb(0x0a, 0x0b, 0x0c);
pub const PANEL_BG: Color32 = Color32::from_rgb(0x15, 0x16, 0x1a);
pub const SELECTED_BG: Color32 = Color32::from_rgb(0x1b, 0x1c, 0x21);
pub const BORDER: Color32 = Color32::from_rgb(0x24, 0x26, 0x2c);
pub const TEXT: Color32 = Color32::from_rgb(0xe8, 0xe9, 0xec);
/// 6.2:1 on a card; never go darker.
pub const MUTED: Color32 = Color32::from_rgb(0x9a, 0x9e, 0xa8);

pub const ACCENT: Color32 = Color32::from_rgb(0x8b, 0x5c, 0xf6);

pub const DATA_MEMORY: Color32 = Color32::from_rgb(0xb3, 0x9d, 0xfa);
pub const DATA_GPU: Color32 = Color32::from_rgb(0x3e, 0xcf, 0x8e);
pub const DATA_DISK: Color32 = Color32::from_rgb(0xf0, 0xa8, 0x3a);
pub const DATA_NETWORK: Color32 = Color32::from_rgb(0x45, 0xb8, 0xf0);
pub const DATA_SECOND: Color32 = MUTED;

/// Status colours; always shown with a word.
pub const GREEN: Color32 = Color32::from_rgb(0x3e, 0xcf, 0x8e);
pub const AMBER: Color32 = Color32::from_rgb(0xf0, 0xa8, 0x3a);
pub const RED: Color32 = Color32::from_rgb(0xe5, 0x53, 0x4b);

/// Puts the Windows UI font first when it can be read from the system font folder (read only); egui's bundled font
/// stays as the fallback. Consolas is the fixed-width one.
fn install_system_fonts(ctx: &egui::Context) {
    let Some(dir) = std::env::var_os("WINDIR").or_else(|| std::env::var_os("SystemRoot")) else {
        return;
    };
    let fonts_dir = std::path::Path::new(&dir).join("Fonts");
    let segoe = std::fs::read(fonts_dir.join("segoeui.ttf"));
    let consolas = std::fs::read(fonts_dir.join("consola.ttf"));
    if segoe.is_err() && consolas.is_err() {
        return;
    }
    let mut fonts = egui::FontDefinitions::default();
    for (name, family, bytes) in [
        ("segoe-ui", egui::FontFamily::Proportional, segoe),
        ("consolas", egui::FontFamily::Monospace, consolas),
    ] {
        let Ok(bytes) = bytes else { continue };
        fonts.font_data.insert(
            name.to_owned(),
            std::sync::Arc::new(egui::FontData::from_owned(bytes)),
        );
        if let Some(list) = fonts.families.get_mut(&family) {
            list.insert(0, name.to_owned());
        }
    }
    ctx.set_fonts(fonts);
}

/// Sets fonts, text sizes, spacing, rounding and the dark visuals. Call once at start-up.
pub fn apply(ctx: &egui::Context) {
    use egui::{FontFamily, FontId, TextStyle};

    install_system_fonts(ctx);
    ctx.set_theme(egui::Theme::Dark);
    ctx.all_styles_mut(|style| {
        style.text_styles = [
            (
                TextStyle::Small,
                FontId::new(TEXT_CAPTION, FontFamily::Proportional),
            ),
            (
                TextStyle::Body,
                FontId::new(TEXT_BODY, FontFamily::Proportional),
            ),
            (
                TextStyle::Button,
                FontId::new(TEXT_BODY, FontFamily::Proportional),
            ),
            (
                TextStyle::Heading,
                FontId::new(TEXT_SECTION, FontFamily::Proportional),
            ),
            (
                TextStyle::Monospace,
                FontId::new(TEXT_BODY, FontFamily::Monospace),
            ),
        ]
        .into();

        let sp = &mut style.spacing;
        sp.item_spacing = Vec2::new(GAP, SPACE_XS);
        sp.button_padding = Vec2::new(GAP, SPACE_XS);
        sp.interact_size.y = 24.0;
        sp.slider_width = 110.0;
        sp.indent = 14.0;

        let v = &mut style.visuals;
        v.dark_mode = true;
        v.panel_fill = WINDOW_BG;
        v.window_fill = PANEL_BG;
        v.window_stroke = Stroke::new(1.0, BORDER);
        v.extreme_bg_color = BAR_BG;
        v.faint_bg_color = PANEL_BG;
        v.code_bg_color = SELECTED_BG;
        v.hyperlink_color = ACCENT;
        v.weak_text_color = Some(MUTED);
        v.selection.bg_fill = ACCENT.gamma_multiply(0.45);
        // Also the keyboard focus ring.
        v.selection.stroke = Stroke::new(1.5, ACCENT);
        v.window_corner_radius = CARD_RADIUS.into();
        v.menu_corner_radius = 8.0.into();

        let w = &mut v.widgets;
        w.noninteractive.bg_fill = WINDOW_BG;
        w.noninteractive.weak_bg_fill = WINDOW_BG;
        w.noninteractive.bg_stroke = Stroke::new(1.0, BORDER);
        w.noninteractive.fg_stroke = Stroke::new(1.0, TEXT);
        w.inactive.bg_fill = BORDER;
        w.inactive.weak_bg_fill = SELECTED_BG;
        w.inactive.bg_stroke = Stroke::new(1.0, BORDER);
        w.inactive.fg_stroke = Stroke::new(1.0, TEXT);
        w.hovered.bg_fill = Color32::from_rgb(0x2c, 0x2f, 0x36);
        w.hovered.weak_bg_fill = BORDER;
        w.hovered.bg_stroke = Stroke::new(1.0, Color32::from_rgb(0x3a, 0x3d, 0x45));
        w.hovered.fg_stroke = Stroke::new(1.0, Color32::WHITE);
        w.active.bg_fill = ACCENT;
        w.active.weak_bg_fill = ACCENT.gamma_multiply(0.6);
        w.active.bg_stroke = Stroke::new(1.0, ACCENT);
        w.active.fg_stroke = Stroke::new(1.0, Color32::WHITE);
        w.open.bg_fill = BORDER;
        w.open.weak_bg_fill = BORDER;
        for wv in [
            &mut w.noninteractive,
            &mut w.inactive,
            &mut w.hovered,
            &mut w.active,
            &mut w.open,
        ] {
            wv.corner_radius = CONTROL_RADIUS.into();
        }
    });
}
