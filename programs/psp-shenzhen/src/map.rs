//! A rotating tile cache keyed by both city and square. The GE reads tile
//! storage until the next underlay, so visible slots cannot be evicted.
use crate::{
    assets::Pack,
    ge::Gpu,
    scene::{circle, color, stamp, Flat, Image, BAR, MAP, SPLIT, WIDTH},
};
use alloc::{vec, vec::Vec};
use bytemuck::{Pod, Zeroable};
use glam::{vec2, Vec2};
use pocket_cruise::{Frame, Point, COLS, ROWS, TILE_M};
const CENTRE: Vec2 = Vec2::new(342., 135.);
const SLOTS: usize = 20;
const WHITE: u32 = 0xffffffff;
const BLUE: u32 = 0xffff7715;

#[repr(C, align(64))]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Line([u8; 64]);
struct Slot {
    key: usize,
    used: u64,
    image: Vec<Line>,
}
struct Project {
    origin: Point,
    axis: Vec2,
}
impl Project {
    fn at(&self, p: Point) -> Vec2 {
        let d = p.delta(self.origin);
        CENTRE
            + vec2(
                d.x * self.axis.x + d.y * self.axis.y,
                d.y * self.axis.x - d.x * self.axis.y,
            )
    }
}

#[derive(Default, Copy, Clone)]
struct Extent {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    name: u16,
}
impl Extent {
    fn overlaps(self, b: Self) -> bool {
        self.name == b.name
            || ((self.x - b.x).abs() < self.w + b.w && (self.y - b.y).abs() < self.h + b.h)
    }
}

pub struct Map {
    slots: Vec<Slot>,
    ring: [Vec2; 24],
    frame: u64,
    palette: Vec<Line>,
    line: Vec<Flat>,
    indices: Vec<u16>,
    points: Vec<Vec2>,
    path: Vec<Vec2>,
    text: Vec<Flat>,
}

fn publish(data: &[u8]) {
    #[cfg(target_os = "psp")]
    pocket_psp_ge::cache::writeback(data);
    #[cfg(not(target_os = "psp"))]
    assert_eq!(data.as_ptr().align_offset(64), 0);
}
fn rgba(p: Vec2, c: u32) -> Flat {
    Flat::new(p, [0.; 2], c)
}
fn triangle(dst: &mut Vec<Flat>, a: Vec2, b: Vec2, c: Vec2, ink: u32) {
    dst.extend([rgba(a, ink), rgba(b, ink), rgba(c, ink)]);
}
fn disc(ring: &[Vec2; 24], dst: &mut Vec<Flat>, p: Vec2, r: f32, ink: u32) {
    let mut a = p + vec2(r, 0.);
    for dir in ring.iter().skip(1).chain(&ring[..1]) {
        let b = p + r * (*dir);
        triangle(dst, p, a, b, ink);
        a = b;
    }
}
fn sprite(p: Vec2, u: f32, v: f32, w: f32, h: f32, ink: u32) -> [Flat; 2] {
    [
        Flat::new(p, [u, v], ink),
        Flat::new(p + vec2(w, h), [u + w, v + h], ink),
    ]
}

// Emit one indexed cross section per bend. The GE interpolates the
// one-pixel casing and coverage ramp without a second overlapping stroke.
fn stroke(dst: &mut Vec<Flat>, indices: &mut Vec<u16>, points: &[Vec2], bands: &[(f32, u32)]) {
    let stride = bands.len() as u16;
    let mut before = Vec2::ZERO;
    for (i, p) in points.iter().enumerate() {
        let after = if i + 1 == points.len() {
            before
        } else {
            let delta = points[i + 1] - *p;
            if delta.length_squared() < 0.0001 {
                before
            } else {
                delta.perp().normalize()
            }
        };
        if i == 0 {
            before = after;
        }
        let miter = (before + after) / (1. + before.dot(after)).max(0.48);
        let row = dst.len() as u16;
        for &(offset, ink) in bands {
            dst.push(rgba(*p + miter * offset, ink));
        }
        if i != 0 {
            for b in row..row + stride - 1 {
                let a = b - stride;
                indices.extend_from_slice(&[a, b, b + 1, a, b + 1, a + 1]);
            }
        }
        before = after;
    }
}

