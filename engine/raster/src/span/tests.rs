//! Exercise the same draw calls against the per-pixel oracle in portable and SIMD builds.

extern crate std;

use crate::{reference, Clip, RenderResources, RenderTarget, RgbaTarget, TexView};
use pocket_spec::{draw_op, tex_format};
use std::{vec, vec::Vec};

const WIDTHS: &[usize] = &[
    0, 1, 2, 3, 4, 7, 8, 9, 12, 15, 16, 17, 23, 24, 25, 31, 32, 33, 48, 63, 64, 65, 128, 256,
];

// Opposite channel extremes expose carries between adjacent 16-bit lanes.
// A non-opaque destination catches stores for transparent source pixels.
fn check_span_blends<const ARGB: bool>() {
    for a in 0..=255u32 {
        let colors: [u32; 65] = core::array::from_fn(|i| {
            let rgb = [0x00ff0000, 0x000000ff, 0x00ff00ff, 0x0000ff00][i % 4];
            rgb | (a << 24)
        });
        for len in [1, 7, 15, 16, 17, 23, 64, 65] {
            let mut actual: [u8; 65 * 4] = core::array::from_fn(|i| {
                [
                    0, 128, 255, 37, 255, 127, 0, 91, 255, 0, 255, 3, 0, 255, 0, 5,
                ][i % 16]
            });
            let mut expected = actual;
            RgbaTarget::<ARGB> { bytes: &mut actual }.blend_span(0, &colors[..len]);
            reference::RgbaTarget::<ARGB> {
                bytes: &mut expected,
            }
            .blend_span(0, &colors[..len]);
            assert_eq!(actual, expected, "ARGB={ARGB}, alpha={a}, len={len}");
        }
    }
}

#[test]
fn spans_keep_channels_independent_at_every_alpha() {
    check_span_blends::<false>();
    check_span_blends::<true>();
}

fn check_blends<const ARGB: bool>() {
    // Non-opaque destination alpha exposes accidental stores to transparent
    // lanes. Include all-zero, opaque and mixed blocks in the same row.
    let alphas = [0u8, 1, 127, 128, 254, 255];
    let colors: Vec<u32> = (0..256u32)
        .map(|i| {
            let a = match i / 8 % 5 {
                0 => 0,
                1 => 255,
                2 => alphas[i as usize % alphas.len()],
                3 => {
                    if i % 8 == 7 {
                        128
                    } else {
                        0
                    }
                }
                _ => {
                    if i % 2 == 0 {
                        255
                    } else {
                        0
                    }
                }
            };
            u32::from_le_bytes([i as u8, 37, !i as u8, a])
        })
        .collect();
    for &len in WIDTHS {
        for offset in 0..16 {
            let mut actual: Vec<_> = (0..len * 4 + 40).map(|i| (i * 37 + 13) as u8).collect();
            let mut expected = actual.clone();
            for a in alphas {
                RgbaTarget::<ARGB> {
                    bytes: &mut actual[offset..],
                }
                .blend_fill(1, len, 239, 17, 61, a.into());
                reference::RgbaTarget::<ARGB> {
                    bytes: &mut expected[offset..],
                }
                .blend_fill(1, len, 239, 17, 61, a.into());
                assert_eq!(
                    actual, expected,
                    "fill ARGB={ARGB} {offset}+{len}, alpha={a}"
                );
            }
            // Restore non-opaque alpha, including in the all-transparent block.
            for (i, byte) in actual.iter_mut().enumerate() {
                *byte = (i * 43 + 11) as u8;
            }
            expected.copy_from_slice(&actual);
            RgbaTarget::<ARGB> {
                bytes: &mut actual[offset..],
            }
            .blend_span(1, &colors[..len]);
            reference::RgbaTarget::<ARGB> {
                bytes: &mut expected[offset..],
            }
            .blend_span(1, &colors[..len]);
            assert_eq!(actual, expected, "blend ARGB={ARGB} {offset}+{len}");
        }
    }
}

#[test]
fn unaligned_blends_match_reference_including_guards() {
    check_blends::<false>();
    check_blends::<true>();
}

fn check_texture<const ARGB: bool>(source: &[u32], tint: Option<[u32; 4]>) {
    let mut actual: Vec<_> = (0..source.len() * 4 + 15)
        .map(|i| (i * 37 + 5) as u8)
        .collect();
    let mut expected = actual.clone();
    let mut colors = source.to_vec();
    let mut target = RgbaTarget::<ARGB> {
        bytes: &mut actual[1..],
    };
    if let Some(factors) = tint {
        crate::modulate_span(&mut colors, factors);
    }
    target.blend_span(1, &colors);
    let mut oracle = reference::RgbaTarget::<ARGB> {
        bytes: &mut expected[1..],
    };
    let factors = tint.unwrap_or([255; 4]);
    for (i, &src) in source.iter().enumerate() {
        let [r, g, b, a] =
            core::array::from_fn(|j| (u32::from(src.to_le_bytes()[j]) * factors[j] + 127) / 255);
        oracle.blend(i + 1, r, g, b, a);
    }
    assert_eq!(
        actual, expected,
        "ARGB={ARGB} tint={tint:?} src={source:x?}"
    );
}

#[test]
fn binary_masks_and_single_active_lanes_match_reference() {
    for mask in 0..=255u32 {
        for alpha in [255, 129] {
            let colors: [u32; 16] = core::array::from_fn(|i| {
                let a = if mask & (1 << (i % 8)) != 0 { alpha } else { 0 };
                (a << 24) | (i as u32 * 0x0f0307)
            });
            for tint in [None, Some([213, 61, 128, 255]), Some([255, 255, 255, 127])] {
                check_texture::<false>(&colors, tint);
                check_texture::<true>(&colors, tint);
            }
        }
    }
}

#[test]
fn transparent_prefix_ends_at_the_first_visible_pixel() {
    let mut colors = [0x00cc_7733; 67];
    for i in 0..colors.len() {
        colors[i] |= 0x8100_0000;
        check_texture::<true>(&colors, None);
        check_texture::<false>(&colors, None);
        colors[i] &= 0xffffff;
    }
}

