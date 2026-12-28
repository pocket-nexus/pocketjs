//! What the gray formats hold: `Gray8` is one channel of the RGBA8888 frame
//! wherever the content has no color, and `Gray8Class` adds a class byte to
//! the same luminance.

mod support;

use pocket_drivers::{PixelFormat, Rect, RenderResources, Surface};
use pocket_raster::render_surface;
use support::{fixture, random_list, remove_list_color, wh, xy, Rng};

fn frame(
    resources: &impl RenderResources,
    words: &[u32],
    format: PixelFormat,
    scale: u32,
) -> Vec<u8> {
    let (width, height) = resources.viewport();
    let (width, height) = (width as u32 * scale, height as u32 * scale);
    let stride = width as usize * format.bits_per_pixel() / 8;
    let mut bytes = vec![0x5a; stride * height as usize];
    let screen = Rect::new(0, 0, width, height);
    let mut surface = Surface::new(&mut bytes, screen, stride, format).unwrap();
    render_surface(resources, words, &mut surface, scale).unwrap();
    bytes
}

#[test]
fn colorless_content_gets_the_bytes_of_an_rgba_channel() {
    for seed in 200..206u64 {
        let (width, height) = [(40, 24), (33, 17), (48, 40)][(seed % 3) as usize];
        let mut fixture = fixture(seed, width, height);
        fixture.remove_color();
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9) + 11);
        for case in 0..80 {
            let mut words = random_list(&mut rng, width, height, true);
            remove_list_color(&mut words);
            let scale = rng.range(1, 3) as u32;
            let rgba = frame(&fixture, &words, PixelFormat::Rgba8888, scale);
            let gray = frame(&fixture, &words, PixelFormat::Gray8, scale);
            for channel in 0..3 {
                assert!(
                    rgba.iter().skip(channel).step_by(4).eq(&gray),
                    "seed={seed:#x} case={case} scale={scale} channel={channel}"
                );
            }
        }
    }
}

#[test]
fn classed_pixels_hold_the_luminance_of_gray8() {
    for seed in 300..306u64 {
        let (width, height) = [(40, 24), (33, 17), (48, 40)][(seed % 3) as usize];
        let fixture = fixture(seed, width, height);
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9) + 13);
        for case in 0..80 {
            let words = random_list(&mut rng, width, height, true);
            let scale = rng.range(1, 3) as u32;
            let gray = frame(&fixture, &words, PixelFormat::Gray8, scale);
            let classed = frame(&fixture, &words, PixelFormat::Gray8Class, scale);
            assert!(
                classed.iter().step_by(2).eq(&gray),
                "seed={seed:#x} case={case} scale={scale}"
            );
            assert!(classed.iter().skip(1).step_by(2).all(|&class| class <= 3));
        }
    }
}

#[test]
fn a_cleared_frame_is_black_tone() {
    let fixture = fixture(1, 8, 4);
    assert!(frame(&fixture, &[], PixelFormat::Gray8, 1)
        .iter()
        .all(|&byte| byte == 0));
    assert!(frame(&fixture, &[], PixelFormat::Gray8Class, 1)
        .iter()
        .all(|&byte| byte == 0));
    let words = [pocket_spec::draw_op::RECT, xy(0, 0), wh(8, 4), 0xffff_ffff];
    assert!(frame(&fixture, &words, PixelFormat::Gray8Class, 1)
        .as_chunks::<2>()
        .0
        .iter()
        .all(|&pixel| pixel == [255, 0]));
}

struct Image<'a> {
    view: pocket_drivers::TexView<'a>,
    glyph: bool,
}

impl RenderResources for Image<'_> {
    fn viewport(&self) -> (f32, f32) {
        (80.0, 22.0)
    }
    fn raster_revision(&self) -> u64 {
        1
    }
    fn texture(&self, _: i32) -> Option<pocket_drivers::TexView<'_>> {
        Some(self.view)
    }
    fn font_atlas(&self, _: u8) -> Option<pocket_drivers::FontView<'_>> {
        None
    }
    fn is_glyph_texture(&self, _: i32) -> bool {
        self.glyph
    }
}

fn quad(at: u32, size: u32, flip: bool, tint: u32) -> Vec<u32> {
    let one = 1f32.to_bits();
    let (left, right) = if flip { (one, 0) } else { (0, one) };
    vec![
        pocket_spec::draw_op::TEX_QUAD,
        0,
        at,
        size,
        left,
        0,
        right,
        one,
        tint,
    ]
}

fn triangle(a: u32, b: u32, c: u32, tint: u32) -> Vec<u32> {
    let one = 1f32.to_bits();
    vec![
        pocket_spec::draw_op::TEX_TRI,
        0,
        a,
        0,
        0,
        b,
        one,
        0,
        c,
        0,
        one,
        tint,
    ]
}