// Bound screen-space error to a quarter pixel. Preserve the centre as a
// vertex so the grey and blue halves meet underneath the position marker.
fn simplify(points: &[Vec2], dst: &mut Vec<Vec2>) {
    dst.clear();
    dst.push(points[0]);
    let mut start = 0;
    while start + 1 < points.len() {
        let mut k = (start + 32).min(points.len() - 1);
        while k > start + 1 {
            let d = points[k] - points[start];
            let limit = d.length_squared() * 0.0625;
            if points[start + 1..k].iter().all(|p| {
                let e = (*p - points[start]).perp_dot(d);
                e * e <= limit
            }) {
                break;
            }
            k = start + (k - start) / 2;
        }
        dst.push(points[k]);
        start = k;
    }
}

impl Map {
    pub fn new() -> Self {
        let mut palette = vec![Line([0; 64]); 16];
        for (i, entry) in bytemuck::cast_slice_mut::<_, u32>(&mut palette)
            .iter_mut()
            .enumerate()
        {
            *entry = ((i as u32) << 24) | 0xffffff;
        }
        publish(bytemuck::cast_slice(&palette));
        Self {
            ring: circle(),
            slots: (0..SLOTS)
                .map(|_| Slot {
                    key: usize::MAX,
                    used: 0,
                    image: vec![Line([0; 64]); 1024],
                })
                .collect(),
            frame: 0,
            palette,
            line: Vec::with_capacity(1024),
            indices: Vec::with_capacity(4096),
            points: Vec::with_capacity(512),
            path: Vec::with_capacity(256),
            text: Vec::with_capacity(640),
        }
    }
    fn tile(&mut self, gpu: &mut Gpu, f: &Frame<'_>, id: usize) -> &[u8] {
        let key = f.city_index * COLS * ROWS + id;
        let index = self
            .slots
            .iter()
            .position(|slot| slot.key == key)
            .unwrap_or_else(|| {
                self.slots
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, s)| s.used)
                    .unwrap()
                    .0
            });
        let slot = &mut self.slots[index];
        if slot.key != key {
            assert!(slot.used < self.frame);
            let data = f.city.tile(id).0;
            let pixels = bytemuck::cast_slice_mut(&mut slot.image);
            if data.is_empty() {
                pixels.fill(0);
            } else {
                let result = miniz_oxide::inflate::decompress_slice_iter_to_slice(
                    pixels,
                    core::iter::once(data),
                    true,
                    false,
                );
                assert_eq!(result, Ok(65536));
            }
            publish(pixels);
            slot.key = key;
            gpu.stats.tiles += 1;
        }
        slot.used = self.frame;
        bytemuck::cast_slice(&slot.image)
    }
    fn city(&mut self, f: &Frame<'_>, pack: &Pack, gpu: &mut Gpu) {
        let offset = (f.prefs.night as usize * 2 + f.prefs.english as usize) * 262144;
        let img = &pack.overview[offset..offset + 262144];
        gpu.flat(
            Image::Atlas(img),
            &sprite(
                vec2(SPLIT as f32, 0.),
                0.,
                0.,
                MAP as f32,
                BAR as f32,
                WHITE,
            ),
            true,
        );
        let [x, y, scale] = pack.atlas;
        let position = vec2(
            SPLIT as f32 + (f.position.x - x) * scale * (MAP as f32 / 608.),
            (f.position.y - y) * scale * (BAR as f32 / 536.),
        );
        disc(&self.ring, &mut self.line, position, 14., 0x38ff7715);
        disc(&self.ring, &mut self.line, position, 7., WHITE);
        disc(&self.ring, &mut self.line, position, 4.7, BLUE);
    }
    fn streets(&mut self, f: &Frame<'_>, pack: &Pack, gpu: &mut Gpu) -> Vec2 {
        let start = stamp();
        self.frame += 1;
        let night = f.prefs.night;
        let zoom =
            (0.254 - 0.00316 * f.mps).clamp(0.177, 0.254) * (1. + 0.35 * f.prefs.zoom as f32);
        let dir = f.direction(3., 14. + f.mps * 0.78);
        let proj = Project {
            origin: f.position,
            axis: vec2(-dir.y, dir.x) * zoom,
        };
        let half = (proj.axis.x.abs() + proj.axis.y.abs()) * (TILE_M * 0.5);
        let (tx, ty) = (
            (f.position.x / TILE_M) as i32,
            (f.position.y / TILE_M) as i32,
        );
        let mut ids = [0; SLOTS];
        let mut visible = 0;
        let palette = &pack.palettes[night as usize * 1024..][..1024];
        for row in ty - 2..=ty + 2 {
            for col in tx - 2..=tx + 2 {
                let x = col as f32 * TILE_M;
                let y = row as f32 * TILE_M;
                let c = proj.at(Point {
                    x: x + TILE_M / 2.,
                    y: y + TILE_M / 2.,
                });
                if c.x + half < SPLIT as f32
                    || c.x - half > WIDTH as f32
                    || c.y + half < 0.
                    || c.y - half > BAR as f32
                {
                    continue;
                }
                assert!((0..COLS as i32).contains(&col) && (0..ROWS as i32).contains(&row));
                let id = row as usize * COLS + col as usize;
                ids[visible] = id;
                visible += 1;
                let pixels = self.tile(gpu, f, id);
                let v = |dx, dy, u, v| {
                    Flat::new(
                        proj.at(Point {
                            x: x + dx,
                            y: y + dy,
                        }),
                        [u, v],
                        WHITE,
                    )
                };
                let [a, b, c, d] = [
                    v(0., 0., 4., 4.),
                    v(TILE_M, 0., 252., 4.),
                    v(TILE_M, TILE_M, 252., 252.),
                    v(0., TILE_M, 4., 252.),
                ];
                gpu.flat(Image::Tile(pixels, palette), &[a, b, c, a, c, d], false);
            }
        }
        let tiles = stamp();
        let reach = (202. / (zoom * f.city.step)) as i32 + 3;
        self.points.clear();
        for i in -reach..=reach {
            self.points.push(if i == 0 {
                CENTRE
            } else {
                proj.at(f.city.sample(f.at as i32 + i).point)
            });
        }
        let mut path = core::mem::take(&mut self.text);
        path.clear();
        self.route(reach as usize, night);
        let mesh = stamp();
        gpu.ribbon(&self.line, &self.indices);
        let upload = stamp();
        self.line.clear();
        self.labels(f, pack, &proj, &ids[..visible], gpu, &mut path);
        self.text = path;
        gpu.stats.stages[2] = tiles.wrapping_sub(start);
        gpu.stats.stages[3] = mesh.wrapping_sub(tiles);
        gpu.stats.stages[4] = upload.wrapping_sub(mesh);
        gpu.stats.stages[5] = stamp().wrapping_sub(upload);
        let p = CENTRE;
        disc(&self.ring, &mut self.line, p, 20., 0x24ff7715);
        for (s, ink) in [(1.13, WHITE), (0.90, BLUE)] {
            let tip = p + vec2(0., -14.) * s;
            let notch = p + vec2(0., 6.) * s;
            for side in [-1., 1.] {
                triangle(
                    &mut self.line,
                    tip,
                    p + vec2(side * 11.0, 11.) * s,
                    notch,
                    ink,
                );
            }
        }
        vec2(-dir.x, dir.y)
    }
    fn route(&mut self, n: usize, night: bool) {
        let path = &mut self.path;
        self.indices.clear();
        let edge = if night { color(0x2c3a4d) } else { WHITE };
        let fill = if night {
            color(0x808e9c)
        } else {
            color(0x98aabe)
        };
        let fade = edge & 0xffffff;
        simplify(&self.points[..=n], path);
        stroke(
            &mut self.line,
            &mut self.indices,
            path,
            &[
                (-3., fade),
                (-2., edge),
                (-1., fill),
                (1., fill),
                (2., edge),
                (3., fade),
            ],
        );
        let edge = if night { color(0x123762) } else { WHITE };
        let fade = edge & 0xffffff;
        let casing = color(0x004fd0);
        let fill = color(0x1685ff);
        simplify(&self.points[n..], path);
        stroke(
            &mut self.line,
            &mut self.indices,
            path,
            &[
                (-4.5, fade),
                (-3.5, edge),
                (-2.5, casing),
                (-1.5, fill),
                (1.5, fill),
                (2.5, casing),
                (3.5, edge),
                (4.5, fade),
            ],
        );
    }

    fn labels(
        &self,
        f: &Frame<'_>,
        pack: &Pack,
        proj: &Project,
        ids: &[usize],
        gpu: &mut Gpu,
        text: &mut Vec<Flat>,
    ) {
        let mut placed = [Extent::default(); 13];
        for (i, (x, y, w, h)) in [
            (294, 32, 95, 33),
            (280, 213, 82, 29),
            (455, 35, 20, 30),
            (412, 235, 68, 10),
            (342, 135, 17, 17),
        ]
        .into_iter()
        .enumerate()
        {
            placed[i] = Extent {
                x,
                y,
                w,
                h,
                name: u16::MAX,
            };
        }
        let mut n = 5;
        let mut page = 0;
        let night = f.prefs.night;
        let draw = |gpu: &mut Gpu, page: usize, items: &mut Vec<Flat>| {
            gpu.flat(
                Image::Glyphs(
                    &pack.glyphs[page * 262144..][..262144],
                    bytemuck::cast_slice(&self.palette),
                ),
                items,
                true,
            );
            items.clear();
        };
        'all: for group in 0..4 {
            for &id in ids {
                for &item in f.city.tile(id).1 {
                    let rank = match item.kind {
                        10 => 2,
                        6..=9 => 0,
                        3..=5 => 1,
                        _ => 3,
                    };
                    if rank != group {
                        continue;
                    }
                    let p = proj.at(item.point());
                    let x = (p.x + 0.5) as i32;
                    let y = (p.y + 0.5) as i32;
                    if x <= SPLIT || x >= WIDTH || !(9..BAR - 10).contains(&y) {
                        continue;
                    }
                    let offset = (item.name as usize * 2 + f.prefs.english as usize) * 4;
                    let index =
                        u32::from_le_bytes(pack.runs[offset..offset + 4].try_into().unwrap())
                            as usize;
                    let run = &pack.runs[index..];
                    let width = u16::from_le_bytes([run[0], run[1]]) as i32;
                    let num = u16::from_le_bytes([run[2], run[3]]) as usize;
                    let area = Extent {
                        x,
                        y,
                        w: width / 2 + 6,
                        h: 9,
                        name: item.name,
                    };
                    if x - area.w < SPLIT + 1
                        || x + area.w > WIDTH - 1
                        || placed[..n].iter().any(|b| area.overlaps(*b))
                        || self.points.iter().step_by(2).any(|q| {
                            (q.x - x as f32).abs() < area.w as f32 && (q.y - y as f32).abs() < 9.
                        })
                    {
                        continue;
                    }
                    placed[n] = area;
                    n += 1;
                    gpu.stats.labels += 1;
                    let (day, dark) = match item.kind {
                        6 => (0x287653, 0x82d7b4),
                        7 => (0x273b53, 0xf8fbff),
                        8 => (0x674c99, 0xc5b2f6),
                        9 => (0x297b9a, 0x8cddfa),
                        _ => (0x51657b, 0xbdcadc),
                    };
                    for shift in [1, 0] {
                        let mut left = x - width / 2 - 1;
                        let ink = if shift == 1 {
                            if night {
                                color(0x17202d)
                            } else {
                                WHITE
                            }
                        } else {
                            color(if night { dark } else { day })
                        };
                        for c in run[4..4 + num * 4].as_chunks::<4>().0 {
                            if page != c[3] as usize {
                                draw(gpu, page, text);
                                page = c[3] as usize;
                            }
                            text.extend(sprite(
                                vec2(left as f32, (y - 6 + shift) as f32),
                                c[0] as f32 * 14.,
                                c[1] as f32 * 14.,
                                14.,
                                14.,
                                ink,
                            ));
                            left += c[2] as i32;
                        }
                    }
                    if n == placed.len() {
                        break 'all;
                    }
                }
            }
        }
        draw(gpu, page, text);
    }
    pub fn draw(&mut self, f: &Frame<'_>, pack: &Pack, gpu: &mut Gpu) {
        self.line.clear();
        let north = if f.prefs.overview {
            self.city(f, pack, gpu);
            vec2(0., -1.)
        } else {
            self.streets(f, pack, gpu)
        };
        let p = vec2(455., 25.);
        disc(
            &self.ring,
            &mut self.line,
            p + vec2(0., 1.),
            17.,
            0x1b000000,
        );
        disc(
            &self.ring,
            &mut self.line,
            p,
            16.,
            if f.prefs.night {
                color(0x243045)
            } else {
                WHITE
            },
        );
        let side = north.perp() * 3.6;
        triangle(
            &mut self.line,
            p - side,
            p + side,
            p + north * 10.,
            color(0xf74640),
        );
        triangle(
            &mut self.line,
            p - side,
            p + side,
            p - north * 10.,
            if f.prefs.night {
                WHITE
            } else {
                color(0x182230)
            },
        );
        gpu.flat(Image::Solid, &self.line, false);
    }
}
