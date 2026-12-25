//! The production interpreter against the per-pixel oracle in `reference`,
//! on seeded random DrawLists, for every target type: equal bytes.

extern crate std;

use super::gray::{luma, GrayTarget};
use super::reference;
use super::surface::interpret_for_test;
use super::{
    render_scaled_clipped, Clip, PremultipliedTarget, RenderTarget, Rgb565Target, RgbaTarget,
};
use pocket_drivers::{DamageRect, PixelFormat, Rect, Surface};
use std::{format, string::String, vec, vec::Vec};

#[path = "../tests/support/mod.rs"]
mod support;
use support::{fixture, random_list, Fixture, Rng};

fn random_clip(rng: &mut Rng, bounds: Clip) -> Clip {
    if rng.chance(40) {
        return bounds;
    }
    let x0 = rng.range(bounds.x0, bounds.x1 - 1);
    let y0 = rng.range(bounds.y0, bounds.y1 - 1);
    Clip {
        x0,
        y0,
        x1: rng.range(x0 + 1, bounds.x1),
        y1: rng.range(y0 + 1, bounds.y1),
    }
}

fn label(seed: u64, case: usize, scale: u32, what: &str) -> String {
    format!("seed={seed:#x} case={case} scale={scale} {what}")
}

fn le_bytes(pixels: &[u16]) -> Vec<u8> {
    pixels
        .iter()
        .flat_map(|pixel| pixel.to_le_bytes())
        .collect()
}

/// The per-pixel oracle's `Gray8` target.
struct GrayOracle<'a>(&'a mut [u8]);

impl RenderTarget for GrayOracle<'_> {
    fn pixel_len(&self) -> usize {
        self.0.len()
    }
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        let below = self.0[offset] as u32;
        self.0[offset] = ((luma(r, g, b) * a + below * (255 - a) + 127) / 255) as u8;
    }
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        for pixel in &mut self.0[start..start + len] {
            *pixel = luma(r, g, b) as u8;
        }
    }
}

/// Reference bytes of a full frame in `format` after the oracle interprets
/// `words` under `clip` over `background`.
fn oracle_frame(
    fixture: &Fixture,
    words: &[u32],
    scale: u32,
    format: PixelFormat,
    background: &[u8],
    clip: Clip,
    clear: bool,
) -> Vec<u8> {
    let width = fixture.width * scale as i32;
    fn run<T: RenderTarget>(
        fixture: &Fixture,
        words: &[u32],
        target: &mut T,
        width: i32,
        scale: u32,
        clip: Clip,
        clear: bool,
    ) {
        if clear {
            for y in clip.y0..clip.y1 {
                target.fill_opaque(
                    (y * width + clip.x0) as usize,
                    (clip.x1 - clip.x0) as usize,
                    0,
                    0,
                    0,
                );
            }
        }
        reference::render_scaled_clipped(fixture, words, target, width, scale as i32, clip);
    }
    match format {
        PixelFormat::Rgb565 => {
            let mut pixels: Vec<u16> = background
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect();
            let mut target = reference::Rgb565Target {
                pixels: &mut pixels,
            };
            run(fixture, words, &mut target, width, scale, clip, clear);
            le_bytes(&pixels)
        }
        PixelFormat::Rgba8888 => {
            let mut bytes = background.to_vec();
            let mut target = reference::RgbaTarget::<false> { bytes: &mut bytes };
            run(fixture, words, &mut target, width, scale, clip, clear);
            bytes
        }
        PixelFormat::Argb8888 => {
            let mut bytes = background.to_vec();
            let mut target = reference::RgbaTarget::<true> { bytes: &mut bytes };
            run(fixture, words, &mut target, width, scale, clip, clear);
            bytes
        }
        PixelFormat::Gray8 => {
            let mut bytes = background.to_vec();
            let mut target = GrayOracle(&mut bytes);
            run(fixture, words, &mut target, width, scale, clip, clear);
            bytes
        }
        _ => unreachable!(),
    }
}

fn bytes_per_pixel(format: PixelFormat) -> usize {
    match format {
        PixelFormat::Gray8 => 1,
        PixelFormat::Rgb565 => 2,
        _ => 4,
    }
}

const FORMATS: [PixelFormat; 4] = [
    PixelFormat::Rgb565,
    PixelFormat::Rgba8888,
    PixelFormat::Argb8888,
    PixelFormat::Gray8,
];

