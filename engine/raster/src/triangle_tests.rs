extern crate std;

use super::{
    bgr565_to_rgb565, blend_rgb565_branchless, blend_rgb565_packed, div_nonnegative, edge_bias,
    orient, pack_rgb565, pack_rgba4444_to_rgb565, tex_tri_nearest,
    tex_tri_nearest_565_rgb565_fixed16, tex_tri_nearest_psm5650_rgb565_fixed16,
    tex_tri_nearest_rgba4444_rgb565_fixed16, tex_tri_nearest_rgba8888_rgb565_fixed16,
    FetchBgr565Words, FetchRgb565Words, FetchRgba4444Words, FetchRgba8888Words, FixedTriInput,
    Rgb565Target, TexTriRows, TexTriangle, TriangleRow,
    TriangleRows, TriangleRows32,
};
use std::{vec, vec::Vec};

/// The previous per-pixel traversal is an independent oracle: compare both
/// coverage and the exact weights consumed by color/UV interpolation.
fn compare(mut points: [(i64, i64); 3], y: i32, min_x: i32, max_x: i32) {
    let [a, b, c] = points;
    let area = orient(a.0, a.1, b.0, b.1, c.0, c.1);
    if area == 0 {
        return;
    }
    if area < 0 {
        points.swap(1, 2);
    }
    let [a, b, c] = points;
    let bias = [edge_bias(b, c), edge_bias(c, a), edge_bias(a, b)];
    let expected: Vec<_> = (min_x..max_x)
        .filter_map(|x| {
            let sx = 2 * x as i64 + 1;
            let sy = 2 * y as i64 + 1;
            let weights = [
                orient(b.0, b.1, c.0, c.1, sx, sy),
                orient(c.0, c.1, a.0, a.1, sx, sy),
                orient(a.0, a.1, b.0, b.1, sx, sy),
            ];
            weights
                .iter()
                .zip(bias)
                .all(|(&w, bias)| w >= bias)
                .then_some((x, weights))
        })
        .collect();
    let actual: Vec<_> = TriangleRow::new(a, b, c, y, min_x, max_x).collect();
    assert_eq!(
        actual, expected,
        "points={points:?} y={y} clip={min_x}..{max_x}"
    );
}

#[test]
fn spans_match_pixel_edge_tests_for_thin_and_extreme_triangles() {
    let triangles = [
        [(0, 0), (1, 60), (2, 60)],
        [(-60, 3), (60, 4), (60, 5)],
        [(0, 0), (32, 32), (32, 0)],
        [(-32768, -32768), (32767, 32767), (32767, -32768)],
        [(-32768, 0), (32767, 1), (32767, -1)],
        [(8, -32768), (9, 32767), (10, 32767)],
    ];
    for triangle in triangles {
        for scale in 1..=4 {
            let points = triangle.map(|(x, y)| (2 * scale * x, 2 * scale * y));
            for y in -3..36 {
                for (left, right) in [(-20, 40), (0, 32), (8, 9), (8, 8), (40, 20)] {
                    compare(points, y, left, right);
                }
            }
        }
    }
}

#[test]
fn clipped_random_triangle_rows_preserve_coverage_and_weights() {
    let mut seed = 0xa68c_519fu32;
    let mut next = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        ((seed >> 16) as i32 % 160) - 80
    };
    for _ in 0..2000 {
        let points = std::array::from_fn(|_| (2 * next() as i64, 2 * next() as i64));
        for y in -4..20 {
            compare(points, y, -16, 32);
        }
    }
}

#[test]
fn triangles_sharing_an_edge_cover_each_pixel_centre_once() {
    // Quads fanned into two triangles, with diagonals that run through
    // pixel centres: every centre inside the quad belongs to exactly one
    // triangle, including the centres on the shared diagonal and on the
    // shared edges of neighbouring quads.
    let quads: [[(i64, i64); 4]; 4] = [
        [(0, 0), (8, 0), (8, 8), (0, 8)],
        [(8, 0), (0, 0), (0, 8), (8, 8)],
        [(4, 0), (8, 4), (4, 8), (0, 4)],
        [(1, 0), (10, 3), (7, 12), (-2, 9)],
    ];
    for quad in quads {
        let quad = quad.map(|(x, y)| (2 * x, 2 * y));
        let mut hits = std::collections::BTreeMap::<(i32, i32), u32>::new();
        for tri in [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]] {
            let mut tri = tri;
            if orient(tri[0].0, tri[0].1, tri[1].0, tri[1].1, tri[2].0, tri[2].1) < 0 {
                tri.swap(1, 2);
            }
            for y in -4..16 {
                for (x, _) in TriangleRow::new(tri[0], tri[1], tri[2], y, -4, 16) {
                    *hits.entry((x, y)).or_default() += 1;
                }
            }
        }
        assert!(!hits.is_empty());
        assert!(
            hits.values().all(|&n| n == 1),
            "quad {quad:?} covers {:?} twice",
            hits.iter().filter(|(_, &n)| n > 1).collect::<Vec<_>>()
        );
    }
    // Two 4x4 squares sharing the edge x = 4 (doubled coordinate 8) tile
    // the row without a gap or an overlap.
    let mut row = Vec::new();
    for tri in [
        [(0, 0), (8, 0), (8, 8)],
        [(0, 0), (8, 8), (0, 8)],
        [(8, 0), (16, 0), (16, 8)],
        [(8, 0), (16, 8), (8, 8)],
    ] {
        let mut tri = tri;
        if orient(tri[0].0, tri[0].1, tri[1].0, tri[1].1, tri[2].0, tri[2].1) < 0 {
            tri.swap(1, 2);
        }
        row.extend(TriangleRow::new(tri[0], tri[1], tri[2], 1, -4, 16).map(|(x, _)| x));
    }
    row.sort();
    assert_eq!(row, (0..8).collect::<Vec<_>>());
}