fn clipped(image: &Image, words: &[u32], format: PixelFormat) -> Vec<u8> {
    let stride = 73 * format.bits_per_pixel() / 8 + 3;
    let mut bytes = vec![0x5a; stride * 14 + 1];
    for (y, rows) in [(3, 2), (5, 7), (12, 5)] {
        let offset = 1 + (y - 3) * stride;
        let rect = Rect::new(4, y as u32, 73, rows);
        let mut surface = Surface::new(&mut bytes[offset..], rect, stride, format).unwrap();
        render_surface(image, words, &mut surface, 1).unwrap();
    }
    bytes
}

#[test]
fn gray_sampling_matches_neutral_rgba_on_clipped_strips() {
    use pocket_drivers::TexView;
    use pocket_spec::{draw_op as op, tex_format as tex};
    let mut rng = Rng(450);
    let luma = rng.bytes(128 * 16);
    let alpha = rng.bytes(128 * 16);
    let pairs: Vec<_> = luma
        .iter()
        .zip(&alpha)
        .flat_map(|(&y, &a)| [y, a])
        .collect();
    let ramp: Vec<_> = (0..=255).flat_map(|i| [i, i, i, 255]).collect();
    let table: Vec<_> = (0..=255).flat_map(|i| [i, i, i, i ^ 151]).collect();
    for (format, pixels, palette) in [
        (tex::GRAY8, &luma, None),
        (tex::GRAY_ALPHA8, &pairs, None),
        (tex::A8, &alpha, None),
        (tex::INDEXED8, &luma, Some(ramp.as_slice())),
        (tex::INDEXED8, &luma, Some(table.as_slice())),
    ] {
        let rgba: Vec<_> = (0..luma.len())
            .flat_map(|i| {
                let y = if format == tex::A8 { 255 } else { luma[i] };
                let a = match format {
                    tex::GRAY8 => 255,
                    tex::INDEXED8 => palette.unwrap()[4 * y as usize + 3],
                    _ => alpha[i],
                };
                [y, y, y, a]
            })
            .collect();
        for linear in [false, true] {
            let view = TexView {
                pixels,
                w: 128,
                h: 16,
                format,
                palette,
                linear,
            };
            let image = Image { view, glyph: false };
            let reference = Image {
                view: TexView {
                    pixels: &rgba,
                    format: tex::RGBA8,
                    palette: None,
                    ..view
                },
                glyph: false,
            };
            for tint in [0xffff_ffff, 0x80ff_ffff, 0xd482_8282, 0xae7e_2189] {
                for primitive in [
                    quad(xy(-17, 1), wh(128, 16), false, tint),
                    quad(xy(1, -2), wh(78, 23), true, tint),
                    triangle(xy(1, 1), xy(79, 6), xy(6, 22), tint),
                ] {
                    let mut words = vec![op::RECT, xy(0, 0), wh(80, 22), 0xff47_4747];
                    words.extend_from_slice(&primitive);
                    for target in [
                        PixelFormat::Gray8,
                        PixelFormat::Gray8Class,
                        PixelFormat::Rgba8888,
                    ] {
                        let expected = clipped(&reference, &words, target);
                        let actual = clipped(&image, &words, target);
                        assert!(
                            actual == expected,
                            "texture {format}, {target:?}, linear={linear}, {primitive:?}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn transformed_glyphs_keep_ink_class_without_reclassifying_other_masks() {
    use pocket_drivers::{PixelClass, TexView};
    use pocket_spec::{draw_op as op, tex_format as tex};
    let palette: Vec<_> = (0..=255).flat_map(|a| [255, 255, 255, a]).collect();
    for linear in [false, true] {
        let view = TexView {
            pixels: &[255; 16],
            w: 4,
            h: 4,
            format: tex::INDEXED8,
            palette: Some(&palette),
            linear,
        };
        let tint = 0xffaa_aaaa;
        for primitive in [
            quad(xy(0, 0), wh(4, 4), false, tint),
            quad(xy(0, 0), wh(9, 7), false, tint),
            triangle(xy(0, 0), xy(12, 1), xy(0, 10), tint),
            triangle(
                xy(-15000, -15000),
                xy(30000, -15000),
                xy(-15000, 30000),
                tint,
            ),
        ] {
            let mut words = vec![op::RECT, xy(0, 0), wh(80, 22), 0xffff_ffff];
            words.extend(primitive);
            for (glyph, class) in [(false, PixelClass::Tone), (true, PixelClass::DarkInk)] {
                let out = frame(&Image { view, glyph }, &words, PixelFormat::Gray8Class, 1);
                assert_eq!(&out[162..164], &[170, class as u8]);
            }
        }
    }
}
