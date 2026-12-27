//! Draws egui's triangles into a pixel buffer with the processor. A graphics driver (OpenGL or DirectX) takes 200 MB or
//! more in every program that opens it; this needs the pixels of the window and nothing else.
use egui::epaint::{ImageDelta, Mesh, Primitive, Vertex};
use egui::{ClippedPrimitive, Color32, ImageData, TextureId, TexturesDelta};
use std::collections::HashMap;

/// Vertices snap to 1/256 of a pixel, as on a graphics card.
const SUB: i64 = 256;

struct Texture {
    size: [usize; 2],
    pixels: Vec<Color32>,
}

/// The window's pixels (0xAARRGGBB, top row first) and the textures of egui (the letters).
#[derive(Default)]
pub struct Canvas {
    pub size: [usize; 2],
    pub pixels: Vec<u32>,
    textures: HashMap<TextureId, Texture>,
}

impl Canvas {
    /// Gives the pixels back while nobody can see the window; the next `paint` makes them again.
    pub fn release(&mut self) {
        self.size = [0, 0];
        self.pixels = Vec::new();
    }

    /// Draws one frame of `size` pixels. The whole frame is drawn anew.
    pub fn paint(
        &mut self,
        size: [usize; 2],
        scale: f32,
        mut textures: TexturesDelta,
        shapes: &[ClippedPrimitive],
    ) {
        for (id, deltas) in textures.set.drain() {
            for delta in deltas {
                self.set_texture(id, delta);
            }
        }
        if self.size != size {
            self.release();
            self.pixels = vec![0; size[0] * size[1]];
            self.size = size;
        } else {
            self.pixels.fill(0);
        }
        for shape in shapes {
            let Primitive::Mesh(mesh) = &shape.primitive else {
                continue;
            };
            let edge = |v: f32, end: usize| (v * scale).round().clamp(0.0, end as f32) as i64;
            let c = shape.clip_rect;
            let clip = Clip {
                x: edge(c.min.x, size[0])..edge(c.max.x, size[0]),
                y: edge(c.min.y, size[1])..edge(c.max.y, size[1]),
            };
            self.mesh(mesh, scale, &clip);
        }
        for id in textures.free.drain() {
            self.textures.remove(&id);
        }
    }

    fn set_texture(&mut self, id: TextureId, delta: ImageDelta) {
        let ImageData::Color(image) = delta.image;
        let Some([left, top]) = delta.pos else {
            let texture = Texture {
                size: image.size,
                pixels: image.pixels.clone(),
            };
            self.textures.insert(id, texture);
            return;
        };
        let Some(t) = self.textures.get_mut(&id) else {
            return;
        };
        let [w, h] = image.size;
        for y in 0..h {
            let to = (top + y) * t.size[0] + left;
            t.pixels[to..to + w].copy_from_slice(&image.pixels[y * w..(y + 1) * w]);
        }
    }

    fn mesh(&mut self, mesh: &Mesh, scale: f32, clip: &Clip) {
        let Some(texture) = self.textures.get(&mesh.texture_id) else {
            return;
        };
        for t in mesh.indices.as_chunks::<3>().0 {
            let v = t.map(|i| mesh.vertices[i as usize]);
            triangle(&mut self.pixels, self.size[0], texture, v, scale, clip);
        }
    }
}

struct Clip {
    x: std::ops::Range<i64>,
    y: std::ops::Range<i64>,
}

/// One side of a triangle as `at_row(y) - step * x >= 0` for the pixels inside it.
struct Side {
    from: [i64; 2],
    d: [i64; 2],
    /// A pixel centre exactly on a shared side belongs to one of the two triangles only (the top-left rule), or a
    /// half-transparent shape would show a line there.
    bias: i64,
}

impl Side {
    fn new(from: [i64; 2], to: [i64; 2]) -> Self {
        let d = [to[0] - from[0], to[1] - from[1]];
        let top_left = d[1] < 0 || (d[1] == 0 && d[0] > 0);
        Self {
            from,
            d,
            bias: i64::from(!top_left),
        }
    }