#[test]
fn narrow_weights_round_to_the_same_float() {
    for center in [0i64, 1 << 16, 1 << 24, 1 << 30, i32::MAX as i64] {
        for offset in -256..=256 {
            let value = center + offset;
            if !(0..=i32::MAX as i64).contains(&value) {
                continue;
            }
            assert_eq!((value as f32).to_bits(), (value as i32 as f32).to_bits());
        }
    }
}

/// Rows stepped by addition equal rows set up from the vertices, for
/// vertices on the pixel grid (even doubled coordinates) and between its
/// lines (odd ones).
#[test]
fn stepped_rows_equal_rows_computed_from_the_vertices() {
    let mut seed = 0x51f1_5eedu32;
    let mut next = |range: i32| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        ((seed >> 16) as i32 % range) - range / 2
    };
    for case in 0..4000 {
        // Mostly small triangles; every eighth spans the i16 range.
        let range = if case % 8 == 0 { 65536 } else { 200 };
        let grid = if case % 3 == 0 { 1 } else { 2 };
        let mut points: [(i64, i64); 3] =
            std::array::from_fn(|_| (grid * next(range) as i64, grid * next(range) as i64));
        let area = orient(
            points[0].0,
            points[0].1,
            points[1].0,
            points[1].1,
            points[2].0,
            points[2].1,
        );
        if area == 0 {
            continue;
        }
        if area < 0 {
            points.swap(1, 2);
        }
        let [a, b, c] = points;
        let (min_x, max_x) = (next(80), next(80) + 60);
        let first = next(60);
        let mut rows = TriangleRows::new(a, b, c, first, min_x, max_x);
        for y in first..first + 40 {
            // `compare` holds `TriangleRow::new` to the per-pixel edge tests.
            compare(points, y, min_x, max_x);
            let expected: Vec<_> = TriangleRow::new(a, b, c, y, min_x, max_x).collect();
            let actual: Vec<_> = rows.next_row().collect();
            assert_eq!(
                actual, expected,
                "points={points:?} y={y} clip={min_x}..{max_x}"
            );
        }
    }
}

/// Stepped rows keep the fill rule: a 3 x 3 block of equal parallelograms,
/// each fanned into two triangles, covers every pixel centre of the middle
/// parallelogram exactly once, its sides and corners included, with
/// vertices on the grid and half a pixel off it. The sides run at slopes
/// that pass through pixel centres; with odd doubled coordinates so do the
/// horizontal ones, where the top rule decides.
#[test]
fn stepped_rows_of_fanned_quads_cover_each_pixel_centre_once() {
    let mut seed = 0x0bad_5eedu32;
    let mut next = |range: i32| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 16) as i32 % range
    };
    let (mut on_edge, mut on_horizontal_edge, mut inside) = (0, 0, 0);
    for case in 0..800 {
        let k = 1 + next(5) as i64;
        let (e, f) = match case % 5 {
            0 => ((k, 0), (0, k)),
            1 => ((k, k), (-k, k)),
            2 => ((3 * k, k), (-k, 3 * k)),
            3 => ((2 * k, -k), (k, 2 * k)),
            _ => (
                (1 + next(9) as i64, next(9) as i64 - 4),
                (next(9) as i64 - 4, 1 + next(9) as i64),
            ),
        };
        let cross = e.0 * f.1 - e.1 * f.0;
        if cross == 0 {
            continue;
        }
        // Doubled coordinates: even vertices sit on the grid, odd ones on
        // pixel centres or half way between grid lines.
        let grid = if case % 2 == 0 { 2 } else { 1 };
        let (e, f) = ((grid * e.0, grid * e.1), (grid * f.0, grid * f.1));
        let cross = grid * grid * cross;
        let origin = (grid * (next(12) as i64 - 4), grid * (next(12) as i64 - 4));
        let mut hits = std::collections::BTreeMap::<(i32, i32), u32>::new();
        for (i, j) in (0..3).flat_map(|i| (0..3).map(move |j| (i as i64, j as i64))) {
            let p0 = (origin.0 + i * e.0 + j * f.0, origin.1 + i * e.1 + j * f.1);
            let quad = [
                p0,
                (p0.0 + e.0, p0.1 + e.1),
                (p0.0 + e.0 + f.0, p0.1 + e.1 + f.1),
                (p0.0 + f.0, p0.1 + f.1),
            ];
            for tri in [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]] {
                let mut tri = tri;
                if orient(tri[0].0, tri[0].1, tri[1].0, tri[1].1, tri[2].0, tri[2].1) < 0 {
                    tri.swap(1, 2);
                }
                let mut rows = TriangleRows::new(tri[0], tri[1], tri[2], -40, -40, 110);
                for y in -40..110 {
                    for (x, weights) in rows.next_row() {
                        *hits.entry((x, y)).or_default() += 1;
                        // A centre with a zero weight lies on that edge.
                        let edges = [(tri[1], tri[2]), (tri[2], tri[0]), (tri[0], tri[1])];
                        for (&w, (u, v)) in weights.iter().zip(edges) {
                            if w == 0 {
                                on_edge += 1;
                                on_horizontal_edge += usize::from(u.1 == v.1);
                            }
                        }
                    }
                }
            }
        }
        // Every centre in the closed middle parallelogram is interior to
        // the block: p = middle + s * e + t * f with 0 <= s, t <= 1.
        let middle = (origin.0 + e.0 + f.0, origin.1 + e.1 + f.1);
        for y in -40..110 {
            for x in -40..110 {
                let d = (2 * x as i64 + 1 - middle.0, 2 * y as i64 + 1 - middle.1);
                let s = (d.0 * f.1 - d.1 * f.0) * cross.signum();
                let t = (e.0 * d.1 - e.1 * d.0) * cross.signum();
                if (0..=cross.abs()).contains(&s) && (0..=cross.abs()).contains(&t) {
                    inside += 1;
                    assert_eq!(
                        hits.get(&(x, y)).copied().unwrap_or(0),
                        1,
                        "case {case} e={e:?} f={f:?} origin={origin:?} centre ({x}, {y})"
                    );
                }
            }
        }
        assert!(
            hits.values().all(|&n| n == 1),
            "case {case} e={e:?} f={f:?} covers {:?} more than once",
            hits.iter().filter(|(_, &n)| n > 1).collect::<Vec<_>>()
        );
    }
    // The cases do hold centres, and put covered ones on edges, horizontal
    // ones included.
    assert!(inside > 10_000, "{inside} centres in the middle quads");
    assert!(on_edge > 1000, "{on_edge} covered centres on an edge");
    assert!(
        on_horizontal_edge > 100,
        "{on_horizontal_edge} covered centres on a horizontal edge"
    );
}