#[test]
fn opaque_runs_stop_at_mixed_blocks_without_swapping_channels_twice() {
    let mut colors: [u32; 65] = core::array::from_fn(|i| 0xff10_2040 + i as u32);
    for i in 8..64 {
        for a in [0, 1, 128, 254] {
            colors[i] = (colors[i] & 0xffffff) | (a << 24);
            check_texture::<false>(&colors, None);
            check_texture::<true>(&colors, None);
        }
        colors[i] |= 0xff00_0000;
    }
}

#[test]
fn modulation_rounds_before_blending_including_tails() {
    let colors: [u32; 256] = core::array::from_fn(|i| {
        let x = i as u8;
        u32::from_le_bytes([x, !x, x.rotate_left(3), x])
    });
    for a in 0..=255 {
        check_texture::<false>(&colors, Some([a, 255 - a, a ^ 0x55, a]));
        check_texture::<true>(&colors, Some([255, 255, 255, a]));
    }
    for &len in WIDTHS {
        for a in [0, 1, 127, 128, 254, 255] {
            for tint in [[255, 255, 255, a], [213, 61, 128, a]] {
                check_texture::<false>(&colors[..len], Some(tint));
                check_texture::<true>(&colors[..len], Some(tint));
            }
        }
    }
}

struct Image<'a> {
    pixels: &'a [u8],
    linear: bool,
}

impl RenderResources for Image<'_> {
    fn viewport(&self) -> (f32, f32) {
        (128.0, 3.0)
    }
    fn raster_revision(&self) -> u64 {
        0
    }
    fn font_atlas(&self, _: u8) -> Option<pocket_drivers::FontView<'_>> {
        None
    }
    fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        let indexed = handle == 1;
        Some(TexView {
            pixels: if indexed {
                &self.pixels[..128 * 3]
            } else {
                self.pixels
            },
            w: 128,
            h: 3,
            format: if indexed {
                tex_format::INDEXED8
            } else {
                tex_format::RGBA8
            },
            palette: indexed.then_some(&self.pixels[..1024]),
            linear: self.linear,
        })
    }
}

#[repr(C, align(4))]
struct TextureBytes([u8; 128 * 3 * 4 + 1]);

fn texture_bytes() -> TextureBytes {
    TextureBytes(core::array::from_fn(|i| (i * 53 + i / 4) as u8))
}

fn check_clipped_spans(image: &Image<'_>) {
    for (u0, u1) in [
        (0.0f32, 1.0f32),
        (1.0, 0.0),
        (0.0, 0.5),
        (-0.125, 0.875),
        (0.0, 1.25),
    ] {
        for len in [15, 16, 17, 23, 31, 63, 64, 65, 81, 127] {
            let clip = Clip {
                x0: 1,
                y0: 0,
                x1: 1 + len,
                y1: 3,
            };
            for tint in [
                u32::MAX,
                0xff842105,
                0x80ffffff,
                0x7f842105,
                0x01842105,
                0x00842105,
            ] {
                let words = [
                    draw_op::TEX_QUAD,
                    0,
                    0,
                    128 | (3 << 16),
                    u0.to_bits(),
                    1f32.to_bits(),
                    u1.to_bits(),
                    0,
                    tint,
                ];
                let mut actual = [0x39; 128 * 3 * 4];
                let mut expected = actual;
                crate::render_scaled_clipped(
                    image,
                    &words,
                    &mut RgbaTarget::<true> { bytes: &mut actual },
                    128,
                    1,
                    clip,
                );
                reference::render_scaled_clipped(
                    image,
                    &words,
                    &mut reference::RgbaTarget::<true> {
                        bytes: &mut expected,
                    },
                    128,
                    1,
                    clip,
                );
                assert_eq!(actual, expected, "u={u0}..{u1} len={len} tint={tint:x}");
            }
        }
    }
}

#[test]
fn rgba8_clipped_spans_match_per_pixel_sampling() {
    let data = texture_bytes();
    for linear in [false, true] {
        for offset in [0, 1] {
            check_clipped_spans(&Image {
                pixels: &data.0[offset..offset + 128 * 3 * 4],
                linear,
            });
        }
    }
}

#[test]
fn texture_rows_preserve_strip_origins_and_padding() {
    use pocket_drivers::{PixelFormat, Rect, Surface};

    let data = texture_bytes();
    for linear in [false, true] {
        let image = Image {
            pixels: &data.0[1..],
            linear,
        };
        for (handle, u1, v1, tint) in [
            (0, 1.0f32, 1.0f32, u32::MAX),
            (0, 1.0, 0.5, u32::MAX),
            (0, 1.0, 1.5, u32::MAX),
            (0, 0.75, 1.0, u32::MAX),
            (0, 1.0, 1.0, 0x80ff_ffff),
            (0, 1.0, 0.5, 0x7f84_2105),
            (0, 1.0, 1.5, 0x7f84_2105),
            (1, 1.0, 1.0, 0x7f84_2105),
        ] {
            let words = [
                draw_op::TEX_QUAD,
                handle,
                0,
                128 | (3 << 16),
                0,
                0,
                u1.to_bits(),
                v1.to_bits(),
                tint,
            ];
            let mut expected = [[0, 0, 0, 255]; 128 * 3];
            reference::render_scaled_clipped(
                &image,
                &words,
                &mut reference::RgbaTarget::<false> {
                    bytes: expected.as_flattened_mut(),
                },
                128,
                1,
                Clip {
                    x0: 0,
                    y0: 0,
                    x1: 128,
                    y1: 3,
                },
            );
            // The last row ends at the last pixel, without trailing padding.
            for (x, width, pad) in [(0usize, 128usize, 0usize), (3, 119, 5)] {
                let stride = width * 4 + pad;
                let mut actual = vec![0xa5; 1 + stride + width * 4];
                let mut surface = Surface::new(
                    &mut actual[1..],
                    Rect::new(x as u32, 1, width as u32, 2),
                    stride,
                    PixelFormat::Rgba8888,
                )
                .unwrap();
                crate::render_surface(&image, &words, &mut surface, 1).unwrap();
                assert_eq!(actual[0], 0xa5);
                assert!(actual[1 + width * 4..1 + stride].iter().all(|&b| b == 0xa5));
                for y in 0..2 {
                    let dst = 1 + y * stride;
                    let src = (y + 1) * 128 + x;
                    assert_eq!(
                        &actual[dst..dst + width * 4],
                        expected[src..src + width].as_flattened(),
                        "linear={linear} handle={handle} uv={u1},{v1} width={width} y={y} tint={tint:x}"
                    );
                }
            }
        }
    }
}