    /// Narrows the pixels `lo..hi` of row `y` to the ones inside.
    fn narrow(&self, y: i64, lo: &mut i64, hi: &mut i64) {
        let half = SUB / 2;
        let c = self.d[0] * (y * SUB + half - self.from[1])
            - self.d[1] * (half - self.from[0])
            - self.bias;
        let step = self.d[1] * SUB;
        match step {
            0 if c < 0 => *hi = *lo,
            0 => {}
            s if s < 0 => *lo = (*lo).max(-c.div_euclid(-s)),
            s => *hi = (*hi).min(c.div_euclid(s) + 1),
        }
    }
}

/// A value that changes evenly over the triangle: at pixel (0, 0) and its change per pixel to the right and down.
#[derive(Clone, Copy)]
struct Plane {
    at: f32,
    dx: f32,
    dy: f32,
}

fn triangle(
    pixels: &mut [u32],
    width: usize,
    texture: &Texture,
    mut v: [Vertex; 3],
    scale: f32,
    clip: &Clip,
) {
    let fixed = |v: &Vertex| [v.pos.x, v.pos.y].map(|n| (n * scale * SUB as f32).round() as i64);
    let mut p = [fixed(&v[0]), fixed(&v[1]), fixed(&v[2])];
    let area = |p: &[[i64; 2]; 3]| {
        (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0])
    };
    if area(&p) < 0 {
        p.swap(1, 2);
        v.swap(1, 2);
    }
    let area = area(&p);
    if area == 0 {
        return;
    }
    let top = p.iter().map(|p| p[1]).min().unwrap_or(0).div_euclid(SUB);
    let bottom = p.iter().map(|p| p[1]).max().unwrap_or(0).div_euclid(SUB) + 1;
    let rows = top.max(clip.y.start)..bottom.min(clip.y.end);
    if rows.is_empty() {
        return;
    }
    let sides = [
        Side::new(p[0], p[1]),
        Side::new(p[1], p[2]),
        Side::new(p[2], p[0]),
    ];

    let one_color = v[0].color == v[1].color && v[1].color == v[2].color;
    let one_texel = v[0].uv == v[1].uv && v[1].uv == v[2].uv;
    // Slopes from the snapped corners, in pixels.
    let s = SUB as f32;
    let [x0, y0] = p[0].map(|n| n as f32 / s);
    let [x1, y1] = [p[1][0] - p[0][0], p[1][1] - p[0][1]].map(|n| n as f32 / s);
    let [x2, y2] = [p[2][0] - p[0][0], p[2][1] - p[0][1]].map(|n| n as f32 / s);
    let det = area as f32 / (s * s);
    let plane = |f: &dyn Fn(&Vertex) -> f32| {
        let (a, b, c) = (f(&v[0]), f(&v[1]), f(&v[2]));
        let dx = ((b - a) * y2 - (c - a) * y1) / det;
        let dy = ((c - a) * x1 - (b - a) * x2) / det;
        let at = a + (0.5 - x0) * dx + (0.5 - y0) * dy;
        Plane { at, dx, dy }
    };
    let [tw, th] = texture.size.map(|n| n as f32);
    let uv = [plane(&|v| v.uv.x * tw - 0.5), plane(&|v| v.uv.y * th - 0.5)];
    let color = [0, 1, 2, 3].map(|i| plane(&|v| f32::from(v.color.to_array()[i])));
    let flat = texture.at(v[0].uv.x * tw - 0.5, v[0].uv.y * th - 0.5);

    for y in rows {
        let (mut lo, mut hi) = (clip.x.start, clip.x.end);
        for side in &sides {
            side.narrow(y, &mut lo, &mut hi);
        }
        if lo >= hi {
            continue;
        }
        let row = &mut pixels[y as usize * width..][lo as usize..hi as usize];
        let at = |p: Plane, i: usize| p.at + p.dy * y as f32 + p.dx * (lo as f32 + i as f32);
        let ink = |i: usize| {
            Color32::from_rgba_premultiplied(
                (at(color[0], i) + 0.5) as u8,
                (at(color[1], i) + 0.5) as u8,
                (at(color[2], i) + 0.5) as u8,
                (at(color[3], i) + 0.5) as u8,
            )
        };
        match (one_color, one_texel) {
            (true, true) => {
                let c = times(v[0].color, flat);
                if c.is_opaque() {
                    row.fill(over(c, 0));
                } else if c != Color32::TRANSPARENT {
                    row.iter_mut().for_each(|p| *p = over(c, *p));
                }
            }
            (false, true) => {
                for (i, p) in row.iter_mut().enumerate() {
                    *p = over(times(ink(i), flat), *p);
                }
            }
            (_, false) => {
                for (i, p) in row.iter_mut().enumerate() {
                    let t = texture.at(at(uv[0], i), at(uv[1], i));
                    if t != Color32::TRANSPARENT {
                        let c = if one_color { v[0].color } else { ink(i) };
                        *p = over(times(c, t), *p);
                    }
                }
            }
        }
    }
}