/// The top rule through stepped rows: pixel centres on a horizontal edge
/// (odd doubled y) belong to the triangle below it, whose top edge it is.
#[test]
fn stepped_rows_give_a_centre_on_a_horizontal_edge_to_the_triangle_below() {
    let row = |tri: [(i64, i64); 3]| -> Vec<i32> {
        let mut tri = tri;
        if orient(tri[0].0, tri[0].1, tri[1].0, tri[1].1, tri[2].0, tri[2].1) < 0 {
            tri.swap(1, 2);
        }
        // Row 2 has its centres at doubled y = 5, the shared edge.
        let mut rows = TriangleRows::new(tri[0], tri[1], tri[2], 2, -4, 12);
        rows.next_row().map(|(x, _)| x).collect()
    };
    let below = row([(1, 5), (9, 5), (5, 11)]);
    let above = row([(1, 5), (9, 5), (5, -1)]);
    // Centres at doubled x = 3, 5 and 7 lie inside the edge. The one at
    // x = 1 is the triangle's top-left corner, on two edges of bias 0; the
    // one at x = 9 is on its right edge.
    assert_eq!(below, [0, 1, 2, 3]);
    assert_eq!(above, [] as [i32; 0]);
}

#[test]
fn narrow_division_equals_wide_division() {
    for n in [
        0i64,
        1,
        2,
        255,
        u32::MAX as i64 - 1,
        u32::MAX as i64,
        u32::MAX as i64 + 1,
        1 << 40,
        i64::MAX,
    ] {
        for d in [
            1i64,
            2,
            3,
            7,
            1 << 20,
            u32::MAX as i64,
            u32::MAX as i64 + 1,
            1 << 40,
        ] {
            assert_eq!(div_nonnegative(n, d), n / d, "{n} / {d}");
        }
    }
}

#[test]
fn triangle_rows32_next_span_matches_triangle_rows_exact() {
    let cases = [
        ((10, 5), (90, 20), (35, 110), (0, 0, 128, 128)),
        ((-20, -10), (150, 30), (40, 180), (12, 16, 100, 96)),
        ((0, 0), (64, 0), (32, 64), (0, 0, 64, 64)),
        ((5, 5), (5, 70), (70, 70), (0, 10, 80, 42)),
        ((200, 10), (410, 380), (30, 420), (0, 32, 466, 64)),
        ((0, 0), (16_000, 0), (0, 16_000), (0, 0, 16_000, 4)),
        ((0, 0), (16, 0), (0, 16), (7, 0, 8, 16)),
        ((0, 0), (16, 0), (0, 16), (7, 0, 7, 16)),
    ];
    for (a, b, c, (cx0, cy0, cx1, cy1)) in cases {
        let (ax, ay) = (2 * a.0 as i64, 2 * a.1 as i64);
        let (mut bx, mut by) = (2 * b.0 as i64, 2 * b.1 as i64);
        let (mut cx, mut cy) = (2 * c.0 as i64, 2 * c.1 as i64);
        if orient(ax, ay, bx, by, cx, cy) < 0 {
            core::mem::swap(&mut bx, &mut cx);
            core::mem::swap(&mut by, &mut cy);
        }
        let min_x = a.0.min(b.0).min(c.0).max(cx0);
        let max_x = a.0.max(b.0).max(c.0).min(cx1);
        let min_y = a.1.min(b.1).min(c.1).max(cy0);
        let max_y = a.1.max(b.1).max(c.1).min(cy1);
        let mut r64 = TriangleRows::new((ax, ay), (bx, by), (cx, cy), min_y, min_x, max_x);
        let mut r32 = TriangleRows32::new(
            (ax as i32, ay as i32),
            (bx as i32, by as i32),
            (cx as i32, cy as i32),
            min_y,
            min_x,
            max_x,
        );
        for py in min_y..max_y {
            let row64 = r64.next_row();
            let (first, end) = r32.next_span();
            if row64.x >= row64.end {
                assert!(first >= end, "py={py} expected empty, got {first}..{end}");
            } else {
                assert_eq!(min_x + first, row64.x, "py={py} start mismatch");
                assert_eq!(min_x + end, row64.end, "py={py} end mismatch");
            }
        }
    }
}