#[test]
fn all_channel_products_and_modulation_tails() {
    // Each channel traverses 0..=255, in a different order. Check all 256
    // multipliers for both the general and alpha-only kernels.
    let input: Vec<u32> = (0..=255u8)
        .map(|x| u32::from_le_bytes([x, !x, x.wrapping_mul(31), x.rotate_left(3)]))
        .collect();
    let mut output = vec![0xdeadbeef; 258];
    for m in 0..=255u32 {
        for tint in [[m, 255 - m, m ^ 0x55, m], [255, 255, 255, m]] {
            for len in [256, WIDTHS[m as usize % WIDTHS.len()]] {
                output[1..=len].copy_from_slice(&input[..len]);
                output[len + 1] = 0xdeadbeef;
                crate::modulate_span(&mut output[1..=len], tint);
                assert_eq!(output[0], 0xdeadbeef);
                assert_eq!(output[len + 1], 0xdeadbeef);
                for (&src, &out) in input.iter().zip(&output[1..=len]) {
                    for ((s, factor), d) in src
                        .to_le_bytes()
                        .into_iter()
                        .zip(tint)
                        .zip(out.to_le_bytes())
                    {
                        assert_eq!(u32::from(d), (u32::from(s) * factor + 127) / 255);
                    }
                }
            }
        }
    }
}

#[test]
fn coverage_spans_match_reference() {
    let patterns: [&[u8]; 4] = [
        &[0; 33],
        &[255; 33],
        &[
            0, 1, 127, 128, 254, 255, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0,
            0, 0, 0, 1, 2, 127, 128, 200, 254, 255, 3, 17,
        ],
        &[1; 33],
    ];
    for a in [0u32, 1, 127, 254, 255] {
        for cov in patterns {
            for &len in &[0usize, 1, 7, 8, 9, 15, 16, 24, 33] {
                for offset in [0usize, 1, 3] {
                    let mut actual: Vec<u8> =
                        (0..len * 4 + 20).map(|i| (i * 29 + 7) as u8).collect();
                    let mut expected = actual.clone();
                    let src = &cov[..len];
                    crate::blend_coverage_rgba_span::<false>(
                        &mut actual[offset..offset + len * 4],
                        src,
                        239,
                        17,
                        61,
                        a,
                    );
                    let mut oracle = reference::RgbaTarget::<false> {
                        bytes: &mut expected[offset..],
                    };
                    for (i, &c) in src.iter().enumerate() {
                        oracle.blend(i, 239, 17, 61, (u32::from(c) * a + 127) / 255);
                    }
                    assert_eq!(actual, expected, "RGBA a={a} len={len} offset={offset}");

                    let mut actual_argb: Vec<u8> =
                        (0..len * 4 + 20).map(|i| (i * 29 + 7) as u8).collect();
                    let mut expected_argb = actual_argb.clone();
                    crate::blend_coverage_rgba_span::<true>(
                        &mut actual_argb[offset..offset + len * 4],
                        src,
                        239,
                        17,
                        61,
                        a,
                    );
                    let mut oracle_argb = reference::RgbaTarget::<true> {
                        bytes: &mut expected_argb[offset..],
                    };
                    for (i, &c) in src.iter().enumerate() {
                        oracle_argb.blend(i, 239, 17, 61, (u32::from(c) * a + 127) / 255);
                    }
                    assert_eq!(
                        actual_argb, expected_argb,
                        "ARGB a={a} len={len} offset={offset}"
                    );
                }
            }
        }
    }
}

#[test]
fn expand_565_matches_scalar_for_all_values() {
    let mut all_src = [0u8; 65536 * 2];
    for v in 0..=u16::MAX {
        all_src[v as usize * 2..v as usize * 2 + 2].copy_from_slice(&v.to_le_bytes());
    }
    let mut dst_psm = [0xa5u8; 65536 * 4];
    let mut dst_rgb = [0xa5u8; 65536 * 4];
    for argb in [false, true] {
        if argb {
            crate::blit_psm5650_to_rgba_span::<true>(&mut dst_psm, &all_src);
            crate::blit_rgb565_to_rgba_span::<true>(&mut dst_rgb, &all_src);
        } else {
            crate::blit_psm5650_to_rgba_span::<false>(&mut dst_psm, &all_src);
            crate::blit_rgb565_to_rgba_span::<false>(&mut dst_rgb, &all_src);
        }
        for v in 0..=u16::MAX {
            let p = v as u32;
            let lo5 = p & 0x1f;
            let g6 = (p >> 5) & 0x3f;
            let hi5 = (p >> 11) & 0x1f;
            let lo = ((lo5 << 3) | (lo5 >> 2)) as u8;
            let g = ((g6 << 2) | (g6 >> 4)) as u8;
            let hi = ((hi5 << 3) | (hi5 >> 2)) as u8;
            let i = v as usize * 4;
            let exp_psm = if argb {
                [hi, g, lo, 255]
            } else {
                [lo, g, hi, 255]
            };
            let exp_rgb = if argb {
                [lo, g, hi, 255]
            } else {
                [hi, g, lo, 255]
            };
            assert_eq!(&dst_psm[i..i + 4], &exp_psm, "psm argb={argb} v={v:#06x}");
            assert_eq!(&dst_rgb[i..i + 4], &exp_rgb, "rgb argb={argb} v={v:#06x}");
        }
    }
    // Check unaligned offsets and partial tails.
    for len in [0usize, 1, 7, 8, 9, 15, 16, 17] {
        for off in [0usize, 1, 3] {
            let mut out = vec![0x5au8; off + len * 4 + 4];
            let mut expected = out.clone();
            let src = &all_src[1..1 + len * 2];
            crate::blit_rgb565_to_rgba_span::<false>(&mut out[off..off + len * 4], src);
            for (d, s) in expected[off..off + len * 4]
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(src.as_chunks::<2>().0)
            {
                let p = u16::from_le_bytes(*s) as u32;
                let r5 = (p >> 11) & 0x1f;
                let g6 = (p >> 5) & 0x3f;
                let b5 = p & 0x1f;
                *d = [
                    ((r5 << 3) | (r5 >> 2)) as u8,
                    ((g6 << 2) | (g6 >> 4)) as u8,
                    ((b5 << 3) | (b5 >> 2)) as u8,
                    255,
                ];
            }
            assert_eq!(out, expected, "unaligned tail len={len} off={off}");
        }
    }
}