#[test]
fn full_frame_targets_match_the_per_pixel_oracle() {
    for seed in 0..6u64 {
        let (width, height) = [(40, 24), (33, 17), (64, 9)][(seed % 3) as usize];
        let fixture = fixture(seed, width, height);
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9) + 1);
        for case in 0..90 {
            let words = random_list(&mut rng, width, height, false);
            for scale in 1..=3u32 {
                let (pw, ph) = (width * scale as i32, height * scale as i32);
                let screen = Clip {
                    x0: 0,
                    y0: 0,
                    x1: pw,
                    y1: ph,
                };
                let clip = random_clip(&mut rng, screen);
                let clear = rng.chance(50);
                let pixels = (pw * ph) as usize;
                let background = rng.bytes(pixels * 4);

                for format in FORMATS {
                    let bpp = bytes_per_pixel(format);
                    let expected = oracle_frame(
                        &fixture,
                        &words,
                        scale,
                        format,
                        &background[..pixels * bpp],
                        clip,
                        clear,
                    );
                    let mut actual = background[..pixels * bpp].to_vec();
                    fn run<T: RenderTarget>(
                        fixture: &Fixture,
                        words: &[u32],
                        target: &mut T,
                        width: i32,
                        scale: u32,
                        clip: Clip,
                        clear: bool,
                    ) {
                        if clear {
                            super::clear_black_rect(target, width, clip);
                        }
                        render_scaled_clipped(fixture, words, target, width, scale as i32, clip);
                    }
                    match format {
                        PixelFormat::Rgb565 => {
                            let mut pixels: Vec<u16> = actual
                                .as_chunks::<2>()
                                .0
                                .iter()
                                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                                .collect();
                            let mut target = Rgb565Target {
                                pixels: &mut pixels,
                            };
                            run(&fixture, &words, &mut target, pw, scale, clip, clear);
                            actual = le_bytes(&pixels);
                        }
                        PixelFormat::Rgba8888 => {
                            let mut target = RgbaTarget::<false> { bytes: &mut actual };
                            run(&fixture, &words, &mut target, pw, scale, clip, clear);
                        }
                        PixelFormat::Gray8 => {
                            let mut target = GrayTarget::<false> {
                                bytes: &mut actual,
                                blitter: None,
                            };
                            run(&fixture, &words, &mut target, pw, scale, clip, clear);
                        }
                        _ => {
                            let mut target = RgbaTarget::<true> { bytes: &mut actual };
                            run(&fixture, &words, &mut target, pw, scale, clip, clear);
                        }
                    }
                    assert!(
                        actual == expected,
                        "{}",
                        label(seed, case, scale, &format!("{format:?} full frame"))
                    );
                }

                // The coverage-keeping target: transparent or untouched start.
                let mut expected = background.clone();
                let mut actual = background.clone();
                if clear {
                    expected.fill(0);
                    actual.fill(0);
                }
                let mut oracle = reference::PremultipliedTarget {
                    bytes: &mut expected,
                };
                reference::render_scaled_clipped(
                    &fixture,
                    &words,
                    &mut oracle,
                    pw,
                    scale as i32,
                    clip,
                );
                let mut target = PremultipliedTarget { bytes: &mut actual };
                render_scaled_clipped(&fixture, &words, &mut target, pw, scale as i32, clip);
                assert!(
                    actual == expected,
                    "{}",
                    label(seed, case, scale, "premultiplied")
                );
            }
        }
    }
}