#[test]
fn pack_rgba4444_and_packed_rgb565_blend_invariants_hold() {
    // Exhaustive bit-exactness of `0x0861` RGBA4444 -> RGB565 across all 4096 RGB444 triples.
    for rgb in 0u32..4096 {
        let px16 = rgb | 0xf000;
        let expected = pack_rgb565(
            (rgb & 0xf) * 17,
            ((rgb >> 4) & 0xf) * 17,
            ((rgb >> 8) & 0xf) * 17,
        );
        assert_eq!(pack_rgba4444_to_rgb565(px16), expected, "rgb=0x{rgb:03x}");
    }

    // `blend_rgb565_packed` must be exact at endpoints (`a5 == 0` and `a5 == 32`),
    // never overflow between lanes at `0xffff`, and stay within <= 1 RGB565 LSB of
    // 8-bit `blend_rgb565_branchless` across all `a5 in 0..=32`.
    let samples = [0x0000u16, 0xffff, 0xf800, 0x07e0, 0x001f, 0x94b2, 0x6b4d];
    for &dst in &samples {
        for &src in &samples {
            assert_eq!(blend_rgb565_packed(dst, src, 0), dst);
            assert_eq!(blend_rgb565_packed(dst, src, 32), src);
            let sr = (((src >> 11) & 0x1f) as u32 * 255 + 15) / 31;
            let sg = (((src >> 5) & 0x3f) as u32 * 255 + 31) / 63;
            let sb = ((src & 0x1f) as u32 * 255 + 15) / 31;
            for a5 in 1u32..32 {
                let a8 = (a5 * 255 + 16) / 32;
                let got = blend_rgb565_packed(dst, src, a5);
                let exp = blend_rgb565_branchless(dst, sr, sg, sb, a8);
                let dr = ((got >> 11) as i32 - (exp >> 11) as i32).abs();
                let dg = (((got >> 5) & 0x3f) as i32 - ((exp >> 5) & 0x3f) as i32).abs();
                let db = ((got & 0x1f) as i32 - (exp & 0x1f) as i32).abs();
                assert!(
                    dr <= 1 && dg <= 1 && db <= 1,
                    "dst={dst:#06x} src={src:#06x} a5={a5}: got={got:#06x} exp={exp:#06x}"
                );
            }
        }
    }
}

#[test]
fn fixed16_nearest_preserves_samples_across_clip_origins() {
    // At (0, 1) and (1, 0) restarting the UV plane from floats used to change
    // a fixed-point coordinate from 65535 to 65536, selecting the next texel.
    let tex = [0xf800u16, 0x07e0, 0x001f, 0xffff].map(u16::to_le);
    for size in [3, 33, 69] {
        let stride = size + 2;
        let mut whole = vec![0x1234; (stride * stride) as usize];
        let mut tiled = whole.clone();
        let draw = |fb: &mut [u16], x, y, right, bottom| {
            let input = FixedTriInput {
                bounds: super::Clip {
                    x0: 0,
                    y0: 0,
                    x1: size,
                    y1: size,
                },
                x0: 0,
                y0: 0,
                x1: size,
                y1: 0,
                x2: 0,
                y2: size,
                min_x: x,
                min_y: y,
                max_x: right,
                max_y: bottom,
                u: [0.0, 1.0, 0.0],
                v: [0.0, 0.0, 1.0],
                inv_area: 1.0 / (4 * size * size) as f32,
                width: 2,
                height: 2,
                mod_alpha: 255,
            };
            assert!(tex_tri_nearest_565_rgb565_fixed16::<_, false>(
                &mut Rgb565Target { pixels: fb },
                stride,
                &input,
                &tex,
            ));
        };
        draw(&mut whole, 0, 0, size, size);
        for y in (0..size).step_by(3) {
            for x in (0..size).step_by(5) {
                draw(&mut tiled, x, y, (x + 5).min(size), (y + 3).min(size));
            }
        }
        draw(&mut tiled, 1, 0, 2, 1);
        draw(&mut tiled, 0, 1, 1, 2);
        assert_eq!(whole[0], 0xf800);
        assert_eq!(tiled, whole, "triangle size {size}");

        let mut seed = 0xa68c_519fu32;
        let mut next = |limit| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 16) as i32 % limit
        };
        for _ in 0..64 {
            let (x, y) = (next(size), next(size));
            let right = x + 1 + next(size - x);
            let bottom = y + 1 + next(size - y);
            tiled.fill(0x1234);
            draw(&mut tiled, x, y, right, bottom);
            for (i, &actual) in tiled.iter().enumerate() {
                let (px, py) = (i as i32 % stride, i as i32 / stride);
                let inside = (x..right).contains(&px) && (y..bottom).contains(&py);
                assert_eq!(actual, if inside { whole[i] } else { 0x1234 });
            }
        }
    }
}

