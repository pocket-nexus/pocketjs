//! Recovering one projected image from the triangles the core emits for it.
//!
//! A 2.5D image arrives as up to 64 cells of two TEX_TRIs, and a transformed
//! image cut by a clip edge as a fan. All of them sample one projective map
//! from texture to screen, so an executor with `blit_quad` draws the image
//! with one command.

use pocket_drivers::TexView;

use crate::geom::{xy, Clip, Point, Rect};

/// Words of one TEX_TRI.
pub const TEX_TRI_WORDS: usize = 12;

/// Vertices are rounded to pixels before and after the fit.
const MAX_ERROR: f32 = 1.5;

/// Largest ratio between the projection factors of two source corners.
const MAX_FORESHORTENING: f32 = 8.0;

/// Corners beyond this distance from the viewport stay on the CPU.
const MAX_CORNER: f32 = 4096.0;

#[derive(Clone, Copy, Default)]
struct Vertex {
    x: f32,
    y: f32,
    u: f32,
    v: f32,
}

fn vertices(words: &[u32]) -> impl Iterator<Item = [Vertex; 3]> + Clone + '_ {
    words.as_chunks::<TEX_TRI_WORDS>().0.iter().map(|op| {
        [2usize, 5, 8].map(|at| {
            let (x, y) = xy(op[at]);
            Vertex {
                x: x as f32,
                y: y as f32,
                u: f32::from_bits(op[at + 1]),
                v: f32::from_bits(op[at + 2]),
            }
        })
    })
}

/// Texture area of one TEX_TRI as a fraction of the whole texture. The sum
/// over one image never exceeds 1.
pub fn texture_area(op: &[u32]) -> f32 {
    vertices(op)
        .map(|[a, b, c]| cross(a.u, a.v, b.u, b.v, c.u, c.v).abs() * 0.5)
        .sum()
}

/// 1 or -1 by the sign of the texture's winding on screen, 0 when a triangle
/// has no area. It is constant within one image and flips where the texture is
/// mirrored.
pub fn winding(op: &[u32]) -> i32 {
    vertices(op)
        .map(|[a, b, c]| {
            let sign = cross(a.u, a.v, b.u, b.v, c.u, c.v) * cross(a.x, a.y, b.x, b.y, c.x, c.y);
            (sign > 0.0) as i32 - (sign < 0.0) as i32
        })
        .sum()
}