#[test]
fn public_full_frame_entrypoints_match_the_per_pixel_oracle() {
    for seed in 20..24u64 {
        let (width, height) = [(40, 24), (21, 30)][(seed % 2) as usize];
        let fixture = fixture(seed, width, height);
        let mut rng = Rng(seed.wrapping_mul(0x2545_f491) + 7);
        for case in 0..60 {
            let words = random_list(&mut rng, width, height, false);
            let scale = rng.range(1, 3) as u32;
            let (pw, ph) = (width * scale as i32, height * scale as i32);
            let screen = Clip {
                x0: 0,
                y0: 0,
                x1: pw,
                y1: ph,
            };
            let pixels = (pw * ph) as usize;
            let background = rng.bytes(pixels * 4);

            // Clearing entry points.
            let expected = oracle_frame(
                &fixture,
                &words,
                scale,
                PixelFormat::Rgba8888,
                &background,
                screen,
                true,
            );
            let mut actual = background.clone();
            super::render_scaled(&fixture, &words, &mut actual, scale);
            assert!(actual == expected, "{}", label(seed, case, scale, "rgba"));

            let expected = oracle_frame(
                &fixture,
                &words,
                scale,
                PixelFormat::Argb8888,
                &background,
                screen,
                true,
            );
            let mut actual = background.clone();
            super::render_scaled_argb(&fixture, &words, &mut actual, scale);
            assert!(actual == expected, "{}", label(seed, case, scale, "argb"));

            let expected = oracle_frame(
                &fixture,
                &words,
                scale,
                PixelFormat::Rgb565,
                &background[..pixels * 2],
                screen,
                true,
            );
            let mut actual = vec![0x1234u16; pixels];
            super::render_scaled_rgb565(&fixture, &words, &mut actual, scale);
            assert!(
                le_bytes(&actual) == expected,
                "{}",
                label(seed, case, scale, "rgb565")
            );

            // Over an existing frame.
            let expected = oracle_frame(
                &fixture,
                &words,
                scale,
                PixelFormat::Rgb565,
                &background[..pixels * 2],
                screen,
                false,
            );
            let mut actual: Vec<u16> = background[..pixels * 2]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect();
            super::render_scaled_rgb565_over(&fixture, &words, &mut actual, scale);
            assert!(
                le_bytes(&actual) == expected,
                "{}",
                label(seed, case, scale, "rgb565 over")
            );
            let expected = oracle_frame(
                &fixture,
                &words,
                scale,
                PixelFormat::Rgba8888,
                &background,
                screen,
                false,
            );
            let mut actual = background.clone();
            super::render_scaled_over(&fixture, &words, &mut actual, scale);
            assert!(
                actual == expected,
                "{}",
                label(seed, case, scale, "rgba over")
            );

            // Logical damage regions: each cleared and replayed in order.
            let logical = Clip {
                x0: 0,
                y0: 0,
                x1: width,
                y1: height,
            };
            let regions: Vec<DamageRect> = (0..rng.range(1, 3))
                .map(|_| {
                    let clip = random_clip(&mut rng, logical);
                    DamageRect::new(clip.x0, clip.y0, clip.x1, clip.y1)
                })
                .collect();
            // Gray surfaces have no full-frame entry point.
            for &format in &FORMATS[..3] {
                let bpp = bytes_per_pixel(format);
                let mut expected = background[..pixels * bpp].to_vec();
                for region in &regions {
                    let clip = Clip {
                        x0: region.x0 * scale as i32,
                        y0: region.y0 * scale as i32,
                        x1: region.x1 * scale as i32,
                        y1: region.y1 * scale as i32,
                    };
                    expected = oracle_frame(&fixture, &words, scale, format, &expected, clip, true);
                }
                let mut actual = background[..pixels * bpp].to_vec();
                match format {
                    PixelFormat::Rgb565 => {
                        let mut pixels: Vec<u16> = actual
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                            .collect();
                        super::render_scaled_rgb565_regions(
                            &fixture,
                            &words,
                            &mut pixels,
                            scale,
                            &regions,
                        );
                        actual = le_bytes(&pixels);
                    }
                    PixelFormat::Rgba8888 => {
                        super::render_scaled_regions(&fixture, &words, &mut actual, scale, &regions)
                    }
                    _ => super::render_scaled_argb_regions(
                        &fixture,
                        &words,
                        &mut actual,
                        scale,
                        &regions,
                    ),
                }
                assert!(
                    actual == expected,
                    "{}",
                    label(seed, case, scale, &format!("{format:?} regions"))
                );
            }

            // A compact RGB565 window keeps the full-viewport sample phase.
            let window = random_clip(&mut rng, logical);
            let physical = Clip {
                x0: window.x0 * scale as i32,
                y0: window.y0 * scale as i32,
                x1: window.x1 * scale as i32,
                y1: window.y1 * scale as i32,
            };
            let expected = oracle_frame(
                &fixture,
                &words,
                scale,
                PixelFormat::Rgb565,
                &background[..pixels * 2],
                physical,
                false,
            );
            let mut compact = Vec::new();
            let mut wanted = Vec::new();
            for y in physical.y0..physical.y1 {
                for x in physical.x0..physical.x1 {
                    let at = ((y * pw + x) * 2) as usize;
                    compact.push(u16::from_le_bytes([background[at], background[at + 1]]));
                    wanted.push(u16::from_le_bytes([expected[at], expected[at + 1]]));
                }
            }
            super::render_scaled_rgb565_window_over(
                &fixture,
                &words,
                &mut compact,
                scale,
                DamageRect::new(window.x0, window.y0, window.x1, window.y1),
            );
            assert!(
                compact == wanted,
                "{}",
                label(seed, case, scale, "rgb565 window")
            );
        }
    }
}

/// One acquired region of a strided surface against the same rectangle of
/// the oracle's full frame; bytes outside the region rows keep their value.
#[allow(clippy::too_many_arguments)]
fn check_surface(
    fixture: &Fixture,
    words: &[u32],
    scale: u32,
    format: PixelFormat,
    region: Clip,
    padding: usize,
    clip: Clip,
    clear: bool,
    lead: usize,
    background: &[u8],
    what: &str,
) {
    let bpp = bytes_per_pixel(format);
    let pw = fixture.width * scale as i32;
    let expected = oracle_frame(fixture, words, scale, format, background, clip, clear);
    let row_bytes = (region.x1 - region.x0) as usize * bpp;
    let stride = row_bytes + padding;
    let rows = (region.y1 - region.y0) as usize;
    // `lead` bytes in front move the pixels off the allocation's alignment.
    let mut storage = vec![0xa5u8; lead + stride * (rows - 1) + row_bytes];
    let bytes = &mut storage[lead..];
    for row in 0..rows {
        let from = (((region.y0 + row as i32) * pw + region.x0) as usize) * bpp;
        bytes[row * stride..row * stride + row_bytes]
            .copy_from_slice(&background[from..from + row_bytes]);
    }
    {
        let mut surface = Surface::new(
            bytes,
            Rect::new(
                region.x0 as u32,
                region.y0 as u32,
                (region.x1 - region.x0) as u32,
                rows as u32,
            ),
            stride,
            format,
        )
        .unwrap();
        interpret_for_test(fixture, words, &mut surface, scale, clip, clear);
    }
    for row in 0..rows {
        let from = (((region.y0 + row as i32) * pw + region.x0) as usize) * bpp;
        assert!(
            bytes[row * stride..row * stride + row_bytes] == expected[from..from + row_bytes],
            "{what} row {row}"
        );
        if row + 1 < rows {
            assert!(
                bytes[row * stride + row_bytes..(row + 1) * stride]
                    .iter()
                    .all(|&byte| byte == 0xa5),
                "{what} padding after row {row}"
            );
        }
    }
}