impl Texture {
    /// The colour at a place in texels, where whole numbers are the middle of a texel; between them the four around it
    /// are mixed.
    fn at(&self, x: f32, y: f32) -> Color32 {
        let last = self.size.map(|n| n.saturating_sub(1));
        let (x, y) = (x.clamp(0.0, last[0] as f32), y.clamp(0.0, last[1] as f32));
        let (near_x, near_y) = (x.round(), y.round());
        let get = |x: usize, y: usize| self.pixels[y.min(last[1]) * self.size[0] + x.min(last[0])];
        // Letters lie on whole pixels, so this is nearly always the answer.
        if (x - near_x).abs() < 0.02 && (y - near_y).abs() < 0.02 {
            return get(near_x as usize, near_y as usize);
        }
        let (left, top) = (x as usize, y as usize);
        let (fx, fy) = (x - left as f32, y - top as f32);
        let around = [
            (get(left, top), (1.0 - fx) * (1.0 - fy)),
            (get(left + 1, top), fx * (1.0 - fy)),
            (get(left, top + 1), (1.0 - fx) * fy),
            (get(left + 1, top + 1), fx * fy),
        ];
        let mut sum = [0.5; 4];
        for (c, part) in around {
            for (s, c) in sum.iter_mut().zip(c.to_array()) {
                *s += f32::from(c) * part;
            }
        }
        let [r, g, b, a] = sum.map(|n| n as u8);
        Color32::from_rgba_premultiplied(r, g, b, a)
    }
}

/// `a * b / 255`, rounded.
fn part(a: u8, b: u8) -> u8 {
    let n = u32::from(a) * u32::from(b) + 128;
    ((n + (n >> 8)) >> 8) as u8
}

fn times(a: Color32, b: Color32) -> Color32 {
    if b == Color32::WHITE {
        return a;
    }
    let (a, b) = (a.to_array(), b.to_array());
    let [r, g, b, a] = [0, 1, 2, 3].map(|i| part(a[i], b[i]));
    Color32::from_rgba_premultiplied(r, g, b, a)
}

