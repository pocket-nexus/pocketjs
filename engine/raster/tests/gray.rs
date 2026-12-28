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