#[test]
fn acquired_surfaces_match_the_per_pixel_oracle() {
    for seed in 40..46u64 {
        let (width, height) = [(40, 24), (33, 17), (48, 40)][(seed % 3) as usize];
        let fixture = fixture(seed, width, height);
        let mut rng = Rng(seed.wrapping_mul(0x6a09_e667) + 3);
        for case in 0..70 {
            let words = random_list(&mut rng, width, height, false);
            for scale in 1..=3u32 {
                let (pw, ph) = (width * scale as i32, height * scale as i32);
                let background = rng.bytes((pw * ph) as usize * 4);
                for format in FORMATS {
                    let bpp = bytes_per_pixel(format);
                    let background = &background[..(pw * ph) as usize * bpp];
                    // Full-width strips of several heights, tightly packed:
                    // the layout of a strip display.
                    for strip in [1, 7, 32, ph] {
                        let y0 = rng.range(0, ph - 1);
                        let region = Clip {
                            x0: 0,
                            y0,
                            x1: pw,
                            y1: (y0 + strip).min(ph),
                        };
                        let clip = random_clip(&mut rng, region);
                        check_surface(
                            &fixture,
                            &words,
                            scale,
                            format,
                            region,
                            0,
                            clip,
                            rng.chance(50),
                            rng.below(4) as usize,
                            background,
                            &label(seed, case, scale, &format!("{format:?} strip {strip}")),
                        );
                    }
                    // Padded rows and regions narrower than the viewport.
                    let screen = Clip {
                        x0: 0,
                        y0: 0,
                        x1: pw,
                        y1: ph,
                    };
                    for _ in 0..2 {
                        let region = random_clip(&mut rng, screen);
                        let clip = random_clip(&mut rng, region);
                        check_surface(
                            &fixture,
                            &words,
                            scale,
                            format,
                            region,
                            rng.range(0, 5) as usize,
                            clip,
                            rng.chance(50),
                            rng.below(4) as usize,
                            background,
                            &label(seed, case, scale, &format!("{format:?} region")),
                        );
                    }
                    let region = Clip {
                        x0: 0,
                        y0: rng.range(0, ph - 1),
                        x1: pw,
                        y1: ph,
                    };
                    check_surface(
                        &fixture,
                        &words,
                        scale,
                        format,
                        region,
                        rng.range(1, 6) as usize,
                        random_clip(&mut rng, region),
                        rng.chance(50),
                        rng.below(4) as usize,
                        background,
                        &label(seed, case, scale, &format!("{format:?} padded rows")),
                    );
                }
            }
        }
    }
}

#[test]
fn surface_entrypoints_match_the_per_pixel_oracle() {
    for seed in 60..64u64 {
        let (width, height) = [(40, 24), (26, 19)][(seed % 2) as usize];
        let fixture = fixture(seed, width, height);
        let mut rng = Rng(seed.wrapping_mul(0xbb67_ae85) + 9);
        for case in 0..60 {
            let words = random_list(&mut rng, width, height, true);
            let scale = rng.range(1, 3) as u32;
            let (pw, ph) = (width * scale as i32, height * scale as i32);
            let screen = Clip {
                x0: 0,
                y0: 0,
                x1: pw,
                y1: ph,
            };
            let format = FORMATS[rng.below(FORMATS.len() as u32) as usize];
            let bpp = bytes_per_pixel(format);
            let background = rng.bytes((pw * ph) as usize * bpp);
            let roots: Vec<Clip> = (0..rng.range(1, 3))
                .map(|_| random_clip(&mut rng, screen))
                .collect();
            let regions: Vec<Rect> = roots
                .iter()
                .map(|root| {
                    Rect::new(
                        root.x0 as u32,
                        root.y0 as u32,
                        (root.x1 - root.x0) as u32,
                        (root.y1 - root.y0) as u32,
                    )
                })
                .collect();
            for strip in [1, 7, 32, ph] {
                let mut expected = background.clone();
                let mut actual = background.clone();
                let mut y = 0;
                while y < ph {
                    let rows = strip.min(ph - y);
                    let acquired = Clip {
                        x0: 0,
                        y0: y,
                        x1: pw,
                        y1: y + rows,
                    };
                    for root in &roots {
                        let root = root.intersect(acquired);
                        if root.x0 < root.x1 && root.y0 < root.y1 {
                            expected = oracle_frame(
                                &fixture, &words, scale, format, &expected, root, true,
                            );
                        }
                    }
                    let from = (y * pw) as usize * bpp;
                    let to = ((y + rows) * pw) as usize * bpp;
                    let mut surface = Surface::new(
                        &mut actual[from..to],
                        Rect::new(0, y as u32, pw as u32, rows as u32),
                        pw as usize * bpp,
                        format,
                    )
                    .unwrap();
                    super::render_surface_regions(&fixture, &words, &mut surface, scale, &regions)
                        .unwrap();
                    y += rows;
                }
                assert!(
                    actual == expected,
                    "{}",
                    label(
                        seed,
                        case,
                        scale,
                        &format!("{format:?} regions strip {strip}")
                    )
                );

                // The whole acquired region, cleared.
                let mut expected = background.clone();
                let mut actual = background.clone();
                let mut y = 0;
                while y < ph {
                    let rows = strip.min(ph - y);
                    let acquired = Clip {
                        x0: 0,
                        y0: y,
                        x1: pw,
                        y1: y + rows,
                    };
                    expected =
                        oracle_frame(&fixture, &words, scale, format, &expected, acquired, true);
                    let from = (y * pw) as usize * bpp;
                    let to = ((y + rows) * pw) as usize * bpp;
                    let mut surface = Surface::new(
                        &mut actual[from..to],
                        Rect::new(0, y as u32, pw as u32, rows as u32),
                        pw as usize * bpp,
                        format,
                    )
                    .unwrap();
                    super::render_surface(&fixture, &words, &mut surface, scale).unwrap();
                    y += rows;
                }
                assert!(
                    actual == expected,
                    "{}",
                    label(
                        seed,
                        case,
                        scale,
                        &format!("{format:?} surface strip {strip}")
                    )
                );
            }
        }
    }
}