/// `top` laid over the pixel `under` (0xAARRGGBB).
fn over(top: Color32, under: u32) -> u32 {
    let [r, g, b, a] = top.to_array();
    let rest = 255 - a;
    let [ub, ug, ur, ua] = under.to_le_bytes();
    let mix = |t: u8, u: u8| t.saturating_add(part(u, rest));
    u32::from_le_bytes([mix(b, ub), mix(g, ug), mix(r, ur), mix(a, ua)])
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::{pos2, vec2, Pos2, Rect};

    const RED: u32 = 0xFFFF0000;

    /// A white texel at (0, 0), then black, transparent and white ones.
    fn textures() -> TexturesDelta {
        let pixels = vec![
            Color32::WHITE,
            Color32::BLACK,
            Color32::TRANSPARENT,
            Color32::WHITE,
        ];
        let image = egui::ColorImage::new([2, 2], pixels);
        let mut delta = TexturesDelta::default();
        delta.push(
            TextureId::default(),
            ImageDelta::full(image, egui::TextureOptions::LINEAR),
        );
        delta
    }

    fn draw(clip: Rect, scale: f32, mesh: Mesh) -> Canvas {
        let mut canvas = Canvas::default();
        let shape = ClippedPrimitive {
            clip_rect: clip,
            primitive: Primitive::Mesh(mesh),
        };
        canvas.paint([10, 10], scale, textures(), &[shape]);
        canvas
    }

    fn count(c: &Canvas, color: u32) -> usize {
        c.pixels.iter().filter(|p| **p == color).count()
    }

    #[test]
    fn a_rectangle_covers_its_pixels_once_and_stays_in_the_clip() {
        let all = Rect::from_min_size(Pos2::ZERO, vec2(10.0, 10.0));
        let mut mesh = Mesh::default();
        mesh.add_colored_rect(
            Rect::from_min_max(pos2(1.0, 2.0), pos2(9.0, 8.0)),
            Color32::RED,
        );
        assert_eq!(count(&draw(all, 1.0, mesh.clone()), RED), 48);
        let clip = Rect::from_min_max(pos2(3.0, 3.0), pos2(5.0, 20.0));
        assert_eq!(count(&draw(clip, 1.0, mesh), RED), 10);
    }

    /// The two triangles of a see-through square share the diagonal: no pixel is drawn twice or left out.
    #[test]
    fn a_shared_side_is_drawn_once() {
        let all = Rect::from_min_size(Pos2::ZERO, vec2(10.0, 10.0));
        let half = Color32::from_rgba_premultiplied(128, 0, 0, 128);
        let mut mesh = Mesh::default();
        mesh.add_colored_rect(all, half);
        assert_eq!(count(&draw(all, 1.0, mesh), 0x80800000), 100);
        // A fan around an uneven middle, in both winding orders.
        let mut fan = Mesh::default();
        for (x, y) in [
            (4.3, 5.7),
            (0.0, 0.0),
            (10.0, 0.0),
            (10.0, 10.0),
            (0.0, 10.0),
        ] {
            fan.colored_vertex(pos2(x, y), half);
        }
        fan.add_triangle(0, 1, 2);
        fan.add_triangle(0, 3, 2);
        fan.add_triangle(0, 3, 4);
        fan.add_triangle(0, 1, 4);
        assert_eq!(count(&draw(all, 1.0, fan), 0x80800000), 100);
    }

    #[test]
    fn a_color_change_is_even_and_the_screen_scale_counts() {
        let all = Rect::from_min_size(Pos2::ZERO, vec2(5.0, 5.0));
        let mut mesh = Mesh::default();
        for (x, y, c) in [
            (0.0, 0.0, 0),
            (5.0, 0.0, 250),
            (5.0, 5.0, 250),
            (0.0, 5.0, 0),
        ] {
            mesh.colored_vertex(pos2(x, y), Color32::from_rgb(c, 0, 0));
        }
        mesh.add_triangle(0, 1, 2);
        mesh.add_triangle(0, 2, 3);
        let c = draw(all, 2.0, mesh);
        let red = |i: usize| (c.pixels[i] >> 16) & 0xFF;
        for (x, want) in [(0, 12), (4, 112), (9, 237)] {
            assert!(red(x).abs_diff(want) <= 1, "{x}: {}", red(x));
            assert_eq!(red(x), red(90 + x), "{x}");
        }
    }

    #[test]
    fn a_picture_keeps_its_texels_and_a_part_can_be_replaced() {
        let all = Rect::from_min_size(Pos2::ZERO, vec2(10.0, 10.0));
        let uv = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
        let mut mesh = Mesh::default();
        let place = Rect::from_min_size(pos2(4.0, 4.0), vec2(2.0, 2.0));
        mesh.add_rect_with_uv(place, uv, Color32::RED);
        let mut c = draw(all, 1.0, mesh.clone());
        let four = |c: &Canvas| [44, 45, 54, 55].map(|i| c.pixels[i]);
        assert_eq!(four(&c), [RED, 0xFF000000, 0, RED]);
        let mut delta = TexturesDelta::default();
        let image = egui::ColorImage::new([1, 1], vec![Color32::WHITE]);
        delta.push(
            TextureId::default(),
            ImageDelta::partial([0, 1], image, egui::TextureOptions::LINEAR),
        );
        let shape = ClippedPrimitive {
            clip_rect: all,
            primitive: Primitive::Mesh(mesh),
        };
        c.paint([10, 10], 1.0, delta, &[shape]);
        assert_eq!(four(&c), [RED, 0xFF000000, RED, RED]);
    }
}