#[test]
fn constant_rgb565_fills_match_scalar_at_every_alpha() {
    let base: [u16; 202] = core::array::from_fn(|i| (i as u16).wrapping_mul(0x1f3d) ^ 0x5aa5);
    for a in 0..=255 {
        let (r, g, b) = (255 - a, (a * 73) & 255, a);
        for len in (0..=17).chain([31, 32, 33, 63, 64, 65, 191, 192, 193]) {
            let start = 1 + a as usize % 8;
            let range = start..start + len;
            let mut expected = base;
            for px in &mut expected[range.clone()] {
                crate::blend_rgb565_pixel(px, r, g, b, a);
            }
            let mut native = base;
            crate::blend_rgb565_fill_native(&mut native[range.clone()], r, g, b, a);
            assert_eq!(native, expected, "native a={a} len={len}");
            let mut words = base.map(u16::to_le);
            crate::blend_rgb565_fill_words_le(&mut words[range.clone()], r, g, b, a);
            assert_eq!(words, expected.map(u16::to_le), "LE a={a} len={len}");

            let coverage = &[255; 193][..len];
            native = base;
            crate::Rgb565Target {
                pixels: &mut native,
            }
            .blend_fill(start, len, r, g, b, a);
            assert_eq!(native, expected, "fill a={a} len={len}");
            native = base;
            crate::blend_coverage_rgb565_native(&mut native[range.clone()], coverage, r, g, b, a);
            assert_eq!(native, expected, "coverage a={a} len={len}");
            words = base.map(u16::to_le);
            crate::blend_coverage_rgb565_words(&mut words[range], coverage, r, g, b, a);
            assert_eq!(
                words,
                expected.map(u16::to_le),
                "LE coverage a={a} len={len}"
            );
        }
    }
}

#[test]
fn clipped_rgb565_rectangles_match_pixel_blending() {
    // Equal areas can have very different numbers of complete blocks per row.
    for (width, height) in [
        (1, 191),
        (1, 192),
        (1, 193),
        (2, 95),
        (3, 63),
        (4, 47),
        (5, 38),
        (6, 31),
        (7, 27),
        (7, 28),
        (8, 24),
        (9, 22),
        (15, 13),
        (16, 12),
        (17, 12),
        (23, 9),
        (191, 1),
        (192, 1),
        (193, 1),
    ] {
        let stride = width + 5;
        let clip = Clip {
            x0: 2,
            y0: 1,
            x1: (width + 2) as i32,
            y1: (height + 1) as i32,
        };
        let base: Vec<u16> = (0..stride * (height + 2))
            .map(|i| (i as u16).wrapping_mul(0x1f3d))
            .collect();
        for a in [0, 1, 127, 254, 255] {
            let mut expected = base.clone();
            for row in expected.chunks_exact_mut(stride).skip(1).take(height) {
                for px in &mut row[2..2 + width] {
                    crate::blend_rgb565_pixel(px, 239, 17, 61, a);
                }
            }
            let color = 0x003d11ef | (a << 24);
            let mut actual = base.clone();
            crate::fill_rect(
                &mut crate::Rgb565Target {
                    pixels: &mut actual,
                },
                stride as i32,
                clip,
                color,
            );
            assert_eq!(actual, expected, "native {width}x{height} a={a}");

            let mut compact = base.clone();
            let mut window = crate::Rgb565WindowTarget {
                pixels: &mut compact,
                full_stride: stride + 7,
                full_pixel_len: (stride + 7) * (height + 5),
                origin_x: 3,
                origin_y: 2,
                width: stride,
                height: height + 2,
            };
            let shifted = Clip {
                x0: clip.x0 + 3,
                y0: clip.y0 + 2,
                x1: clip.x1 + 3,
                y1: clip.y1 + 2,
            };
            crate::fill_rect(&mut window, (stride + 7) as i32, shifted, color);
            assert_eq!(compact, expected, "window {width}x{height} a={a}");
        }
    }
}

#[test]
fn constant_rgb565_fills_preserve_unaligned_row_padding() {
    use pocket_drivers::{PixelFormat, Rect, Surface};

    let image = SizedImage {
        pixels: &[],
        w: 96,
        h: 96,
        linear: false,
    };
    // Clip the same full-screen fills to narrow and wide, odd-stride surfaces.
    let words = [
        draw_op::RECT,
        0,
        96 | (96 << 16),
        0xff27_91c3,
        draw_op::RECT,
        0,
        96 | (96 << 16),
        0x7fee_4011,
    ];
    for (width, height) in [7usize, 8, 9, 15, 16, 17, 63, 64, 65, 95, 96, 97]
        .map(|width| (width, 2))
        .into_iter()
        .chain([
            (1, 191),
            (1, 192),
            (1, 193),
            (2, 95),
            (3, 63),
            (4, 47),
            (5, 38),
            (6, 31),
            (7, 27),
            (7, 28),
            (8, 24),
            (15, 13),
            (16, 12),
            (17, 12),
            (191, 1),
            (192, 1),
            (193, 1),
        ])
    {
        let stride = width * 2 + 3;
        let mut actual = vec![0xa5; 1 + height * stride];
        let mut expected = actual.clone();
        let mut surface = Surface::new(
            &mut actual[1..],
            Rect::new(3, 1, width as u32, height as u32),
            stride,
            PixelFormat::Rgb565,
        )
        .unwrap();
        crate::render_surface(&image, &words, &mut surface, 3).unwrap();
        let mut px = crate::pack_rgb565(0xc3, 0x91, 0x27);
        crate::blend_rgb565_pixel(&mut px, 0x11, 0x40, 0xee, 0x7f);
        for row in expected[1..].chunks_exact_mut(stride) {
            row[..width * 2]
                .as_chunks_mut::<2>()
                .0
                .fill(px.to_le_bytes());
        }
        assert_eq!(actual, expected, "width={width}");
    }
}