/// A rectangle under an opaque RECT or GRAD_RECT is replayed from the last
/// one that covers it, without the clear. Each list holds rectangles and
/// gradients over the screen or a large part of it, opaque and translucent,
/// some under a scissor, between random operations; more rectangles are
/// replayed than share one scan for covers.
#[test]
fn replays_from_an_opaque_cover_match_the_per_pixel_oracle() {
    use pocket_spec::draw_op;
    use support::{wh, xy};
    for seed in 80..86u64 {
        let (width, height) = [(40, 24), (26, 19)][(seed % 2) as usize];
        let fixture = fixture(seed, width, height);
        let mut rng = Rng(seed.wrapping_mul(0x3c6e_f372) + 5);
        for case in 0..60 {
            let mut words = random_list(&mut rng, width, height, true);
            for _ in 0..rng.range(1, 3) {
                let scissor = rng.chance(35);
                if scissor {
                    words.extend([
                        draw_op::SCISSOR,
                        xy(rng.range(-3, width / 2), rng.range(-3, height / 2)),
                        wh(
                            rng.range(width / 3, width + 4),
                            rng.range(height / 3, height + 4),
                        ),
                    ]);
                }
                let (x, y, w, h) = if rng.chance(50) {
                    (0, 0, width, height)
                } else {
                    (
                        rng.range(-4, width / 2),
                        rng.range(-4, height / 2),
                        rng.range(width / 3, width + 8),
                        rng.range(height / 3, height + 8),
                    )
                };
                let opaque = 0xff00_0000 | (rng.next() & 0x00ff_ffff);
                let translucent = (rng.below(255) << 24) | (rng.next() & 0x00ff_ffff);
                match rng.below(5) {
                    0 => words.extend([draw_op::RECT, xy(x, y), wh(w, h), translucent]),
                    1 | 2 => words.extend([draw_op::RECT, xy(x, y), wh(w, h), opaque]),
                    kind => words.extend([
                        draw_op::GRAD_RECT,
                        xy(x, y),
                        wh(w, h),
                        opaque,
                        if kind == 3 {
                            0xff00_0000 | (rng.next() & 0x00ff_ffff)
                        } else {
                            translucent
                        },
                        rng.below(5),
                    ]),
                }
                words.extend(random_list(&mut rng, width, height, true));
                if scissor {
                    words.push(draw_op::SCISSOR_POP);
                }
            }
            let scale = rng.range(1, 3) as u32;
            let (pw, ph) = (width * scale as i32, height * scale as i32);
            let screen = Clip {
                x0: 0,
                y0: 0,
                x1: pw,
                y1: ph,
            };
            let format = FORMATS[rng.below(FORMATS.len() as u32) as usize];
            let bpp = bytes_per_pixel(format);
            let background = rng.bytes((pw * ph) as usize * bpp);
            let roots: Vec<Clip> = (0..rng.range(1, 11))
                .map(|_| random_clip(&mut rng, screen))
                .collect();
            let regions: Vec<Rect> = roots
                .iter()
                .map(|root| {
                    Rect::new(
                        root.x0 as u32,
                        root.y0 as u32,
                        (root.x1 - root.x0) as u32,
                        (root.y1 - root.y0) as u32,
                    )
                })
                .collect();
            let mut expected = background.clone();
            for &root in &roots {
                if root.x0 < root.x1 && root.y0 < root.y1 {
                    expected = oracle_frame(&fixture, &words, scale, format, &expected, root, true);
                }
            }
            let mut actual = background.clone();
            let mut surface = Surface::new(
                &mut actual,
                Rect::new(0, 0, pw as u32, ph as u32),
                pw as usize * bpp,
                format,
            )
            .unwrap();
            super::render_surface_regions(&fixture, &words, &mut surface, scale, &regions).unwrap();
            assert!(
                actual == expected,
                "{}",
                label(seed, case, scale, &format!("{format:?} covered regions"))
            );

            let expected = oracle_frame(&fixture, &words, scale, format, &background, screen, true);
            let mut actual = background.clone();
            let mut surface = Surface::new(
                &mut actual,
                Rect::new(0, 0, pw as u32, ph as u32),
                pw as usize * bpp,
                format,
            )
            .unwrap();
            super::render_surface(&fixture, &words, &mut surface, scale).unwrap();
            assert!(
                actual == expected,
                "{}",
                label(seed, case, scale, &format!("{format:?} covered surface"))
            );
        }
    }
}

