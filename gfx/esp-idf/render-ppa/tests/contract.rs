//! Host-side routing, bounds, and error contracts. The device probe records calls;
//! it does not emulate PPA rendering or establish hardware pixel correctness.

use pocket_drivers::{
    DamageRect, DrawList, FontView, FrameInput, PixelFormat, Rect as Region, RenderError,
    RenderResources, Renderer, Surface, Target, TexView,
};
use pocket_render_esp_ppa::{
    damage_clips, Painter, PpaError, PpaOps, PpaRenderer, Rect, RendererConfig, SrmTransform,
};
use pocket_spec::draw_op;

struct Resources;
impl RenderResources for Resources {
    fn viewport(&self) -> (f32, f32) {
        (8.0, 6.0)
    }
    fn raster_revision(&self) -> u64 {
        0
    }
    fn texture(&self, _: i32) -> Option<TexView<'_>> {
        None
    }
    fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
        Some(FontView {
            bitmap: &[64, 128, 192, 255],
            cell_w: 2,
            cell_h: 2,
            raster_density: 1,
            glyph_count: 1,
        })
    }
}
#[derive(Default)]
struct Device {
    calls: usize,
    blends: usize,
    fail_at: Option<usize>,
    unsupported: bool,
    alignment: usize,
    rects: Vec<Rect>,
}
impl PpaOps for Device {
    fn fill_rgb565(
        &mut self,
        d: &mut [u16],
        w: u32,
        _h: u32,
        r: Rect,
        _c: u16,
    ) -> Result<(), PpaError> {
        self.calls += 1;
        self.rects.push(r);
        if self.fail_at == Some(self.calls) {
            d[r.y as usize * w as usize + r.x as usize] = 0x1234;
            return Err(PpaError::Failed);
        }
        if self.unsupported {
            return Err(PpaError::Unsupported);
        }
        Ok(())
    }
    fn blend_a8_rgb565(
        &mut self,
        _: &mut [u16],
        _: u32,
        _: u32,
        _: &[u8],
        r: Rect,
        _: [u8; 3],
        _: u8,
    ) -> Result<(), PpaError> {
        self.blends += 1;
        self.rects.push(r);
        if self.unsupported {
            return Err(PpaError::Unsupported);
        }
        Ok(())
    }
    fn srm_bgr565_to_rgb565(
        &mut self,
        _: &mut [u16],
        _: u32,
        _: u32,
        _: &[u8],
        _: u32,
        _: u32,
        _: Rect,
        _: Rect,
        _: SrmTransform,
    ) -> Result<(), PpaError> {
        Err(PpaError::Unsupported)
    }
    fn buffer_alignment(&self) -> usize {
        self.alignment
    }
}
fn config() -> RendererConfig {
    RendererConfig {
        scale: 1,
        min_fill_pixels: 1,
        min_blend_pixels: 1,
        min_srm_pixels: 1,
        // Every blend is offered to the device.
        cpu_blend_max_pixels: 0,
    }
}
fn wh(w: u32, h: u32) -> u32 {
    w | h << 16
}
fn words() -> Vec<u32> {
    vec![
        draw_op::RECT,
        0,
        wh(8, 6),
        0xff00_00ff,
        draw_op::RECT,
        wh(1, 1),
        wh(4, 3),
        0x80ff_0000,
        draw_op::GLYPH_RUN,
        1 << 16,
        0xff00_ff00,
        wh(3, 2),
        0,
    ]
}
fn bytes(pixels: &mut [u16]) -> &mut [u8] {
    unsafe { std::slice::from_raw_parts_mut(pixels.as_mut_ptr().cast(), pixels.len() * 2) }
}
/// The pure software render of `words()` into a full 8x6 RGB565 surface.
fn reference() -> Vec<u16> {
    let mut pixels = vec![0u16; 48];
    let mut s = Surface::new(
        bytes(&mut pixels),
        Region::new(0, 0, 8, 6),
        16,
        PixelFormat::Rgb565,
    )
    .unwrap();
    pocket_raster::render_surface(&Resources, &words(), &mut s, 1).unwrap();
    pixels
}
#[test]
fn rejected_operations_draw_in_software_with_reference_pixels() {
    let mut d = vec![0xffffu16; 48];
    let mut device = Device {
        unsupported: true,
        ..Default::default()
    };
    let mut painter = Painter::new(config(), 48).unwrap();
    let mut s = Surface::new(
        bytes(&mut d),
        Region::new(0, 0, 8, 6),
        16,
        PixelFormat::Rgb565,
    )
    .unwrap();
    let stats = painter
        .render(&Resources, &words(), &mut s, &mut device)
        .unwrap();
    // The opaque RECT covering the strip replaces the clear: one fill.
    assert!(
        device.calls >= 1 && device.blends >= 2,
        "every operation was offered"
    );
    assert_eq!((stats.ppa_fills, stats.ppa_blends), (0, 0));
    assert_eq!(d, reference());
}
#[test]
fn unaligned_strips_never_reach_the_device() {
    #[repr(C, align(64))]
    struct Aligned([u16; 64]);
    let mut storage = Aligned([0u16; 64]);
    let list = DrawList {
        words: words(),
        ..DrawList::new()
    };
    let mut renderer = PpaRenderer::new(
        config(),
        128,
        Device {
            alignment: 64,
            ..Default::default()
        },
    )
    .unwrap();
    // 64 aligned bytes are accepted; 96 bytes and a one-pixel offset are not.
    for (offset, rows, accelerated) in [(0usize, 4u32, true), (0, 6, false), (1, 4, false)] {
        let pixels = &mut storage.0[offset..offset + 8 * rows as usize];
        let surface = Surface::new(
            bytes(pixels),
            Region::new(0, 0, 8, rows),
            16,
            PixelFormat::Rgb565,
        )
        .unwrap();
        let mut frame = FrameInput::new(&list, &Resources, &[], Target::CpuVisible(surface));
        renderer.render(&mut frame).unwrap();
        let device = renderer.device_mut();
        assert_eq!(
            device.calls + device.blends > 0,
            accelerated,
            "offset {offset} rows {rows}"
        );
        device.calls = 0;
        device.blends = 0;
    }
}
#[test]
fn frame_damage_bounds_limit_writes_to_dirty_pixels() {
    let list = DrawList {
        words: words(),
        ..DrawList::new()
    };
    let reference = reference();
    // Rows 2..4 are dirty, delivered as two full-width records.
    let damage = [Region::new(0, 2, 8, 1), Region::new(0, 3, 8, 1)];
    for unsupported in [false, true] {
        let mut d = vec![0xffffu16; 48];
        let mut renderer = PpaRenderer::new(
            config(),
            48,
            Device {
                unsupported,
                ..Default::default()
            },
        )
        .unwrap();
        let surface = Surface::new(
            bytes(&mut d),
            Region::new(0, 0, 8, 6),
            16,
            PixelFormat::Rgb565,
        )
        .unwrap();
        let mut frame = FrameInput::new(&list, &Resources, &damage, Target::CpuVisible(surface));
        renderer.render(&mut frame).unwrap();
        let stats = renderer.stats();
        assert!(!stats.full_redraw);
        assert_eq!(
            stats.damage_bounds,
            Rect {
                x: 0,
                y: 2,
                w: 8,
                h: 2
            }
        );
        let device = renderer.device();
        assert!(device.calls > 0);
        assert!(
            device.rects.iter().all(|r| r.y >= 2 && r.y + r.h <= 4),
            "device rectangles stay inside the dirty rows: {:?}",
            device.rects
        );
        assert!(
            d[..16].iter().chain(&d[32..]).all(|&v| v == 0xffff),
            "pixels outside the damage keep their contents"
        );
        if unsupported {
            assert_eq!(d[16..32], reference[16..32]);
        }
    }
}
/// The parts of `strip` that `damage` repaints, or None for all of it.
fn parts(damage: &[Region], strip: Region, scale: u32) -> Option<Vec<DamageRect>> {
    damage_clips(damage.iter().copied(), strip, scale).map(|clips| clips.to_vec())
}
#[test]
fn damage_joins_near_records_and_keeps_covered_strips_unclipped() {
    let strip = Region::new(0, 4, 8, 2);
    assert_eq!(parts(&[], strip, 1), None);
    assert_eq!(parts(&[Region::new(0, 0, 8, 6)], strip, 1), None);
    assert_eq!(
        parts(&[Region::new(0, 4, 8, 1), Region::new(0, 5, 8, 1)], strip, 1),
        None
    );
    assert_eq!(parts(&[Region::new(0, 0, 8, 4)], strip, 1), None);
    assert_eq!(
        parts(&[Region::new(2, 5, 3, 3), Region::new(6, 4, 1, 1)], strip, 1),
        Some(vec![DamageRect::new(2, 4, 7, 6)])
    );
    // Physical damage widens to whole logical pixels at scale 2.
    assert_eq!(
        parts(&[Region::new(1, 5, 2, 1)], strip, 2),
        Some(vec![DamageRect::new(0, 2, 2, 3)])
    );
}
#[test]
fn damage_far_apart_repaints_in_parts() {
    let strip = Region::new(0, 0, 1280, 28);
    let bar = Region::new(1268, 0, 8, 28);
    let dots = Region::new(20, 4, 16, 16);
    let button = Region::new(1152, 0, 112, 28);
    // The bar beside the button repaints with it; the dots on their own.
    assert_eq!(
        parts(&[bar, dots, button], strip, 1),
        Some(vec![
            DamageRect::new(20, 4, 36, 20),
            DamageRect::new(1152, 0, 1276, 28)
        ])
    );
    // More parts than a strip repaints one by one: the cheapest pair joins.
    let columns: Vec<_> = (0..5).map(|i| Region::new(i * 200 + i * i * 20, 0, 4, 28)).collect();
    let found = parts(&columns, strip, 1).unwrap();
    assert_eq!(found.len(), 4);
    for column in &columns {
        assert!(found.iter().any(|part| part.x0 <= column.x as i32
            && part.x1 >= (column.x + column.width) as i32));
    }
}
#[test]
fn a_repaint_in_parts_equals_the_whole_and_leaves_the_rest() {
    struct Wide;
    impl RenderResources for Wide {
        fn viewport(&self) -> (f32, f32) {
            (400.0, 8.0)
        }
        fn raster_revision(&self) -> u64 {
            0
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            None
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let mut words = vec![draw_op::RECT, 0, wh(400, 8), 0xff20_4060];
    // A translucent box across both parts, and one in each.
    for (x, w, color) in [(10, 380, 0x8010_f020u32), (4, 12, 0xff00_00ff), (384, 10, 0x40ff_ffff)] {
        words.extend([draw_op::RECT, wh(x, 1), wh(w, 6), color]);
    }
    let region = Region::new(0, 0, 400, 8);
    let draw = |pixels: &mut Vec<u16>, damage: &[Region]| {
        // A device that takes no operation: every pixel comes from the rasterizer.
        let mut device = Device {
            unsupported: true,
            ..Default::default()
        };
        let mut painter = Painter::new(config(), 400 * 8).unwrap();
        let mut surface = Surface::new(bytes(pixels), region, 800, PixelFormat::Rgb565).unwrap();
        let clips = damage_clips(damage.iter().copied(), region, 1);
        painter
            .render_damage(&Wide, &words, &mut surface, clips.as_ref(), &mut device)
            .unwrap()
    };
    let mut whole = vec![0u16; 400 * 8];
    assert!(draw(&mut whole, &[]).full_redraw);
    let mut partly = vec![0xffffu16; 400 * 8];
    let stats = draw(&mut partly, &[Region::new(0, 0, 20, 8), Region::new(380, 0, 20, 8)]);
    assert_eq!((stats.damage_regions, stats.damage_pixels), (2, 320));
    assert_eq!(stats.damage_bounds, Rect { x: 0, y: 0, w: 400, h: 8 });
    for (i, (&got, &want)) in partly.iter().zip(&whole).enumerate() {
        let x = i % 400;
        let want = if !(20..380).contains(&x) { want } else { 0xffff };
        assert_eq!(got, want, "pixel {x},{}", i / 400);
    }
}
#[test]
fn supported_and_unsupported_operations_follow_the_device_contract() {
    for unsupported in [false, true] {
        let mut d = vec![0u16; 48];
        let mut device = Device {
            unsupported,
            ..Default::default()
        };
        let mut painter = Painter::new(config(), 48).unwrap();
        let mut s = Surface::new(
            bytes(&mut d),
            Region::new(0, 0, 8, 6),
            16,
            PixelFormat::Rgb565,
        )
        .unwrap();
        painter
            .render(&Resources, &words(), &mut s, &mut device)
            .unwrap();
        assert!(device.calls >= 1);
        assert!(device.blends >= 2);
        assert_eq!(painter.scratch_bytes(), 48);
    }
}
#[test]
fn failed_after_write_aborts_without_replay_or_later_operations() {
    let mut d = vec![0u16; 48];
    let mut device = Device {
        fail_at: Some(1),
        ..Default::default()
    };
    let mut painter = Painter::new(config(), 48).unwrap();
    let mut s = Surface::new(
        bytes(&mut d),
        Region::new(0, 0, 8, 6),
        16,
        PixelFormat::Rgb565,
    )
    .unwrap();
    assert_eq!(
        painter.render(&Resources, &words(), &mut s, &mut device),
        Err(RenderError::Failed)
    );
    assert_eq!(device.calls, 1);
    assert_eq!(device.blends, 0);
    assert_eq!(d[0], 0x1234);
    assert!(d[1..].iter().all(|&v| v == 0));
}
#[test]
fn malformed_tail_is_rejected_before_first_device_write() {
    let mut d = vec![0x9876u16; 48];
    let mut device = Device::default();
    let mut painter = Painter::new(config(), 48).unwrap();
    let mut ops = words();
    ops.push(draw_op::RECT);
    let mut s = Surface::new(
        bytes(&mut d),
        Region::new(0, 0, 8, 6),
        16,
        PixelFormat::Rgb565,
    )
    .unwrap();
    assert_eq!(
        painter.render(&Resources, &ops, &mut s, &mut device),
        Err(RenderError::InvalidFrame)
    );
    assert_eq!(device.calls, 0);
    assert!(d.iter().all(|&v| v == 0x9876));
}
#[test]
fn zero_budget_keeps_fill_and_falls_back_for_a8() {
    let mut d = vec![0u16; 48];
    let mut device = Device::default();
    let mut painter = Painter::new(config(), 0).unwrap();
    let mut s = Surface::new(
        bytes(&mut d),
        Region::new(0, 0, 8, 6),
        16,
        PixelFormat::Rgb565,
    )
    .unwrap();
    painter
        .render(&Resources, &words(), &mut s, &mut device)
        .unwrap();
    assert!(device.calls >= 1);
    assert_eq!(device.blends, 0);
    assert_eq!(painter.scratch_bytes(), 0);
}
#[test]
fn packed_strips_keep_mask_storage_within_the_budget() {
    let mut painter = Painter::new(config(), 16).unwrap();
    let mut device = Device::default();
    for y in (0..6).step_by(2) {
        let mut d = vec![0u16; 16];
        let mut s = Surface::new(
            bytes(&mut d),
            Region::new(0, y, 8, 2),
            16,
            PixelFormat::Rgb565,
        )
        .unwrap();
        painter
            .render(&Resources, &words(), &mut s, &mut device)
            .unwrap();
        assert!(painter.scratch_bytes() <= 16);
    }
}
#[test]
fn odd_byte_alignment_and_stride_padding_use_safe_software_path() {
    let mut aligned = [0u16; 80];
    let data = bytes(&mut aligned);
    data.fill(0x71);
    let mut painter = Painter::new(config(), 48).unwrap();
    let mut device = Device::default();
    {
        let mut s = Surface::new(
            &mut data[1..],
            Region::new(1, 1, 4, 3),
            11,
            PixelFormat::Rgb565,
        )
        .unwrap();
        painter
            .render(&Resources, &words(), &mut s, &mut device)
            .unwrap();
    }
    assert_eq!(device.calls, 0);
    assert_eq!(device.blends, 0);
    assert_eq!(data[0], 0x71);
    for y in 0..3 {
        for x in 8..11 {
            assert_eq!(data[1 + y * 11 + x], 0x71);
        }
    }
}
#[test]
fn renderer_contract_is_immediate_rgb565_and_rejects_other_formats() {
    let mut renderer = PpaRenderer::new(config(), 48, Device::default()).unwrap();
    let d = renderer.descriptor();
    assert_eq!(d.formats(), &[PixelFormat::Rgb565]);
    assert_eq!(
        d.synchronization(),
        pocket_drivers::Synchronization::Immediate
    );
    assert!(!d.zero_copy());
    let list = DrawList {
        words: words(),
        ..DrawList::new()
    };
    let mut pixels = [0u8; 192];
    let surface = Surface::new(
        &mut pixels,
        Region::new(0, 0, 8, 6),
        32,
        PixelFormat::Rgba8888,
    )
    .unwrap();
    let mut f = FrameInput::new(&list, &Resources, &[], Target::CpuVisible(surface));
    assert_eq!(renderer.render(&mut f), Err(RenderError::Unsupported));
}
#[test]
fn operation_resource_cache_rejects_missing_words_without_panicking() {
    for words in [&[][..], &[draw_op::TEX_QUAD][..]] {
        let op = pocket_render::Operation {
            opcode: draw_op::TEX_QUAD,
            words,
            clip: DamageRect::new(0, 0, 8, 6),
        };
        assert!(pocket_raster::OperationResources::new(&Resources, &op, 1).is_err());
    }
}
#[test]
fn texture_revision_invalidates_classification_without_global_revision_change() {
    struct Dynamic {
        red: std::cell::Cell<bool>,
        white_pal: [u8; 1024],
        red_pal: [u8; 1024],
    }
    impl RenderResources for Dynamic {
        fn viewport(&self) -> (f32, f32) {
            (8.0, 6.0)
        }
        fn raster_revision(&self) -> u64 {
            0
        }
        fn texture_revision(&self, _: i32) -> Option<u64> {
            Some(self.red.get() as u64)
        }
        fn texture(&self, handle: i32) -> Option<TexView<'_>> {
            match handle {
                0 => Some(TexView {
                    pixels: if self.red.get() {
                        &[255, 0, 0, 255]
                    } else {
                        &[255, 255, 255, 255]
                    },
                    w: 1,
                    h: 1,
                    format: pocket_spec::tex_format::RGBA8,
                    palette: None,
                    linear: false,
                }),
                1 => Some(TexView {
                    pixels: &[255],
                    w: 1,
                    h: 1,
                    format: pocket_spec::tex_format::INDEXED8,
                    palette: Some(if self.red.get() {
                        &self.red_pal
                    } else {
                        &self.white_pal
                    }),
                    linear: false,
                }),
                _ => None,
            }
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let mut white_pal = [0u8; 1024];
    let mut red_pal = [0u8; 1024];
    for i in 0..256 {
        white_pal[i * 4..i * 4 + 4].copy_from_slice(&[255, 255, 255, i as u8]);
        red_pal[i * 4..i * 4 + 4].copy_from_slice(&[255, 0, 0, i as u8]);
    }
    let resources = Dynamic {
        red: std::cell::Cell::new(false),
        white_pal,
        red_pal,
    };
    let mut painter = Painter::new(config(), 48).unwrap();
    let mut device = Device::default();
    for handle in [0u32, 1u32] {
        let ops = [
            draw_op::TEX_QUAD,
            handle,
            0,
            wh(8, 6),
            0,
            0,
            1f32.to_bits(),
            1f32.to_bits(),
            0xffff_ffff,
        ];
        for red in [false, true] {
            resources.red.set(red);
            let mut d = vec![0u16; 48];
            let mut s = Surface::new(
                bytes(&mut d),
                Region::new(0, 0, 8, 6),
                16,
                PixelFormat::Rgb565,
            )
            .unwrap();
            let before = device.blends;
            painter
                .render(&resources, &ops, &mut s, &mut device)
                .unwrap();
            if red {
                assert_eq!(
                    device.blends, before,
                    "color texture handle={handle} must leave the alpha-only path"
                );
            } else {
                assert!(
                    device.blends > before,
                    "white texture handle={handle} uses the alpha-only path"
                );
            }
        }
    }
}
#[test]
fn malformed_external_texture_and_font_return_error() {
    struct Broken;
    impl RenderResources for Broken {
        fn viewport(&self) -> (f32, f32) {
            (8., 6.)
        }
        fn raster_revision(&self) -> u64 {
            0
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            Some(TexView {
                pixels: &[],
                w: 0,
                h: 1,
                format: pocket_spec::tex_format::RGBA8,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            Some(FontView {
                bitmap: &[],
                cell_w: 2,
                cell_h: 2,
                raster_density: 0,
                glyph_count: 1,
            })
        }
    }
    for ops in [
        vec![
            draw_op::TEX_QUAD,
            0,
            0,
            wh(1, 1),
            0,
            0,
            1f32.to_bits(),
            1f32.to_bits(),
            0xffff_ffff,
        ],
        vec![draw_op::GLYPH_RUN, 1 << 16, 0xffff_ffff, 0, 0],
    ] {
        let mut d = vec![0u16; 48];
        let mut s = Surface::new(
            bytes(&mut d),
            Region::new(0, 0, 8, 6),
            16,
            PixelFormat::Rgb565,
        )
        .unwrap();
        let mut painter = Painter::new(config(), 48).unwrap();
        assert_eq!(
            painter.render(&Broken, &ops, &mut s, &mut Device::default()),
            Err(RenderError::InvalidFrame)
        );
    }
}

#[test]
fn unscaled_bgr565_copies_match_the_software_raster_at_every_alignment() {
    // A 16x4 texture whose texels all differ, at each byte offset of a
    // buffer: the copy takes its two-texel words at offsets 0 and 2 and the
    // single texels at 1 and 3.
    struct Offset(Vec<u8>, usize);
    impl RenderResources for Offset {
        fn viewport(&self) -> (f32, f32) {
            (16.0, 4.0)
        }
        fn raster_revision(&self) -> u64 {
            0
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            Some(TexView {
                pixels: &self.0[self.1..self.1 + 16 * 4 * 2],
                w: 16,
                h: 4,
                format: pocket_spec::tex_format::BGR565,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let xy = |x: i16, y: i16| x as u16 as u32 | (y as u16 as u32) << 16;
    for offset in 0..4 {
        let mut storage = vec![0u8; 16 * 4 * 2 + 8];
        for (index, texel) in storage[offset..offset + 16 * 4 * 2]
            .chunks_exact_mut(2)
            .enumerate()
        {
            let value = (index as u16).wrapping_mul(0x9e37) ^ 0x5a5a;
            texel.copy_from_slice(&value.to_le_bytes());
        }
        let resources = Offset(storage, offset);
        // The quad at x = -3..3 leaves 13 to 16 columns on the surface and
        // starts the source row at an odd or an even texel.
        for x in -3i16..=3 {
            let ops = [
                draw_op::TEX_QUAD,
                0,
                xy(x, 0),
                wh(16, 4),
                0,
                0,
                1f32.to_bits(),
                1f32.to_bits(),
                0xffff_ffff,
            ];
            let mut expected = vec![0u16; 64];
            let mut s = Surface::new(
                bytes(&mut expected),
                Region::new(0, 0, 16, 4),
                32,
                PixelFormat::Rgb565,
            )
            .unwrap();
            pocket_raster::render_surface(&resources, &ops, &mut s, 1).unwrap();
            let mut actual = vec![0u16; 64];
            let mut s = Surface::new(
                bytes(&mut actual),
                Region::new(0, 0, 16, 4),
                32,
                PixelFormat::Rgb565,
            )
            .unwrap();
            let mut device = Device::default();
            Painter::new(config(), 64)
                .unwrap()
                .render(&resources, &ops, &mut s, &mut device)
                .unwrap();
            assert_eq!(actual, expected, "byte offset {offset}, quad at x {x}");
        }
    }
}

#[test]
fn unscaled_rgb565_copies_match_the_software_raster_at_every_alignment() {
    struct Offset(Vec<u8>, usize);
    impl RenderResources for Offset {
        fn viewport(&self) -> (f32, f32) {
            (16.0, 4.0)
        }
        fn raster_revision(&self) -> u64 {
            0
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            Some(TexView {
                pixels: &self.0[self.1..self.1 + 16 * 4 * 2],
                w: 16,
                h: 4,
                format: pocket_spec::tex_format::RGB565,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let xy = |x: i16, y: i16| x as u16 as u32 | (y as u16 as u32) << 16;
    for offset in 0..4 {
        let mut storage = vec![0u8; 16 * 4 * 2 + 8];
        for (index, texel) in storage[offset..offset + 16 * 4 * 2]
            .chunks_exact_mut(2)
            .enumerate()
        {
            let value = (index as u16).wrapping_mul(0x9e37) ^ 0x5a5a;
            texel.copy_from_slice(&value.to_le_bytes());
        }
        let resources = Offset(storage, offset);
        for x in -3i16..=3 {
            let ops = [
                draw_op::TEX_QUAD,
                0,
                xy(x, 0),
                wh(16, 4),
                0,
                0,
                1f32.to_bits(),
                1f32.to_bits(),
                0xffff_ffff,
            ];
            let mut expected = vec![0u16; 64];
            let mut s = Surface::new(
                bytes(&mut expected),
                Region::new(0, 0, 16, 4),
                32,
                PixelFormat::Rgb565,
            )
            .unwrap();
            pocket_raster::render_surface(&resources, &ops, &mut s, 1).unwrap();
            let mut actual = vec![0u16; 64];
            let mut s = Surface::new(
                bytes(&mut actual),
                Region::new(0, 0, 16, 4),
                32,
                PixelFormat::Rgb565,
            )
            .unwrap();
            let mut device = Device::default();
            Painter::new(config(), 64)
                .unwrap()
                .render(&resources, &ops, &mut s, &mut device)
                .unwrap();
            assert_eq!(actual, expected, "rgb565 byte offset {offset}, quad at x {x}");
        }
    }
}

#[test]
fn mirrored_rgb565_dispatches_to_srm_rgb565() {
    #[derive(Default)]
    struct SrmProbe {
        bgr_calls: usize,
        rgb_calls: usize,
    }
    impl PpaOps for SrmProbe {
        fn fill_rgb565(&mut self, _: &mut [u16], _: u32, _: u32, _: Rect, _: u16) -> Result<(), PpaError> {
            Err(PpaError::Unsupported)
        }
        fn blend_a8_rgb565(&mut self, _: &mut [u16], _: u32, _: u32, _: &[u8], _: Rect, _: [u8; 3], _: u8) -> Result<(), PpaError> {
            Err(PpaError::Unsupported)
        }
        fn srm_bgr565_to_rgb565(
            &mut self, _: &mut [u16], _: u32, _: u32, _: &[u8], _: u32, _: u32, _: Rect, _: Rect, _: SrmTransform,
        ) -> Result<(), PpaError> {
            self.bgr_calls += 1;
            Ok(())
        }
        fn srm_rgb565_to_rgb565(
            &mut self, _: &mut [u16], _: u32, _: u32, _: &[u8], _: u32, _: u32, _: Rect, _: Rect, t: SrmTransform,
        ) -> Result<(), PpaError> {
            assert!(t.mirror_x);
            self.rgb_calls += 1;
            Ok(())
        }
    }
    struct Tex(Vec<u8>);
    impl RenderResources for Tex {
        fn viewport(&self) -> (f32, f32) { (8.0, 4.0) }
        fn raster_revision(&self) -> u64 { 0 }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            Some(TexView {
                pixels: &self.0,
                w: 8,
                h: 4,
                format: pocket_spec::tex_format::RGB565,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> { None }
    }
    let resources = Tex(vec![0u8; 8 * 4 * 2]);
    let ops = [
        draw_op::TEX_QUAD,
        0,
        0,
        wh(8, 4),
        1f32.to_bits(),
        0,
        0,
        1f32.to_bits(),
        0xffff_ffff,
    ];
    let mut pixels = vec![0u16; 32];
    let mut s = Surface::new(bytes(&mut pixels), Region::new(0, 0, 8, 4), 16, PixelFormat::Rgb565).unwrap();
    let mut probe = SrmProbe::default();
    let stats = Painter::new(config(), 64)
        .unwrap()
        .render(&resources, &ops, &mut s, &mut probe)
        .unwrap();
    assert_eq!((probe.bgr_calls, probe.rgb_calls, stats.ppa_srm), (0, 1, 1));
}