#[test]
fn blend_565_matches_scalar_oracle() {
    let alphas = [0u8, 1, 127, 128, 254, 255];
    let colors: Vec<u32> = (0..65u32)
        .map(|i| {
            let a = match i / 8 % 5 {
                0 => 0,
                1 => 255,
                2 => alphas[i as usize % alphas.len()],
                3 => {
                    if i % 8 == 5 {
                        129
                    } else {
                        0
                    }
                }
                _ => {
                    if i % 2 == 0 {
                        255
                    } else {
                        0
                    }
                }
            };
            u32::from_le_bytes([
                (i.wrapping_mul(37)) as u8,
                (i.wrapping_mul(73) ^ 0x55) as u8,
                (!i.wrapping_mul(19)) as u8,
                a,
            ])
        })
        .collect();
    check_rgb565_spans(&colors);
    // Start in the mixed-alpha block so short rows and the first vector
    // both exercise the full blend, including a non-opaque tail.
    check_rgb565_spans(&colors[16..]);
}

fn check_rgb565_spans(colors: &[u32]) {
    let src_bytes: Vec<u8> = colors.iter().flat_map(|c| c.to_le_bytes()).collect();
    for len in (0..=17).chain([24, 31, 32, 33, colors.len()]) {
        let base_u16: Vec<u16> = (0..len)
            .map(|i| (i as u16).wrapping_mul(0x1f3d) ^ 0x5aa5)
            .collect();
        let expected_native: Vec<u16> = base_u16
            .iter()
            .zip(&colors[..len])
            .map(|(&dst, &c)| {
                let mut px = dst;
                let [r, g, b, a] = c.to_le_bytes().map(u32::from);
                crate::blend_rgb565_pixel(&mut px, r, g, b, a);
                px
            })
            .collect();
        let expected_le: Vec<u16> = expected_native.iter().map(|v| v.to_le()).collect();

        let mut actual_native = base_u16.clone();
        crate::blend_rgb565_span_native(&mut actual_native, &colors[..len]);
        assert_eq!(actual_native, expected_native, "native span len={len}");

        let mut actual_le: Vec<u16> = base_u16.iter().map(|v| v.to_le()).collect();
        crate::blend_rgb565_span_words_le(&mut actual_le, &colors[..len]);
        assert_eq!(actual_le, expected_le, "le span len={len}");

        let mut blit_native = base_u16.clone();
        crate::blit_psm8888_to_rgb565_native(&mut blit_native, &src_bytes[..len * 4]);
        assert_eq!(blit_native, expected_native, "blit native len={len}");

        let mut blit_le: Vec<u16> = base_u16.iter().map(|v| v.to_le()).collect();
        crate::blit_psm8888_to_rgb565_words(&mut blit_le, &src_bytes[..len * 4]);
        assert_eq!(blit_le, expected_le, "blit le len={len}");

        for off in [0usize, 1] {
            let mut blit_bytes = vec![0xa5u8; off + len * 2 + 3];
            let mut exp_bytes = blit_bytes.clone();
            for (i, &px) in expected_native.iter().enumerate() {
                let src_px = base_u16[i].to_le_bytes();
                blit_bytes[off + i * 2..off + i * 2 + 2].copy_from_slice(&src_px);
                exp_bytes[off + i * 2..off + i * 2 + 2].copy_from_slice(&px.to_le_bytes());
            }
            crate::blit_psm8888_to_rgb565_bytes(
                &mut blit_bytes[off..off + len * 2],
                &src_bytes[..len * 4],
            );
            assert_eq!(blit_bytes, exp_bytes, "blit bytes len={len} off={off}");
        }
    }
}

#[test]
fn gouraud_spans_match_reference() {
    let image = Image {
        pixels: &[],
        linear: false,
    };
    for width in [1i32, 2, 7, 8, 9, 15, 16, 17, 33, 64] {
        let h = 23i32;
        let words = [
            draw_op::TRI,
            0,
            width as u32,
            (h as u32) << 16,
            0x00ff_00ff,
            0xff00_ff00,
            0x807f_3c11,
            draw_op::TRI,
            width as u32,
            (width as u32) | ((h as u32) << 16),
            (h as u32) << 16,
            0xff00_ff00,
            0xfe12_3456,
            0x807f_3c11,
        ];
        let stride = width as usize;
        let mut actual = vec![0x33u8; stride * h as usize * 4];
        let mut expected = actual.clone();
        let clip = Clip {
            x0: 0,
            y0: 0,
            x1: width,
            y1: h,
        };
        crate::render_scaled_clipped(
            &image,
            &words,
            &mut RgbaTarget::<false> { bytes: &mut actual },
            width,
            1,
            clip,
        );
        reference::render_scaled_clipped(
            &image,
            &words,
            &mut reference::RgbaTarget::<false> {
                bytes: &mut expected,
            },
            width,
            1,
            clip,
        );
        assert_eq!(actual, expected, "gouraud width={width}");
    }
}

#[test]
fn bilinear_transparent_rgb_corners_match_reference() {
    // Non-zero RGB with zero alpha must interpolate to exact 0x0000_0000 when all
    // four corners are transparent, including odd span lengths and fy == 0.
    let mut pixels = vec![0u8; 128 * 3 * 4 + 1];
    for (i, px) in pixels[..128 * 3 * 4]
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .enumerate()
    {
        let a = if i % 5 == 0 { 180 } else { 0 };
        *px = [
            (i.wrapping_mul(53)) as u8,
            (i.wrapping_mul(97)) as u8,
            (i.wrapping_mul(29)) as u8,
            a,
        ];
    }
    for offset in [0usize, 1] {
        let image = Image {
            pixels: &pixels[offset..offset + 128 * 3 * 4],
            linear: true,
        };
        for v1 in [1.0f32, 0.816] {
            for width in [1i32, 2, 7, 8, 9, 15, 16, 17, 25, 31] {
                let words = [
                    draw_op::TEX_QUAD,
                    0,
                    0,
                    width as u32 | (4 << 16),
                    0,
                    0,
                    1f32.to_bits(),
                    v1.to_bits(),
                    u32::MAX,
                ];
                let mut actual = vec![0x44u8; width as usize * 4 * 4];
                let mut expected = actual.clone();
                let clip = Clip {
                    x0: 0,
                    y0: 0,
                    x1: width,
                    y1: 4,
                };
                crate::render_scaled_clipped(
                    &image,
                    &words,
                    &mut RgbaTarget::<false> { bytes: &mut actual },
                    width,
                    1,
                    clip,
                );
                reference::render_scaled_clipped(
                    &image,
                    &words,
                    &mut reference::RgbaTarget::<false> {
                        bytes: &mut expected,
                    },
                    width,
                    1,
                    clip,
                );
                assert_eq!(actual, expected, "offset={offset} v1={v1} width={width}");
            }
        }
    }
}