/// The replay of a covered rectangle starts at its last cover: the textures
/// of the operations before it are not fetched. A scissor bounds what its
/// rectangle covers.
#[test]
fn a_covered_rectangle_skips_the_operations_before_its_last_cover() {
    use core::cell::Cell;
    use pocket_drivers::{FontView, RenderResources, TexView};
    use pocket_spec::draw_op;
    use support::{wh, xy};
    struct Counting<'a>(&'a Fixture, Cell<u32>);
    impl RenderResources for Counting<'_> {
        fn viewport(&self) -> (f32, f32) {
            self.0.viewport()
        }
        fn raster_revision(&self) -> u64 {
            self.0.raster_revision()
        }
        fn texture(&self, handle: i32) -> Option<TexView<'_>> {
            self.1.set(self.1.get() + 1);
            self.0.texture(handle)
        }
        fn font_atlas(&self, slot: u8) -> Option<FontView<'_>> {
            self.0.font_atlas(slot)
        }
    }
    const WIDTH: i32 = 32;
    const HEIGHT: i32 = 16;
    let fixture = fixture(7, WIDTH, HEIGHT);
    let quad = |x: i32, y: i32| {
        [
            draw_op::TEX_QUAD,
            0,
            xy(x, y),
            wh(8, 8),
            0f32.to_bits(),
            0f32.to_bits(),
            1f32.to_bits(),
            1f32.to_bits(),
            0xffff_ffff,
        ]
    };
    // A quad, a rectangle over the screen, a quad, a gradient over the left
    // half under a scissor, a quad.
    let list = |screen_color: u32| {
        let mut words = Vec::new();
        words.extend(quad(0, 0));
        words.extend([draw_op::RECT, xy(0, 0), wh(WIDTH, HEIGHT), screen_color]);
        words.extend(quad(4, 4));
        words.extend([draw_op::SCISSOR, xy(0, 0), wh(WIDTH / 2, HEIGHT)]);
        words.extend([
            draw_op::GRAD_RECT,
            xy(0, 0),
            wh(WIDTH, HEIGHT),
            0xff40_5060,
            0xff70_8090,
            0,
        ]);
        words.push(draw_op::SCISSOR_POP);
        words.extend(quad(2, 2));
        words
    };
    let fetched = |words: &[u32], region: Rect| {
        let resources = Counting(&fixture, Cell::new(0));
        let mut pixels = vec![0x5au8; (WIDTH * HEIGHT) as usize * 4];
        let mut expected = pixels.clone();
        let mut surface = Surface::new(
            &mut pixels,
            Rect::new(0, 0, WIDTH as u32, HEIGHT as u32),
            WIDTH as usize * 4,
            PixelFormat::Rgba8888,
        )
        .unwrap();
        super::render_surface_regions(&resources, words, &mut surface, 1, &[region]).unwrap();
        let root = Clip {
            x0: region.x as i32,
            y0: region.y as i32,
            x1: (region.x + region.width) as i32,
            y1: (region.y + region.height) as i32,
        };
        expected = oracle_frame(
            &fixture,
            words,
            1,
            PixelFormat::Rgba8888,
            &expected,
            root,
            true,
        );
        assert!(pixels == expected, "region {region:?}");
        resources.1.get()
    };
    let opaque = list(0xff10_2030);
    // Under the gradient: only the last quad (2..10) survives occlusion.
    assert_eq!(fetched(&opaque, Rect::new(0, 0, 16, 16)), 1);
    assert_eq!(fetched(&opaque, Rect::new(3, 2, 9, 5)), 1);
    // Beside the scissor (16..32): no quad overlaps x >= 16, so 0 texture fetches;
    // across its edge (8..24): quad(4, 4) is covered by the opaque gradient on 0..16,
    // leaving only quad(2, 2) on 8..10.
    assert_eq!(fetched(&opaque, Rect::new(16, 0, 16, 16)), 0);
    assert_eq!(fetched(&opaque, Rect::new(8, 0, 16, 16)), 1);
    // A translucent rectangle covers nothing; off-region quads are still skipped.
    let translucent = list(0xfe10_2030);
    assert_eq!(fetched(&translucent, Rect::new(16, 0, 16, 16)), 0);
    assert_eq!(fetched(&translucent, Rect::new(0, 0, 16, 16)), 1);
    let mut right_underlay = Vec::new();
    right_underlay.extend(quad(20, 2));
    right_underlay.extend([draw_op::RECT, xy(0, 0), wh(WIDTH, HEIGHT), 0xff10_2030]);
    assert_eq!(fetched(&right_underlay, Rect::new(16, 0, 16, 16)), 0);
    right_underlay[12] = 0xfe10_2030;
    assert_eq!(fetched(&right_underlay, Rect::new(16, 0, 16, 16)), 1);
}