#[test]
fn fixed16_rgba4444_rgba8888_and_psm5650_match_rgb565_reference() {
    let w = 64i32;
    let h = 64i32;
    // Test both power-of-two (`32x32`, in-bounds leaf loops) and non-power-of-two
    // (`30x26` with out-of-range UVs exercising the clamped fallback loops).
    for (tw, th, uv_max) in [(32u32, 32u32, 0.99f32), (30u32, 26u32, 1.15f32)] {
        let len = (tw * th) as usize;
        let mut tex4444 = vec![0u16; len];
        let mut tex8888 = vec![0u32; len];
        let mut tex5650 = vec![0u16; len];
        for y in 0..th {
            for x in 0..tw {
                let i = (y * tw + x) as usize;
                let a4 = match (x + y) % 5 {
                    0 => 0,
                    1 => 8,
                    _ => 15,
                };
                let r4 = (x >> 1) & 0xf;
                let g4 = (y >> 1) & 0xf;
                let b4 = ((x ^ y) >> 1) & 0xf;
                tex4444[i] = ((r4 | (g4 << 4) | (b4 << 8) | (a4 << 12)) as u16).to_le();
                tex8888[i] =
                    ((r4 * 17) | ((g4 * 17) << 8) | ((b4 * 17) << 16) | ((a4 * 17) << 24)).to_le();
                let rgb565 = pack_rgb565(r4 * 17, g4 * 17, b4 * 17);
                tex5650[i] = bgr565_to_rgb565(rgb565).to_le();
            }
        }
        let (x0, y0, x1, y1, x2, y2) = (4, 6, 58, 12, 22, 56);
        let area = orient(
            2 * x0 as i64,
            2 * y0 as i64,
            2 * x1 as i64,
            2 * y1 as i64,
            2 * x2 as i64,
            2 * y2 as i64,
        );
        let (bx, by, cx, cy, u1, v1, u2, v2) = if area > 0 {
            (x1, y1, x2, y2, uv_max, 0.01f32, 0.25f32, uv_max)
        } else {
            (x2, y2, x1, y1, 0.25f32, uv_max, uv_max, 0.01f32)
        };
        let area = area.abs();
        let inv_area = 1.0f32 / area as f32;

        for mod_alpha in [255u32, 128u32] {
            let mut fb_fix4 = vec![0x1234u16; (w * h) as usize];
            let mut fb_ref4 = fb_fix4.clone();
            let mut fb_fix8 = fb_fix4.clone();
            let mut fb_ref8 = fb_fix4.clone();

            let inp = FixedTriInput {
                bounds: super::Clip { x0: 0, y0: 0, x1: w, y1: h },
                x0,
                y0,
                x1: bx,
                y1: by,
                x2: cx,
                y2: cy,
                min_x: 0,
                max_x: w,
                min_y: 0,
                max_y: h,
                u: [0.01, u1, u2],
                v: [0.01, v1, v2],
                inv_area,
                width: tw,
                height: th,
                mod_alpha,
            };
            assert!(tex_tri_nearest_rgba4444_rgb565_fixed16(
                &mut Rgb565Target {
                    pixels: &mut fb_fix4,
                },
                w,
                &inp,
                &tex4444,
            ));
            assert!(tex_tri_nearest_rgba8888_rgb565_fixed16(
                &mut Rgb565Target {
                    pixels: &mut fb_fix8,
                },
                w,
                &inp,
                &tex8888,
            ));
            let make_tri = || TexTriangle {
                rows: TexTriRows::Rows64(TriangleRows::new(
                    (2 * x0 as i64, 2 * y0 as i64),
                    (2 * bx as i64, 2 * by as i64),
                    (2 * cx as i64, 2 * cy as i64),
                    0,
                    0,
                    w,
                )),
                min_x: 0,
                max_x: w,
                min_y: 0,
                max_y: h,
                u: [0.01, u1, u2],
                v: [0.01, v1, v2],
                inv_area,
                width: tw,
                height: th,
            };
            let post_mod = (mod_alpha < 255).then_some([255, 255, 255, mod_alpha]);
            tex_tri_nearest(
                &mut Rgb565Target {
                    pixels: &mut fb_ref4,
                },
                w,
                make_tri(),
                FetchRgba4444Words(&tex4444),
                post_mod,
            );
            tex_tri_nearest(
                &mut Rgb565Target {
                    pixels: &mut fb_ref8,
                },
                w,
                make_tri(),
                FetchRgba8888Words(&tex8888),
                post_mod,
            );
            let far_diff = |a: &[u16], b: &[u16]| -> usize {
                a.iter()
                    .zip(b)
                    .filter(|(&pa, &pb)| {
                        let dr = ((pa >> 11) as i32 - (pb >> 11) as i32).abs();
                        let dg = (((pa >> 5) & 0x3f) as i32 - ((pb >> 5) & 0x3f) as i32).abs();
                        let db = ((pa & 0x1f) as i32 - (pb & 0x1f) as i32).abs();
                        dr > 1 || dg > 2 || db > 1
                    })
                    .count()
            };
            let diff4 = far_diff(&fb_fix4, &fb_ref4);
            let diff8 = far_diff(&fb_fix8, &fb_ref8);
            assert!(
                diff4 <= 20,
                "tw={tw} mod_alpha={mod_alpha} rgba4444 far_diff={diff4}"
            );
            assert!(
                diff8 <= 20,
                "tw={tw} mod_alpha={mod_alpha} rgba8888 far_diff={diff8}"
            );

            if mod_alpha == 255 {
                let mut fb_fix5 = vec![0x1234u16; (w * h) as usize];
                let mut fb_ref5 = fb_fix5.clone();
                assert!(tex_tri_nearest_psm5650_rgb565_fixed16(
                    &mut Rgb565Target {
                        pixels: &mut fb_fix5,
                    },
                    w,
                    &inp,
                    &tex5650,
                ));
                tex_tri_nearest(
                    &mut Rgb565Target {
                        pixels: &mut fb_ref5,
                    },
                    w,
                    make_tri(),
                    FetchBgr565Words(&tex5650),
                    None,
                );
                let diff5 = far_diff(&fb_fix5, &fb_ref5);
                assert!(diff5 <= 20, "tw={tw} psm5650 far_diff={diff5}");

                let mut fb_fix_rgb565 = vec![0x1234u16; (w * h) as usize];
                let mut fb_ref_rgb565 = fb_fix_rgb565.clone();
                assert!(tex_tri_nearest_565_rgb565_fixed16::<_, false>(
                    &mut Rgb565Target {
                        pixels: &mut fb_fix_rgb565,
                    },
                    w,
                    &inp,
                    &tex5650,
                ));
                tex_tri_nearest(
                    &mut Rgb565Target {
                        pixels: &mut fb_ref_rgb565,
                    },
                    w,
                    make_tri(),
                    FetchRgb565Words(&tex5650),
                    None,
                );
                let diff_rgb565 = far_diff(&fb_fix_rgb565, &fb_ref_rgb565);
                assert!(diff_rgb565 <= 20, "tw={tw} rgb565 far_diff={diff_rgb565}");
            }
        }
    }
}