fn cross(ax: f32, ay: f32, bx: f32, by: f32, cx: f32, cy: f32) -> f32 {
    (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
}

/// Screen positions are fitted in units of this many pixels.
const UNIT: f32 = 256.0;

/// Variance of a rounded coordinate over the variance expected of `g` and
/// `h`. It keeps a fan of few vertices affine.
const RIDGE: f32 = 1.5e-5;

/// `x = (a u + b v + c) / w`, `y = (d u + e v + f) / w`, `w = g u + h v + 1`.
#[derive(Clone, Copy, Default)]
struct Map {
    x: [f32; 3],
    y: [f32; 3],
    w: [f32; 2],
}

impl Map {
    fn apply(&self, u: f32, v: f32) -> (f32, f32, f32) {
        let w = self.w[0] * u + self.w[1] * v + 1.0;
        let axis = |p: [f32; 3]| (p[0] * u + p[1] * v + p[2]) / w;
        (axis(self.x), axis(self.y), w)
    }

    /// Least squares over every vertex, each weighted by the projection
    /// factor `self` gives it. For a fixed `w` the two axes are linear fits
    /// on (u, v, 1), which leaves two unknowns.
    fn refine(&self, points: impl Iterator<Item = Vertex>) -> Option<Map> {
        let mut a = [[0.0f32; 3]; 3];
        // Per axis: c = sum(q x), b = sum(q x (u, v)), d = sum(x x (u, v, 1) (u, v)).
        let mut c = [[0.0f32; 3]; 2];
        let mut b = [[[0.0f32; 3]; 2]; 2];
        let mut d = [[0.0f32; 2]; 2];
        let mut e = [0.0f32; 2];
        for p in points {
            let w = self.w[0] * p.u + self.w[1] * p.v + 1.0;
            let weight = 1.0 / (w * w).max(0.01);
            let q = [p.u, p.v, 1.0];
            for i in 0..3 {
                for j in 0..3 {
                    a[i][j] += weight * q[i] * q[j];
                }
            }
            for (axis, value) in [p.x, p.y].into_iter().enumerate() {
                for i in 0..3 {
                    c[axis][i] += weight * value * q[i];
                    for k in 0..2 {
                        b[axis][k][i] += weight * value * q[i] * q[k];
                    }
                }
                for k in 0..2 {
                    e[k] += weight * value * value * q[k];
                    for l in 0..2 {
                        d[k][l] += weight * value * value * q[k] * q[l];
                    }
                }
            }
        }
        let inverse = invert(a)?;
        let solve = |r: [f32; 3]| inverse.map(|row| dot(row, r));
        d[0][0] += RIDGE;
        d[1][1] += RIDGE;
        let mut r = [-e[0], -e[1]];
        for axis in 0..2 {
            let fit = solve(c[axis]);
            let slopes = b[axis].map(solve);
            for k in 0..2 {
                r[k] += dot(b[axis][k], fit);
                for l in 0..2 {
                    d[k][l] -= dot(b[axis][k], slopes[l]);
                }
            }
        }
        let det = d[0][0] * d[1][1] - d[0][1] * d[1][0];
        if det.is_nan() || det <= 0.0 {
            return None;
        }
        let w = [
            (r[0] * d[1][1] - r[1] * d[0][1]) / det,
            (r[1] * d[0][0] - r[0] * d[1][0]) / det,
        ];
        let axis = |at: usize| {
            solve(core::array::from_fn(|i| {
                c[at][i] + b[at][0][i] * w[0] + b[at][1][i] * w[1]
            }))
        };
        Some(Map {
            x: axis(0),
            y: axis(1),
            w,
        })
    }
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Inverse of a symmetric matrix.
fn invert(m: [[f32; 3]; 3]) -> Option<[[f32; 3]; 3]> {
    let minor = |i: usize, j: usize| {
        let (r, s, c, d) = ((i + 1) % 3, (i + 2) % 3, (j + 1) % 3, (j + 2) % 3);
        m[r][c] * m[s][d] - m[r][d] * m[s][c]
    };
    let det = dot(m[0], [minor(0, 0), minor(0, 1), minor(0, 2)]);
    (det > 1e-6).then(|| core::array::from_fn(|i| core::array::from_fn(|j| minor(i, j) / det)))
}

/// The source rectangle and its destination quad (TL, BL, BR, TR) drawn by
/// the consecutive TEX_TRIs in `words`, or `None` when they are not one
/// projected image clipped to `clip`.
pub fn recover(view: &TexView<'_>, words: &[u32], clip: Clip) -> Option<(Rect, [Point; 4])> {
    let all = || vertices(words).flatten();
    let first = all().next()?;
    let (mut u0, mut v0, mut u1, mut v1) = (first.u, first.v, first.u, first.v);
    for p in all() {
        if !(0.0..=1.0).contains(&p.u) || !(0.0..=1.0).contains(&p.v) {
            return None;
        }
        (u0, v0) = (u0.min(p.u), v0.min(p.v));
        (u1, v1) = (u1.max(p.u), v1.max(p.v));
    }
    // Source pixels the triangles touch. A cut edge lies outside `clip`, so
    // rounding it outwards adds no visible texel.
    let (w, h) = (view.w as f32, view.h as f32);
    let (x0, y0) = ((u0 * w + 1e-3) as u32, (v0 * h + 1e-3) as u32);
    let (x1, y1) = (ceil(u1 * w - 1e-3), ceil(v1 * h - 1e-3));
    let source = Rect {
        x: x0,
        y: y0,
        w: x1.checked_sub(x0)?,
        h: y1.checked_sub(y0)?,
    };
    if source.is_empty() {
        return None;
    }
    // From here on (u, v) is relative to the center of the source rectangle
    // and (x, y) to the first vertex.
    let local = |p: Vertex| Vertex {
        x: (p.x - first.x) / UNIT,
        y: (p.y - first.y) / UNIT,
        u: (p.u * w - x0 as f32) / source.w as f32 - 0.5,
        v: (p.v * h - y0 as f32) / source.h as f32 - 0.5,
    };
    let map = Map::default()
        .refine(all().map(local))?
        .refine(all().map(local))?;

    let mut covered = 0.0;
    for triangle in vertices(words) {
        for p in triangle {
            let p = local(p);
            let (x, y, _) = map.apply(p.u, p.v);
            let error = (x - p.x).abs().max((y - p.y).abs()) * UNIT;
            if error.is_nan() || error > MAX_ERROR {
                return None;
            }
        }
        let [a, b, c] = triangle;
        covered += cross(a.x, a.y, b.x, b.y, c.x, c.y).abs() * 0.5;
    }

    let quad = [(-0.5, -0.5), (-0.5, 0.5), (0.5, 0.5), (0.5, -0.5)].map(|(u, v)| map.apply(u, v));
    let (mut near, mut far) = (f32::MIN_POSITIVE, f32::MAX);
    for (x, y, w) in quad {
        near = near.max(w);
        far = far.min(w);
        let extent = x.abs().max(y.abs()) * UNIT;
        if extent.is_nan() || extent >= MAX_CORNER {
            return None;
        }
    }
    if !(far > 0.0 && near <= far * MAX_FORESHORTENING) {
        return None;
    }
    let quad = quad.map(|(x, y, _)| (x * UNIT + first.x, y * UNIT + first.y));

    // The triangles must fill the quad, or another image of the same texture
    // ended up in this run.
    let visible = clipped_area(quad, clip);
    let bounds = quad.iter().fold((0.0f32, 0.0f32), |acc, &(x, y)| {
        (
            acc.0.max((x - quad[0].0).abs()),
            acc.1.max((y - quad[0].1).abs()),
        )
    });
    let missing = (visible - covered).abs();
    if missing.is_nan() || missing > bounds.0 + bounds.1 {
        return None;
    }
    Some((
        source,
        quad.map(|(x, y)| Point {
            x: round(x),
            y: round(y),
        }),
    ))
}

/// Area of a convex quad inside `clip`.
fn clipped_area(quad: [(f32, f32); 4], clip: Clip) -> f32 {
    let mut poly = [(0.0f32, 0.0f32); 8];
    poly[..4].copy_from_slice(&quad);
    let mut count = 4;
    // Keep the side where `sign * coordinate <= bound`.
    for (vertical, sign, bound) in [
        (false, -1.0, -clip.x0 as f32),
        (false, 1.0, clip.x1 as f32),
        (true, -1.0, -clip.y0 as f32),
        (true, 1.0, clip.y1 as f32),
    ] {
        let distance = |p: (f32, f32)| sign * if vertical { p.1 } else { p.0 } - bound;
        let input = poly;
        let mut kept = 0;
        for at in 0..count {
            let (a, b) = (input[at], input[(at + 1) % count]);
            let (da, db) = (distance(a), distance(b));
            let mut keep = |p| {
                if kept < poly.len() {
                    poly[kept] = p;
                    kept += 1;
                }
            };
            if da <= 0.0 {
                keep(a);
            }
            if (da < 0.0 && db > 0.0) || (da > 0.0 && db < 0.0) {
                let t = da / (da - db);
                keep((a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t));
            }
        }
        count = kept;
    }
    (1..count.max(2) - 1)
        .map(|at| {
            cross(
                poly[0].0,
                poly[0].1,
                poly[at].0,
                poly[at].1,
                poly[at + 1].0,
                poly[at + 1].1,
            )
        })
        .sum::<f32>()
        .abs()
        * 0.5
}

fn ceil(value: f32) -> u32 {
    let whole = value as u32;
    whole + (whole as f32 != value && value > 0.0) as u32
}

fn round(value: f32) -> i32 {
    let whole = (value + 0.5) as i32;
    whole - (whole as f32 > value + 0.5) as i32
}