#[test]
fn lenient_bands_and_palette_cache_skip_unmasked_bands_and_extra_fetches() {
    use super::scene::{band_range_mask, SceneIndex};
    use core::cell::Cell;
    use pocket_drivers::{FontView, RenderResources, TexView};
    use pocket_spec::{draw_op, tex_format};
    use support::{wh, xy};

    let mut white_alpha_pal = vec![0u8; 1024];
    for i in 0..256 {
        white_alpha_pal[i * 4..i * 4 + 4].copy_from_slice(&[255, 255, 255, i as u8]);
    }
    let alpha_tall: Vec<u8> = (0..16 * 48).map(|i| ((i * 7) & 0xff) as u8).collect();
    struct BandResources<'a> {
        pixels: &'a [u8],
        palette: &'a [u8],
        fetches: Cell<u32>,
        revisions: Cell<u32>,
    }
    impl RenderResources for BandResources<'_> {
        fn viewport(&self) -> (f32, f32) {
            (64.0, 96.0)
        }
        fn raster_revision(&self) -> u64 {
            1
        }
        fn texture_revision(&self, handle: i32) -> Option<u64> {
            self.revisions.set(self.revisions.get() + 1);
            (handle == 1).then_some(1)
        }
        fn texture(&self, handle: i32) -> Option<TexView<'_>> {
            (handle == 1).then(|| {
                self.fetches.set(self.fetches.get() + 1);
                TexView {
                    w: 16,
                    h: 48,
                    format: tex_format::INDEXED8,
                    linear: false,
                    pixels: self.pixels,
                    palette: Some(self.palette),
                }
            })
        }
        fn font_atlas(&self, _slot: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let res = BandResources {
        pixels: &alpha_tall,
        palette: &white_alpha_pal,
        fetches: Cell::new(0),
        revisions: Cell::new(0),
    };
    let words = [
        draw_op::RECT,
        xy(0, 0),
        wh(64, 96),
        0xff20_3040,
        draw_op::TEX_QUAD,
        1,
        xy(10, 24),
        wh(16, 48),
        0f32.to_bits(),
        0f32.to_bits(),
        1f32.to_bits(),
        1f32.to_bits(),
        0xff80_c0ff,
    ];
    let viewport = DamageRect::new(0, 0, 64, 96);
    let mut scene = SceneIndex::new();
    scene.prepare_lenient_bands(&res, &words, viewport, 1, band_range_mask(2, 2));
    assert!(scene.band_slice(0).is_empty() && scene.band_slice(1).is_empty());
    assert_eq!(scene.band_slice(2).len(), 2);

    let mut fb_565 = vec![0x1234u16; 64 * 96];
    let untouched = fb_565.clone();
    super::render_scaled_rgb565_regions(
        &res,
        &words,
        &mut fb_565,
        1,
        &[DamageRect::new(64, 96, 80, 112), DamageRect::new(10, 10, 10, 20)],
    );
    assert_eq!(res.fetches.get(), 0);
    assert_eq!(fb_565, untouched);

    let partial = DamageRect::new(0, 48, 64, 80); // crosses bands 1 and 2 only
    super::render_scaled_rgb565_regions(&res, &words, &mut fb_565, 1, &[partial]);
    assert_eq!(res.fetches.get(), 2, "one fetch per intersected strip in bands 1..=2");
    assert_eq!(res.revisions.get(), 0);

    let mut ref_565 = untouched;
    let mut ref_target = reference::Rgb565Target { pixels: &mut ref_565 };
    reference::render_scaled_clipped(
        &res,
        &words,
        &mut ref_target,
        64,
        1,
        Clip { x0: 0, y0: 48, x1: 64, y1: 80 },
    );
    assert_eq!(fb_565, ref_565);
}