#[test]
fn single_pass_rgb565_tex_tri_matches_across_strip_and_micro_strip_surfaces() {
    use crate::{render_scaled_rgb565, render_surface, RasterRenderer};
    use pocket_drivers::{
        DrawList, FontView, FrameInput, PixelFormat, Rect, RenderResources, Renderer, Surface,
        Target, TexView,
    };
    use pocket_spec::{draw_op, tex_format};

    struct MeshFixture {
        tex4444: Vec<u8>,
        tex8888: Vec<u8>,
        tex5650: Vec<u8>,
    }
    impl RenderResources for MeshFixture {
        fn viewport(&self) -> (f32, f32) {
            (96.0, 96.0)
        }
        fn raster_revision(&self) -> u64 {
            1
        }
        fn texture(&self, handle: i32) -> Option<TexView<'_>> {
            let (pixels, format) = match handle {
                0 => (&self.tex4444, tex_format::ABGR4444),
                1 => (&self.tex8888, tex_format::RGBA8),
                2 => (&self.tex5650, tex_format::BGR565),
                _ => return None,
            };
            Some(TexView {
                pixels,
                w: 32,
                h: 32,
                format,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }

    let mut tex4444 = Vec::with_capacity(32 * 32 * 2);
    let mut tex8888 = Vec::with_capacity(32 * 32 * 4);
    let mut tex5650 = Vec::with_capacity(32 * 32 * 2);
    for i in 0..(32 * 32u32) {
        let x = i & 31;
        let y = i >> 5;
        let a4 = match (x + y * 3) % 4 {
            0 => 0,
            1 => 9,
            _ => 15,
        };
        let px4 = ((x & 0xf) | ((y & 0xf) << 4) | (((x ^ y) & 0xf) << 8) | (a4 << 12)) as u16;
        tex4444.extend_from_slice(&px4.to_le_bytes());
        tex8888.extend_from_slice(&[
            ((x & 0xf) * 17) as u8,
            ((y & 0xf) * 17) as u8,
            (((x ^ y) & 0xf) * 17) as u8,
            (a4 * 17) as u8,
        ]);
        let px5 = ((x & 0x1f) | ((y & 0x3f) << 5) | (((x ^ y) & 0x1f) << 11)) as u16;
        tex5650.extend_from_slice(&px5.to_le_bytes());
    }
    let fixture = MeshFixture {
        tex4444,
        tex8888,
        tex5650,
    };

    let xy = |x: i32, y: i32| (x as i16 as u16 as u32) | ((y as i16 as u16 as u32) << 16);
    let mut words = Vec::new();
    for (handle, modulate, ox, oy) in [
        (0u32, 0xffff_ffffu32, 4, 4),
        (0, 0x90ff_ffff, 18, 20),
        (1, 0xffff_ffff, 12, 10),
        (1, 0xb0ff_ffff, 26, 28),
        (2, 0xffff_ffff, 8, 30),
    ] {
        words.extend([
            draw_op::TEX_TRI,
            handle,
            xy(ox, oy),
            0.05f32.to_bits(),
            0.05f32.to_bits(),
            xy(ox + 62, oy + 9),
            0.95f32.to_bits(),
            0.15f32.to_bits(),
            xy(ox + 17, oy + 58),
            0.20f32.to_bits(),
            0.95f32.to_bits(),
            modulate,
        ]);
    }

    let mut full_u16 = vec![0u16; 96 * 96];
    render_scaled_rgb565(&fixture, &words, &mut full_u16, 1);
    let expected: Vec<u8> = full_u16.iter().flat_map(|p| p.to_le_bytes()).collect();

    // Whole-row `OffsetTarget<Rgb565Target>` 16-row strip rendering.
    let mut strip_out = Vec::with_capacity(96 * 96 * 2);
    for y in (0..96u32).step_by(16) {
        let mut buf = [0u8; 96 * 16 * 2];
        let mut surface =
            Surface::new(&mut buf, Rect::new(0, y, 96, 16), 96 * 2, PixelFormat::Rgb565).unwrap();
        render_surface(&fixture, &words, &mut surface, 1).unwrap();
        strip_out.extend_from_slice(&buf);
    }
    assert_eq!(strip_out, expected);

    // 4-row micro-strip `Surface` rendering reusing `RasterRenderer`'s cached `SceneIndex`.
    let mut renderer = RasterRenderer::new(1).unwrap();
    let mut list = DrawList::new();
    list.words = words.clone();
    let mut micro_buf = [0u8; 96 * 4 * 2];
    let mut micro_out = Vec::with_capacity(96 * 96 * 2);
    for y in (0..96u32).step_by(4) {
        let surface =
            Surface::new(&mut micro_buf, Rect::new(0, y, 96, 4), 96 * 2, PixelFormat::Rgb565)
                .unwrap();
        let mut input = FrameInput::new(&list, &fixture, &[], Target::CpuVisible(surface));
        renderer.render(&mut input).unwrap();
        micro_out.extend_from_slice(&micro_buf);
    }
    assert_eq!(micro_out, expected);

    // Sub-row `SurfaceTarget` (`rgb565_rect_ptr` with non-zero `region.x0` and padded stride).
    let mut tiled = vec![0u8; 96 * 96 * 2];
    for ty in (0..96u32).step_by(32) {
        for tx in (0..96u32).step_by(32) {
            let padded_stride = 36 * 2;
            let mut tile = vec![0u8; padded_stride * 32];
            let mut surface = Surface::new(
                &mut tile,
                Rect::new(tx, ty, 32, 32),
                padded_stride,
                PixelFormat::Rgb565,
            )
            .unwrap();
            render_surface(&fixture, &words, &mut surface, 1).unwrap();
            for row in 0..32usize {
                let dst0 = ((ty as usize + row) * 96 + tx as usize) * 2;
                let src0 = row * padded_stride;
                tiled[dst0..dst0 + 64].copy_from_slice(&tile[src0..src0 + 64]);
            }
        }
    }
    assert_eq!(tiled, expected);
}

#[test]
fn swar_rgba4444_rgb565_span_kernels_match_scalar_oracle() {
    use crate::{
        blend_rgb565_packed, pack_rgba4444_to_rgb565, pack_two_rgba4444_to_rgb565_swar,
        raster_span_rgba4444_rgb565_inbounds, raster_span_rgba4444_rgb565_row_inbounds, SpanStep16,
    };

    for px0 in (0..=0xffffu32).step_by(17) {
        let e0 = pack_rgba4444_to_rgb565(px0) as u32;
        for px1 in (0..=0xffffu32).step_by(29) {
            let e1 = pack_rgba4444_to_rgb565(px1) as u32;
            assert_eq!(
                pack_two_rgba4444_to_rgb565_swar(px0 | (px1 << 16)),
                e0 | (e1 << 16)
            );
        }
    }

    let mut tex = [0u16; 32 * 32];
    for (i, slot) in tex.iter_mut().enumerate() {
        let a4 = match (i * 7 + 3) % 5 {
            0 | 1 => 0u32,
            2 | 3 => 15,
            _ => ((i % 14) + 1) as u32,
        };
        let rgb = ((i as u32).wrapping_mul(0x9e37)) & 0x0fff;
        *slot = ((a4 << 12) | rgb) as u16;
    }

    let scalar_span =
        |dst: &mut [u16], mut u_fp: i32, mut v_fp: i32, du_fp: i32, dv_fp: i32| {
            for out in dst.iter_mut() {
                let tx = (u_fp as u32) >> 16;
                let ty = (v_fp as u32) >> 16;
                u_fp = u_fp.wrapping_add(du_fp);
                v_fp = v_fp.wrapping_add(dv_fp);
                let px16 = tex[((ty << 5) | tx) as usize] as u32;
                if px16 >= 0xf000 {
                    *out = pack_rgba4444_to_rgb565(px16);
                } else if px16 >= 0x1000 {
                    let a4 = px16 >> 12;
                    let a5 = (a4 << 1) + (a4 >> 2);
                    *out = blend_rgb565_packed(*out, pack_rgba4444_to_rgb565(px16), a5);
                }
            }
        };

    #[repr(align(4))]
    struct Aligned([u16; 40]);

    for align_off in [0usize, 1usize] {
        for len in 0..=33usize {
            let u0 = 2 << 16;
            let v0 = (5 << 16) + 0x1200;
            let du = 0x0b400;
            let dv_tilted = 0x05800;

            let init = Aligned(core::array::from_fn(|i| {
                (i as u16).wrapping_mul(0x3579).wrapping_add(0x1248)
            }));

            // 1. Constant-ty 1D row kernel (`dv == 0`).
            let mut exp_row = init.0;
            let mut act_row = Aligned(init.0);
            scalar_span(&mut exp_row[align_off..align_off + len], u0, v0, du, 0);
            unsafe {
                raster_span_rgba4444_rgb565_row_inbounds(
                    act_row.0.as_mut_ptr().add(align_off),
                    len,
                    tex.as_ptr().add(((v0 as u32 >> 16) << 5) as usize),
                    u0,
                    du,
                );
            }
            assert_eq!(act_row.0, exp_row, "row align={align_off} len={len}");

            // 2. General 2D tilted kernel.
            let mut exp_2d = init.0;
            let mut act_2d = Aligned(init.0);
            scalar_span(
                &mut exp_2d[align_off..align_off + len],
                u0,
                v0,
                du,
                dv_tilted,
            );
            let step = SpanStep16 {
                tex: tex.as_ptr(),
                du_fp: du,
                dv_fp: dv_tilted,
                w_shift: 5,
            };
            unsafe {
                raster_span_rgba4444_rgb565_inbounds(
                    act_2d.0.as_mut_ptr().add(align_off),
                    len,
                    &step,
                    u0,
                    v0,
                );
            }
            assert_eq!(act_2d.0, exp_2d, "2d align={align_off} len={len}");
        }
    }
}

#[test]
fn span_blenders_match_per_pixel_reference_and_skip_transparent_pixels() {
    use super::{
        blend_coverage_rgb565_native, blend_coverage_rgb565_words, blend_coverage_rgba_span,
        blend_rgb565_pixel, blend_rgb565_span_native, blend_rgb565_span_words_le,
        blend_rgba_pixel, blend_rgba_span_colors, channels, div255,
    };

    let coverages: [u8; 41] = core::array::from_fn(|i| match i % 7 {
        0..=3 => 0,
        4 => 255,
        5 => 1,
        _ => (i as u8).wrapping_mul(37),
    });
    let colors: [u32; 41] = core::array::from_fn(|i| {
        let a = match i % 5 {
            0 | 1 => 0u32,
            2 => 255,
            _ => ((i * 29) & 0xff) as u32,
        };
        let rgb = ((i as u32).wrapping_mul(0x0045_6789)) & 0x00ff_ffff;
        rgb | (a << 24)
    });

    for a in [255u32, 180, 1] {
        let init16: [u16; 41] = core::array::from_fn(|i| (i as u16).wrapping_mul(0x3759) ^ 0xa55a);
        let mut ref_nat = init16;
        for (px, &cov) in ref_nat.iter_mut().zip(&coverages) {
            if cov != 0 {
                let eff_a = if a >= 255 { cov as u32 } else { div255(a * cov as u32) };
                blend_rgb565_pixel(px, 220, 140, 60, eff_a);
            }
        }
        let mut act_nat = init16;
        blend_coverage_rgb565_native(&mut act_nat, &coverages, 220, 140, 60, a);
        assert_eq!(act_nat, ref_nat);

        let mut act_le = init16.map(u16::to_le);
        blend_coverage_rgb565_words(&mut act_le, &coverages, 220, 140, 60, a);
        assert_eq!(act_le, ref_nat.map(u16::to_le));

        // Ensure 4-byte aligned buffer for the u32 word path in blend_coverage_rgba_span.
        #[repr(align(4))]
        struct AlignedBytes([u8; 41 * 4]);
        let init32: [u32; 41] =
            core::array::from_fn(|i| (i as u32).wrapping_mul(0x1357_9bdf) ^ 0x8024_68ac);
        let mut act_rgba = AlignedBytes([0u8; 41 * 4]);
        for (chunk, &w) in act_rgba.0.chunks_exact_mut(4).zip(&init32) {
            chunk.copy_from_slice(&w.to_ne_bytes());
        }
        let mut ref_rgba = act_rgba.0;
        for (px, &cov) in ref_rgba.as_chunks_mut::<4>().0.iter_mut().zip(&coverages) {
            if cov != 0 {
                let eff_a = if a >= 255 { cov as u32 } else { div255(a * cov as u32) };
                blend_rgba_pixel::<false>(px, 220, 140, 60, eff_a);
            }
        }
        blend_coverage_rgba_span::<false>(&mut act_rgba.0, &coverages, 220, 140, 60, a);
        assert_eq!(act_rgba.0, ref_rgba);
    }

    let init16: [u16; 41] = core::array::from_fn(|i| (i as u16).wrapping_mul(0x5913) ^ 0x5aa5);
    let mut ref_span = init16;
    for (px, &c) in ref_span.iter_mut().zip(&colors) {
        let (r, g, b, a) = channels(c);
        blend_rgb565_pixel(px, r, g, b, a);
    }
    let mut act_span = init16;
    blend_rgb565_span_native(&mut act_span, &colors);
    assert_eq!(act_span, ref_span);

    let mut act_span_le = init16.map(u16::to_le);
    blend_rgb565_span_words_le(&mut act_span_le, &colors);
    assert_eq!(act_span_le, ref_span.map(u16::to_le));

    #[repr(align(4))]
    struct AlignedColorBytes([u8; 41 * 4]);
    let init32: [u32; 41] =
        core::array::from_fn(|i| (i as u32).wrapping_mul(0x2468_ace1) ^ 0x4011_2233);
    let mut act_colors = AlignedColorBytes([0u8; 41 * 4]);
    for (chunk, &w) in act_colors.0.chunks_exact_mut(4).zip(&init32) {
        chunk.copy_from_slice(&w.to_ne_bytes());
    }
    let mut ref_colors = act_colors.0;
    for (px, &c) in ref_colors.as_chunks_mut::<4>().0.iter_mut().zip(&colors) {
        let (r, g, b, a) = channels(c);
        blend_rgba_pixel::<true>(px, r, g, b, a);
    }
    blend_rgba_span_colors::<true>(&mut act_colors.0, &colors);
    assert_eq!(act_colors.0, ref_colors);
}