struct SizedImage<'a> {
    pixels: &'a [u8],
    w: u32,
    h: u32,
    linear: bool,
}

impl RenderResources for SizedImage<'_> {
    fn viewport(&self) -> (f32, f32) {
        (96.0, 96.0)
    }
    fn raster_revision(&self) -> u64 {
        0
    }
    fn font_atlas(&self, _: u8) -> Option<pocket_drivers::FontView<'_>> {
        None
    }
    fn texture(&self, _: i32) -> Option<TexView<'_>> {
        Some(TexView {
            pixels: self.pixels,
            w: self.w,
            h: self.h,
            format: tex_format::RGBA8,
            palette: None,
            linear: self.linear,
        })
    }
}

fn check_wide_texture<const ARGB: bool>(res: &SizedImage<'_>, words: &[u32], width: i32) {
    let clip = Clip {
        x0: 0,
        y0: 0,
        x1: width,
        y1: 9,
    };
    let mut actual = vec![0x5au8; width as usize * 9 * 4 + 2];
    let mut expected = actual.clone();
    let end = actual.len() - 1;
    crate::render_scaled_clipped(
        res,
        words,
        &mut RgbaTarget::<ARGB> {
            bytes: &mut actual[1..end],
        },
        width,
        1,
        clip,
    );
    reference::render_scaled_clipped(
        res,
        words,
        &mut reference::RgbaTarget::<ARGB> {
            bytes: &mut expected[1..end],
        },
        width,
        1,
        clip,
    );
    assert_eq!(
        actual, expected,
        "ARGB={ARGB} width={width} words={words:x?}"
    );
}

#[test]
fn scaled_rgba8_preserves_transparent_groups_and_mixed_tails() {
    let mut data = texture_bytes();
    // Distinct reds and blues expose a channel swap on opaque stores. The
    // reference destination has non-opaque alpha even under transparent texels.
    for (i, px) in data.0[1..].as_chunks_mut::<4>().0.iter_mut().enumerate() {
        px[3] = match i % 32 {
            0..=11 => 255,
            12..=23 => 0,
            _ => [0, 128, 255, 1][i % 4],
        };
    }
    let image = SizedImage {
        pixels: &data.0[1..],
        w: 128,
        h: 3,
        linear: false,
    };
    for width in [63, 64, 65, 97, 98, 99, 100, 128, 173] {
        let words = [
            draw_op::TEX_QUAD,
            0,
            0,
            width | (9 << 16),
            0,
            1.25f32.to_bits(),
            1f32.to_bits(),
            (-0.25f32).to_bits(),
            u32::MAX,
        ];
        check_wide_texture::<false>(&image, &words, width as i32);
        check_wide_texture::<true>(&image, &words, width as i32);
        let mut actual = vec![0x5aa5; width as usize * 9];
        let mut expected = actual.clone();
        let clip = Clip {
            x0: 0,
            y0: 0,
            x1: width as i32,
            y1: 9,
        };
        crate::render_scaled_clipped(
            &image,
            &words,
            &mut crate::Rgb565Target {
                pixels: &mut actual,
            },
            clip.x1,
            1,
            clip,
        );
        reference::render_scaled_clipped(
            &image,
            &words,
            &mut reference::Rgb565Target {
                pixels: &mut expected,
            },
            clip.x1,
            1,
            clip,
        );
        assert_eq!(actual, expected, "RGB565 width={width}");
    }
}

#[test]
fn nearest_gather_reuses_windows_across_rows_and_preserves_tails() {
    let data = texture_bytes();
    for offset in [0, 1] {
        let res = SizedImage {
            pixels: &data.0[offset..],
            w: 128,
            h: 3,
            linear: false,
        };
        // At width 96 the last mapping reads columns 32..128 as one row.
        // Other mappings repeat, reverse or clamp texels across partial groups.
        for width in [16, 19, 63, 65, 96, 147] {
            for (u0, u1) in [
                (0.0f32, 0.125f32),
                (1.0, 0.875),
                (-0.02, 0.1),
                (0.9, 1.02),
                (0.25, 1.0),
            ] {
                for tint in [u32::MAX, 0x80ff_ffff, 0x01ff_ffff, 0x7f84_2105] {
                    let words = [
                        draw_op::TEX_QUAD,
                        0,
                        0,
                        width | (9 << 16),
                        u0.to_bits(),
                        0,
                        u1.to_bits(),
                        1f32.to_bits(),
                        tint,
                    ];
                    check_wide_texture::<false>(&res, &words, width as i32);
                    check_wide_texture::<true>(&res, &words, width as i32);
                }
            }
        }
    }
}

