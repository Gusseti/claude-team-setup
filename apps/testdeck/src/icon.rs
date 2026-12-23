// The icon of Slipway: a white ship on the ramp it slides down, on a teal tile. `build.rs` includes this file too, so
// the exe, the window and the tray have one drawing.

/// The icon as `n` x `n` RGBA pixels.
pub fn rgba(n: u32) -> Vec<u8> {
    const SUB: u32 = 4;
    let mut out = Vec::with_capacity((n * n * 4) as usize);
    for y in 0..n {
        for x in 0..n {
            // 16 samples per pixel: how many lie on the tile, and how many of those are white.
            let (mut tile, mut white) = (0, 0);
            for i in 0..SUB * SUB {
                let at = |p: u32, s: u32| (p as f32 + (s as f32 + 0.5) / SUB as f32) / n as f32;
                let (px, py) = (at(x, i % SUB), at(y, i / SUB));
                if in_tile(px, py) {
                    tile += 1;
                    white += u32::from(in_ship(px, py));
                }
            }
            let mix = |teal: u32| ((teal * (tile - white) + 255 * white) / tile.max(1)) as u8;
            let alpha = (tile * 255 / (SUB * SUB)) as u8;
            out.extend_from_slice(&[mix(15), mix(124), mix(120), alpha]);
        }
    }
    out
}

/// A square with round corners.
fn in_tile(x: f32, y: f32) -> bool {
    const R: f32 = 0.22;
    let d = |v: f32| (R - v).max(v - (1.0 - R)).max(0.0);
    d(x).hypot(d(y)) <= R
}

/// The ramp, and on it the hull and the bridge.
fn in_ship(x: f32, y: f32) -> bool {
    // `u` runs down the ramp from its middle, `v` stands on it.
    let (sin, cos) = (0.27_f32, 0.963_f32);
    let (dx, dy) = (x - 0.5, y - 0.72);
    let (u, v) = (dx * cos + dy * sin, dx * sin - dy * cos);
    let ramp = (-0.07..0.0).contains(&v) && u.abs() < 0.39;
    let hull =
        (0.07..0.28).contains(&v) && u > -0.2 - (v - 0.07) * 0.45 && u < 0.17 + (v - 0.07) * 0.8;
    let bridge = (0.33..0.46).contains(&v) && (-0.2..0.03).contains(&u);
    ramp || hull || bridge
}