#[test]
fn frame_palette_cache_handles_all_palette_kinds_gray_targets_and_pointer_changes() {
    use super::{FramePaletteCache, PaletteKind};
    use core::cell::Cell;
    use pocket_drivers::{FontView, PixelFormat, Rect, RenderResources, Surface, TexView};
    use pocket_spec::{draw_op, tex_format};
    use support::{wh, xy};

    assert!(core::mem::size_of::<FramePaletteCache>() <= 128);

    let mut white_alpha = vec![0u8; 1024];
    let mut gray_ramp = vec![0u8; 1024];
    let mut gray_alpha = vec![0u8; 1024];
    let mut color = vec![0u8; 1024];
    for i in 0..256 {
        let v = i as u8;
        white_alpha[i * 4..i * 4 + 4].copy_from_slice(&[255, 255, 255, v]);
        gray_ramp[i * 4..i * 4 + 4].copy_from_slice(&[v, v, v, 255]);
        gray_alpha[i * 4..i * 4 + 4].copy_from_slice(&[v, v, v, v.saturating_mul(2)]);
        color[i * 4..i * 4 + 4].copy_from_slice(&[v, 255 - v, 64, 255]);
    }

    let cache = FramePaletteCache::new();
    assert_eq!(cache.classify(1, &white_alpha), PaletteKind::WhiteAlpha);
    // Same handle, different palette backing slice must re-classify cleanly.
    assert_eq!(cache.classify(1, &gray_ramp), PaletteKind::GrayRamp);
    assert_eq!(cache.classify(1, &gray_alpha), PaletteKind::GrayAlpha);
    assert_eq!(cache.classify(1, &color), PaletteKind::Color);
    assert_eq!(cache.classify(1, &white_alpha), PaletteKind::WhiteAlpha);

    // Gray8/Gray8Class lenient strip rendering with a custom provider that
    // returns different palette pointers for the same handle across strips.
    let pixels: Vec<u8> = (0..16 * 48).map(|i| ((i * 11 + 5) & 0xff) as u8).collect();
    struct GrayResources<'a> {
        pixels: &'a [u8],
        handle1_first: &'a [u8],
        handle1_second: &'a [u8],
        handle2: &'a [u8],
        handle1_calls: Cell<u32>,
    }
    impl RenderResources for GrayResources<'_> {
        fn viewport(&self) -> (f32, f32) {
            (64.0, 64.0)
        }
        fn raster_revision(&self) -> u64 {
            1
        }
        fn texture_revision(&self, _handle: i32) -> Option<u64> {
            None
        }
        fn texture(&self, handle: i32) -> Option<TexView<'_>> {
            let palette = match handle {
                1 => {
                    let n = self.handle1_calls.get();
                    self.handle1_calls.set(n + 1);
                    if n == 0 {
                        self.handle1_first
                    } else {
                        self.handle1_second
                    }
                }
                2 => self.handle2,
                _ => return None,
            };
            Some(TexView {
                w: 16,
                h: 48,
                format: tex_format::INDEXED8,
                linear: false,
                pixels: self.pixels,
                palette: Some(palette),
            })
        }
        fn font_atlas(&self, _slot: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let words = [
        draw_op::RECT,
        xy(0, 0),
        wh(64, 64),
        0xff10_1010,
        draw_op::TEX_QUAD,
        1,
        xy(4, 8),
        wh(16, 48),
        0f32.to_bits(),
        0f32.to_bits(),
        1f32.to_bits(),
        1f32.to_bits(),
        0xffff_ffff,
        draw_op::TEX_QUAD,
        2,
        xy(28, 8),
        wh(16, 48),
        0f32.to_bits(),
        0f32.to_bits(),
        1f32.to_bits(),
        1f32.to_bits(),
        0xffc0_c0c0,
    ];
    let screen = Rect::new(0, 0, 64, 64);
    let clip = Clip { x0: 0, y0: 0, x1: 64, y1: 64 };
    for format in [PixelFormat::Gray8, PixelFormat::Gray8Class] {
        let bpp = format.bits_per_pixel() / 8;
        let stride = 64 * bpp;
        let mut lenient_bytes = vec![0u8; stride * 64];
        let mut surface = Surface::new(&mut lenient_bytes, screen, stride, format).unwrap();
        let res = GrayResources {
            pixels: &pixels,
            handle1_first: &gray_ramp,
            handle1_second: &white_alpha,
            handle2: &gray_alpha,
            handle1_calls: Cell::new(0),
        };
        super::surface::interpret_for_test(&res, &words, &mut surface, 1, clip, true);
        assert_eq!(res.handle1_calls.get(), 2, "two strips (0..32 and 32..64)");

        // Strip 0 (rows 0..32) used gray_ramp for handle 1; strip 1 (rows 32..64) used white_alpha.
        let mut expected_top = vec![0u8; stride * 64];
        let mut top_surface = Surface::new(&mut expected_top, screen, stride, format).unwrap();
        let top_res = GrayResources {
            pixels: &pixels,
            handle1_first: &gray_ramp,
            handle1_second: &gray_ramp,
            handle2: &gray_alpha,
            handle1_calls: Cell::new(0),
        };
        super::render_surface(&top_res, &words, &mut top_surface, 1).unwrap();

        let mut expected_bot = vec![0u8; stride * 64];
        let mut bot_surface = Surface::new(&mut expected_bot, screen, stride, format).unwrap();
        let bot_res = GrayResources {
            pixels: &pixels,
            handle1_first: &white_alpha,
            handle1_second: &white_alpha,
            handle2: &gray_alpha,
            handle1_calls: Cell::new(0),
        };
        super::render_surface(&bot_res, &words, &mut bot_surface, 1).unwrap();

        let mid = stride * 32;
        assert_eq!(&lenient_bytes[..mid], &expected_top[..mid], "top strip {format:?}");
        assert_eq!(&lenient_bytes[mid..], &expected_bot[mid..], "bottom strip {format:?}");
        assert_ne!(&expected_top[mid..], &expected_bot[mid..], "palettes must differ visibly");
    }
}