#[test]
fn nearest_bands_follow_clips_and_texture_changes_across_strips() {
    use pocket_drivers::{DrawList, FrameInput, PixelFormat, Rect, Renderer, Surface, Target};

    let data = texture_bytes();
    let mut renderer = crate::RasterRenderer::new(1).unwrap();
    let mut list = DrawList::new();
    // Reuse the mapping with new texels, then change one input at a time.
    // The second band has a partial block, and both bands cross strip edges.
    for (offset, w, x, width, u0, u1) in [
        (0, 128, 0, 93, 0.0f32, 0.5f32),
        (1, 128, 0, 93, 0.0, 0.5),
        (1, 97, 0, 93, 0.0, 0.5),
        (1, 97, -3, 93, 0.0, 0.5),
        (1, 97, -3, 96, 0.0, 0.5),
        (1, 97, -3, 96, 1.0, 0.5),
        (1, 97, -3, 96, 1.0, -0.1),
        (1, 8, -3, 96, 1.0, -0.1),
        (1, 7, -3, 96, 1.0, -0.1),
    ] {
        let image = SizedImage {
            pixels: &data.0[offset..offset + w as usize * 3 * 4],
            w,
            h: 3,
            linear: false,
        };
        list.words.clear();
        list.words.extend([
            draw_op::TEX_QUAD,
            0,
            x as u16 as u32,
            width | (96 << 16),
            u0.to_bits(),
            0,
            u1.to_bits(),
            1f32.to_bits(),
            u32::MAX,
        ]);
        // A tinted draw can reuse the same windows but must modulate the
        // newly sampled pixels, including the partial group at the right.
        let mut tinted = [0; 9];
        tinted.copy_from_slice(&list.words);
        tinted[8] = 0x7f84_2105;
        list.words.extend(tinted);
        let mut expected = vec![[0, 0, 0, 255]; 96 * 96];
        reference::render_scaled_clipped(
            &image,
            &list.words,
            &mut reference::RgbaTarget::<true> {
                bytes: expected.as_flattened_mut(),
            },
            96,
            1,
            Clip {
                x0: 0,
                y0: 0,
                x1: 96,
                y1: 96,
            },
        );
        for (left, cols, pad) in [(0, 96, 0), (2, 89, 5)] {
            let stride = cols * 4 + pad;
            let mut actual = vec![0xa5; 1 + 96 * stride];
            let surface = Surface::new(
                &mut actual[1..],
                Rect::new(left as u32, 0, cols as u32, 96),
                stride,
                PixelFormat::Argb8888,
            )
            .unwrap();
            let mut frame = FrameInput::new(&list, &image, &[], Target::CpuVisible(surface));
            renderer.render(&mut frame).unwrap();
            assert_eq!(actual[0], 0xa5);
            for (y, row) in actual[1..].chunks_exact(stride).enumerate() {
                let src = y * 96 + left;
                assert_eq!(
                    &row[..cols * 4],
                    expected[src..src + cols].as_flattened(),
                    "w={w} x={x} width={width} u={u0}..{u1} y={y} left={left}"
                );
                assert!(row[cols * 4..].iter().all(|&b| b == 0xa5));
            }
        }
    }
}

#[test]
fn large_linear_triangles_cross_spans_and_clamp_edges() {
    let mut pixels = vec![0u8; 257 * 257 * 4 + 1];
    for (i, byte) in pixels.iter_mut().enumerate() {
        *byte = (i * 37 + i / 11) as u8;
    }
    for offset in [0, 1] {
        for (w, h) in [(256, 256), (257, 257), (1, 257), (257, 1)] {
            let res = SizedImage {
                pixels: &pixels[offset..offset + (w * h * 4) as usize],
                w,
                h,
                linear: true,
            };
            for (u, v) in [(0.8f32, 0.9f32), (1.15, 1.2)] {
                for tint in [u32::MAX, 0x8137_aff0] {
                    let words = [
                        draw_op::TEX_TRI,
                        0,
                        0,
                        0,
                        0,
                        273,
                        u.to_bits(),
                        0,
                        9 << 16,
                        0,
                        v.to_bits(),
                        tint,
                    ];
                    check_wide_texture::<false>(&res, &words, 273);
                    check_wide_texture::<true>(&res, &words, 273);
                }
            }
        }
    }
}

#[test]
#[ignore = "compare identical raster workloads in portable and accelerated builds on hardware"]
fn sampling_and_gouraud_timing() {
    use core::hint::black_box;
    use std::{println, time::Instant};

    let pixels: Vec<u8> = (0..257 * 257 * 4)
        .map(|i| (i * 37 + i / 11) as u8)
        .collect();
    let mut image = SizedImage {
        pixels: &pixels,
        w: 257,
        h: 257,
        linear: true,
    };
    let one = 1f32.to_bits();
    let gouraud = [
        draw_op::TRI,
        0,
        273,
        9 << 16,
        0xb41122ff,
        0xb4ff8833,
        0xb444ee99,
    ];
    let triangle = [
        draw_op::TEX_TRI,
        0,
        0,
        0,
        0,
        273,
        one,
        0,
        9 << 16,
        0,
        one,
        u32::MAX,
    ];
    let quad = [
        draw_op::TEX_QUAD,
        0,
        0,
        273 | (9 << 16),
        0,
        0,
        one,
        one,
        u32::MAX,
    ];
    let clip = Clip {
        x0: 0,
        y0: 0,
        x1: 273,
        y1: 9,
    };
    let mut bytes = vec![0u8; 273 * 9 * 4];
    for (name, words, linear) in [
        ("gouraud", &gouraud[..], false),
        ("triangle", &triangle[..], true),
        ("bilinear", &quad[..], true),
        ("nearest", &quad[..], false),
    ] {
        image.linear = linear;
        check_wide_texture::<true>(&image, words, 273);
        let mut samples = [0; 7];
        for sample in &mut samples {
            let start = Instant::now();
            for _ in 0..64 {
                crate::render_scaled_clipped(
                    &image,
                    black_box(words),
                    &mut RgbaTarget::<true> { bytes: &mut bytes },
                    273,
                    1,
                    clip,
                );
                black_box(&bytes);
            }
            *sample = start.elapsed().as_nanos() / 64;
        }
        samples.sort_unstable();
        println!("{name},{} ns/draw", samples[3]);
    }
}

#[test]
fn tex_tri_linear_rgba8_matches_reference() {
    let (tw, th) = (48u32, 36u32);
    let len = (tw * th * 4) as usize;
    let mut pixels = vec![0u8; len + 3];
    for (i, px) in pixels[..len].as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let a = match i % 7 {
            0 => 0,
            1 => 180,
            _ => 255,
        };
        *px = [
            (i.wrapping_mul(37) + 11) as u8,
            (i.wrapping_mul(73) + 5) as u8,
            (i.wrapping_mul(19) + 23) as u8,
            a,
        ];
    }
    let xy = |x: i32, y: i32| ((x as u32) & 0xffff) | (((y as u32) & 0xffff) << 16);
    let cases: &[(
        (i32, i32),
        (f32, f32),
        (i32, i32),
        (f32, f32),
        (i32, i32),
        (f32, f32),
    )] = &[
        // Interior rotated quad (2 triangles)
        (
            (10, 8),
            (0.1, 0.1),
            (78, 22),
            (0.85, 0.15),
            (22, 74),
            (0.15, 0.85),
        ),
        // Out-of-bounds UVs hitting both clamped borders and interior spans
        (
            (0, 0),
            (-0.15, -0.2),
            (95, 12),
            (1.2, 0.1),
            (16, 91),
            (0.05, 1.15),
        ),
        // Narrow odd-width sliver crossing interior and right edge
        (
            (3, 5),
            (0.2, 0.2),
            (12, 40),
            (0.99, 0.5),
            (7, 45),
            (0.3, 0.98),
        ),
    ];
    for offset in [0usize, 1] {
        let res = SizedImage {
            pixels: &pixels[offset..offset + len],
            w: tw,
            h: th,
            linear: true,
        };
        for &(p0, uv0, p1, uv1, p2, uv2) in cases {
            for tint in [u32::MAX, 0xb4ffcc99] {
                let words = [
                    draw_op::TEX_TRI,
                    0,
                    xy(p0.0, p0.1),
                    uv0.0.to_bits(),
                    uv0.1.to_bits(),
                    xy(p1.0, p1.1),
                    uv1.0.to_bits(),
                    uv1.1.to_bits(),
                    xy(p2.0, p2.1),
                    uv2.0.to_bits(),
                    uv2.1.to_bits(),
                    tint,
                ];
                let clip = Clip {
                    x0: 1,
                    y0: 2,
                    x1: 93,
                    y1: 90,
                };
                let buf_len = 96 * 96 * 4;
                let mut a_rgba = vec![0x5au8; buf_len];
                let mut e_rgba = a_rgba.clone();
                crate::render_scaled_clipped(
                    &res,
                    &words,
                    &mut RgbaTarget::<false> { bytes: &mut a_rgba },
                    96,
                    1,
                    clip,
                );
                reference::render_scaled_clipped(
                    &res,
                    &words,
                    &mut reference::RgbaTarget::<false> { bytes: &mut e_rgba },
                    96,
                    1,
                    clip,
                );
                assert_eq!(
                    a_rgba, e_rgba,
                    "RGBA offset={offset} p0={p0:?} tint={tint:x}"
                );

                let mut a_argb = vec![0x37u8; buf_len];
                let mut e_argb = a_argb.clone();
                crate::render_scaled_clipped(
                    &res,
                    &words,
                    &mut RgbaTarget::<true> { bytes: &mut a_argb },
                    96,
                    1,
                    clip,
                );
                reference::render_scaled_clipped(
                    &res,
                    &words,
                    &mut reference::RgbaTarget::<true> { bytes: &mut e_argb },
                    96,
                    1,
                    clip,
                );
                assert_eq!(
                    a_argb, e_argb,
                    "ARGB offset={offset} p0={p0:?} tint={tint:x}"
                );
            }
        }
    }
}

#[test]
fn gouraud_blend_constant_and_varying_alpha_match_reference() {
    let image = Image {
        pixels: &[],
        linear: false,
    };
    let palettes = [
        // Constant translucent alpha (Lab hot path)
        (0xb411_22ffu32, 0xb4ff_8833u32, 0xb444_ee99u32),
        // Constant opaque alpha
        (0xff00_ff00u32, 0xffff_00ffu32, 0xff12_3456u32),
        // Constant zero alpha
        (0x0011_2233u32, 0x0044_5566u32, 0x0077_8899u32),
        // Varying alpha covering 0, mid, and 255
        (0x00ff_00ffu32, 0xff00_ff00u32, 0x807f_3c11u32),
        // Alpha constant across each row and varying between rows
        (0xfeff_00ffu32, 0xfe00_ff00u32, 0xff7f_3c11u32),
    ];
    for &(c0, c1, c2) in &palettes {
        for width in [1i32, 7, 8, 9, 15, 16, 17, 23, 24, 25, 33, 64, 73] {
            let h = 23i32;
            let words = [
                draw_op::TRI,
                0,
                width as u32,
                (h as u32) << 16,
                c0,
                c1,
                c2,
                draw_op::TRI,
                width as u32,
                (width as u32) | ((h as u32) << 16),
                (h as u32) << 16,
                c1,
                c2,
                c0,
            ];
            let clip = Clip {
                x0: 0,
                y0: 0,
                x1: width,
                y1: h,
            };
            let stride = width as usize;
            let mut a_rgba = vec![0x33u8; stride * h as usize * 4 + 3];
            let mut e_rgba = a_rgba.clone();
            crate::render_scaled_clipped(
                &image,
                &words,
                &mut RgbaTarget::<false> {
                    bytes: &mut a_rgba[1..1 + stride * h as usize * 4],
                },
                width,
                1,
                clip,
            );
            reference::render_scaled_clipped(
                &image,
                &words,
                &mut reference::RgbaTarget::<false> {
                    bytes: &mut e_rgba[1..1 + stride * h as usize * 4],
                },
                width,
                1,
                clip,
            );
            assert_eq!(a_rgba, e_rgba, "RGBA c0={c0:x} width={width}");

            let mut a_argb = vec![0x6du8; stride * h as usize * 4 + 3];
            let mut e_argb = a_argb.clone();
            crate::render_scaled_clipped(
                &image,
                &words,
                &mut RgbaTarget::<true> {
                    bytes: &mut a_argb[1..1 + stride * h as usize * 4],
                },
                width,
                1,
                clip,
            );
            reference::render_scaled_clipped(
                &image,
                &words,
                &mut reference::RgbaTarget::<true> {
                    bytes: &mut e_argb[1..1 + stride * h as usize * 4],
                },
                width,
                1,
                clip,
            );
            assert_eq!(a_argb, e_argb, "ARGB c0={c0:x} width={width}");
        }
    }
}
