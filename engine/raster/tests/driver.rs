use pocket_render::{DrawOps, Operation};
use pocket_drivers::{
    DamageRect, DeviceTarget, DrawList, FontView, FrameInput, PixelFormat, Rect, RenderError,
    RenderResources, Renderer, Surface, Synchronization, Target, TargetOwnership, TexView,
};
use pocket_raster::{render_operation, render_surface, render_surface_regions, RasterRenderer};
use pocket_spec::{draw_op, tex_format};

struct Resources {
    width: f32,
    height: f32,
}
impl Resources {
    fn fixture() -> Self {
        Self {
            width: 8.0,
            height: 6.0,
        }
    }
}
impl RenderResources for Resources {
    fn viewport(&self) -> (f32, f32) {
        (self.width, self.height)
    }
    fn raster_revision(&self) -> u64 {
        0
    }
    fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        (handle == 0 || handle == 1).then_some(TexView {
            pixels: &[
                255, 0, 0, 255, 0, 255, 0, 192, 0, 0, 255, 128, 255, 255, 255, 64,
            ],
            w: 2,
            h: 2,
            format: tex_format::RGBA8,
            palette: None,
            linear: handle == 0,
        })
    }
    fn font_atlas(&self, slot: u8) -> Option<FontView<'_>> {
        (slot == 0).then_some(FontView {
            bitmap: &[0, 90, 180, 255],
            cell_w: 2,
            cell_h: 2,
            raster_density: 1,
            glyph_count: 1,
        })
    }
}

fn xy(x: i16, y: i16) -> u32 {
    x as u16 as u32 | ((y as u16 as u32) << 16)
}
fn wh(w: u16, h: u16) -> u32 {
    w as u32 | ((h as u32) << 16)
}

fn words() -> Vec<u32> {
    vec![
        draw_op::RECT,
        xy(0, 0),
        wh(8, 6),
        0xff30_2010,
        draw_op::SCISSOR,
        xy(1, 1),
        wh(6, 4),
        draw_op::GRAD_RECT,
        xy(0, 0),
        wh(8, 6),
        0x8000_00ff,
        0xc000_ff00,
        pocket_spec::GradDir::ToRight as u32,
        draw_op::TRI,
        xy(1, 1),
        xy(7, 2),
        xy(2, 5),
        0xff00_00ff,
        0xff00_ff00,
        0xffff_0000,
        draw_op::TEX_QUAD,
        0,
        xy(2, 1),
        wh(4, 4),
        0,
        0,
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xd0ff_ffff,
        draw_op::TEX_TRI,
        1,
        xy(0, 0),
        0,
        0,
        xy(5, 0),
        1.0f32.to_bits(),
        0,
        xy(0, 5),
        0,
        1.0f32.to_bits(),
        0x80ff_ffff,
        draw_op::GLYPH_RUN,
        1 << 16,
        0xffff_ffff,
        xy(3, 3),
        0,
        draw_op::SCISSOR_POP,
        draw_op::TEXT_RUN,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
    ]
}

fn full_render(resources: &Resources, words: &[u32], format: PixelFormat, scale: u32) -> Vec<u8> {
    let pixels = resources.width as usize * resources.height as usize * (scale * scale) as usize;
    match format {
        PixelFormat::Rgba8888 => {
            let mut result = vec![0; pixels * 4];
            pocket_raster::render_scaled(resources, words, &mut result, scale);
            result
        }
        PixelFormat::Argb8888 => {
            let mut result = vec![0; pixels * 4];
            pocket_raster::render_scaled_argb(resources, words, &mut result, scale);
            result
        }
        PixelFormat::Rgb565 => {
            let mut result = vec![0u16; pixels];
            pocket_raster::render_scaled_rgb565(resources, words, &mut result, scale);
            result
                .iter()
                .flat_map(|pixel| pixel.to_le_bytes())
                .collect()
        }
        _ => unreachable!(),
    }
}

#[test]
fn descriptor_and_configuration_advertise_only_implemented_targets() {
    assert!(RasterRenderer::new(0).is_err());
    assert!(RasterRenderer::new(5).is_err());
    let renderer = RasterRenderer::new(2).unwrap();
    assert_eq!(renderer.scale(), 2);
    let descriptor = renderer.descriptor();
    assert_eq!(
        descriptor.formats(),
        &[
            PixelFormat::Rgba8888,
            PixelFormat::Argb8888,
            PixelFormat::Rgb565
        ]
    );
    assert_eq!(descriptor.target_ownership(), TargetOwnership::CpuVisible);
    assert_eq!(descriptor.synchronization(), Synchronization::Immediate);
    assert_eq!(
        descriptor.draw_list_version(),
        pocket_spec::DRAW_LIST_VERSION
    );
    assert!(!descriptor.zero_copy());
}

#[test]
fn strided_unaligned_acquired_regions_match_full_render_in_every_format() {
    let resources = Resources::fixture();
    let mut list = DrawList::new();
    list.words = words();
    for format in [
        PixelFormat::Rgba8888,
        PixelFormat::Argb8888,
        PixelFormat::Rgb565,
    ] {
        for scale in [1, 2, 3, 4] {
            let width = 8 * scale;
            let height = 6 * scale;
            // Include sub-logical-pixel origins at scale 2.
            let region = Rect::new(1, 3, width - 2, height - 4);
            let bpp = format.bits_per_pixel() / 8;
            let stride = region.width as usize * bpp + 5;
            let needed = (region.height as usize - 1) * stride + region.width as usize * bpp;
            let mut storage = vec![0x79; needed + 2];
            let expected = full_render(&resources, &list.words, format, scale);
            {
                // Offset by one byte; RGB565 cannot assume u16 alignment.
                let surface =
                    Surface::new(&mut storage[1..needed + 1], region, stride, format).unwrap();
                let mut frame =
                    FrameInput::new(&list, &resources, &[], Target::CpuVisible(surface));
                let mut renderer = RasterRenderer::new(scale).unwrap();
                renderer.render(&mut frame).unwrap();
                renderer.wait(&()).unwrap();
                renderer.retire(());
            }
            let mut acquired = vec![false; storage.len()];
            for row in 0..region.height as usize {
                let actual = 1 + row * stride;
                let source = ((row + region.y as usize) * width as usize + region.x as usize) * bpp;
                let row_bytes = region.width as usize * bpp;
                assert_eq!(
                    &storage[actual..actual + row_bytes],
                    &expected[source..source + row_bytes],
                    "format {format:?}, scale {scale}, row {row}"
                );
                acquired[actual..actual + row_bytes].fill(true);
            }
            for (index, &byte) in storage.iter().enumerate() {
                if !acquired[index] {
                    assert_eq!(byte, 0x79, "padding/guard changed at {index}");
                }
            }
        }
    }
}

#[test]
fn damage_rectangles_redraw_only_their_pixels_in_every_format() {
    let resources = Resources::fixture();
    let mut list = DrawList::new();
    list.words = words();
    for format in [
        PixelFormat::Rgba8888,
        PixelFormat::Argb8888,
        PixelFormat::Rgb565,
    ] {
        for scale in [1, 2, 3] {
            let width = 8 * scale;
            let height = 6 * scale;
            let region = Rect::new(1, 1, width - 2, height - 2);
            let bpp = format.bits_per_pixel() / 8;
            // An odd stride: RGB565 rows cannot assume u16 alignment.
            let stride = region.width as usize * bpp + 3;
            let needed = (region.height as usize - 1) * stride + region.width as usize * bpp;
            let expected = full_render(&resources, &list.words, format, scale);
            let render = |damage: &[Rect]| {
                let mut storage = vec![0x79; needed + 2];
                let surface =
                    Surface::new(&mut storage[1..needed + 1], region, stride, format).unwrap();
                let mut frame =
                    FrameInput::new(&list, &resources, damage, Target::CpuVisible(surface));
                let mut renderer = RasterRenderer::new(scale).unwrap();
                renderer.render(&mut frame).unwrap();
                renderer.wait(&()).unwrap();
                renderer.retire(());
                storage
            };
            // Sentinel bytes everywhere except region pixels under `damage`.
            let wanted = |damage: &[Rect]| {
                let mut storage = vec![0x79; needed + 2];
                for y in region.y..region.y + region.height {
                    for x in region.x..region.x + region.width {
                        if !damage.iter().any(|r| {
                            (r.x..r.x + r.width).contains(&x) && (r.y..r.y + r.height).contains(&y)
                        }) {
                            continue;
                        }
                        let at =
                            1 + (y - region.y) as usize * stride + (x - region.x) as usize * bpp;
                        let source = (y * width + x) as usize * bpp;
                        storage[at..at + bpp].copy_from_slice(&expected[source..source + bpp]);
                    }
                }
                storage
            };
            let whole = [region];
            // Sub-logical-pixel origins, one rectangle crossing the region's
            // edge, and one outside the viewport.
            let damage = [
                Rect::new(3, 4, 5, 3),
                Rect::new(0, 0, 3, 3),
                Rect::new(width, 0, 1, 1),
            ];
            assert_eq!(render(&[]), wanted(&whole), "{format:?} x{scale} empty");
            assert_eq!(render(&whole), wanted(&whole), "{format:?} x{scale} whole");
            assert_eq!(
                render(&damage),
                wanted(&damage),
                "{format:?} x{scale} damage"
            );
        }
    }
}

struct NearestImage<'a> {
    viewport: (u32, u32),
    image: TexView<'a>,
}

impl RenderResources for NearestImage<'_> {
    fn viewport(&self) -> (f32, f32) {
        (self.viewport.0 as f32, self.viewport.1 as f32)
    }
    fn raster_revision(&self) -> u64 {
        0
    }
    fn texture(&self, _: i32) -> Option<TexView<'_>> {
        Some(self.image)
    }
    fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
        None
    }
}

#[test]
fn wide_nearest_rows_match_independent_narrow_clips() {
    let mut data = [0u8; 1 + 133 * 4 * 4];
    for (i, p) in data[1..].chunks_exact_mut(4).enumerate() {
        let alpha = if i < 133 { 255 } else { [0, 128, 255][i % 3] };
        p.copy_from_slice(&[i as u8, (i * 13) as u8, (i * 23) as u8, alpha]);
    }
    let res = NearestImage {
        viewport: (133, 8),
        image: TexView {
            pixels: &data[1..],
            w: 133,
            h: 4,
            format: tex_format::RGBA8,
            palette: None,
            linear: false,
        },
    };
    for format in [
        PixelFormat::Rgba8888,
        PixelFormat::Argb8888,
        PixelFormat::Rgb565,
    ] {
        let bpp = format.bits_per_pixel() / 8;
        let stride = 130 * bpp + 3;
        let region = Rect::new(3, 0, 130, 8);
        for (u0, u1) in [(0.0f32, 1.0f32), (1.0, 0.0), (0.0, 0.5), (0.1, 1.1)] {
            let words = [
                draw_op::TEX_QUAD,
                0,
                0,
                wh(133, 8),
                u0.to_bits(),
                0,
                u1.to_bits(),
                1.0f32.to_bits(),
                u32::MAX,
            ];
            let mut wide = vec![0x7b; 1 + 7 * stride + 130 * bpp];
            let mut narrow = wide.clone();
            let draw = |bytes: &mut [u8], rects: &[Rect]| {
                let mut surface = Surface::new(&mut bytes[1..], region, stride, format).unwrap();
                render_surface_regions(&res, &words, &mut surface, 1, rects).unwrap();
            };
            let pieces = [
                Rect::new(3, 0, 64, 8),
                Rect::new(67, 0, 64, 8),
                Rect::new(131, 0, 2, 8),
            ];
            draw(&mut wide, &pieces);
            // Separate submissions keep the reference clips from being merged.
            for piece in pieces {
                draw(&mut narrow, &[piece]);
            }
            assert_eq!(wide, narrow, "{format:?} u={u0}..{u1}");
        }
    }
}

#[test]
fn nearest_triangle_alignment_preserves_rgb565_samples_and_blending() {
    #[repr(align(4))]
    struct Aligned<const N: usize>([u8; N]);
    let one = 1.0f32.to_bits();
    for format in [
        tex_format::RGBA8,
        tex_format::ABGR4444,
        tex_format::BGR565,
        tex_format::RGB565,
    ] {
        for tint in [u32::MAX, 0x80ff_ffff] {
            let words = [
                draw_op::TEX_TRI,
                0,
                0,
                0,
                0,
                xy(5, 0),
                one,
                0,
                xy(0, 5),
                0,
                one,
                tint,
            ];
            let draw = |src_offset: usize, dst_offset: usize, padding: usize| {
                let mut data = Aligned([0; 17]);
                data.0[src_offset..][..16].copy_from_slice(&[
                    255, 0, 0, 255, 0, 255, 0, 192, 0, 0, 255, 128, 255, 255, 255, 64,
                ]);
                let res = NearestImage {
                    viewport: (6, 6),
                    image: TexView {
                        pixels: &data.0[src_offset..][..16],
                        w: 2,
                        h: 2,
                        format,
                        palette: None,
                        linear: false,
                    },
                };
                let mut buffer = Aligned([0xa5; 80]);
                let stride = 12 + padding;
                let mut surface = Surface::new(
                    &mut buffer.0[dst_offset..],
                    Rect::new(0, 0, 6, 6),
                    stride,
                    PixelFormat::Rgb565,
                )
                .unwrap();
                render_surface(&res, &words, &mut surface, 1).unwrap();
                let mut result = [0; 72];
                for (i, row) in result.chunks_exact_mut(12).enumerate() {
                    row.copy_from_slice(&buffer.0[dst_offset + i * stride..][..12]);
                }
                result
            };
            let expected = draw(0, 0, 0);
            for (src, dst, pad) in [(1, 0, 0), (0, 1, 0), (1, 1, 1)] {
                assert_eq!(
                    draw(src, dst, pad),
                    expected,
                    "format={format} tint={tint:x} src={src} dst={dst} pad={pad}"
                );
            }
        }
    }
}

#[test]
fn nearest_triangle_damage_keeps_full_frame_texels() {
    #[repr(align(4))]
    struct Aligned<const N: usize>([u8; N]);
    let texels = Aligned([0, 248, 0, 248, 31, 0, 31, 0]);
    let one = 1.0f32.to_bits();
    let words = [
        draw_op::TEX_TRI,
        0,
        0,
        0,
        0,
        xy(3, 0),
        one,
        0,
        xy(0, 3),
        0,
        one,
        u32::MAX,
    ];
    let a = Rect::new(0, 0, 1, 3);
    let b = Rect::new(0, 0, 2, 1);
    for width in [4, 65536] {
        let res = NearestImage {
            viewport: (width, 4),
            image: TexView {
                pixels: &texels.0,
                w: 2,
                h: 2,
                format: tex_format::RGB565,
                palette: None,
                linear: false,
            },
        };
        let draw = |regions: &[Rect]| {
            let mut buffer = Aligned([0x5a; 32]);
            let mut surface =
                Surface::new(&mut buffer.0, Rect::new(0, 0, 4, 4), 8, PixelFormat::Rgb565).unwrap();
            if regions.is_empty() {
                render_surface(&res, &words, &mut surface, 1).unwrap();
            } else {
                render_surface_regions(&res, &words, &mut surface, 1, regions).unwrap();
            }
            buffer.0
        };
        let full = draw(&[]);
        for regions in [[a, b], [b, a], [b, Rect::new(0, 1, 1, 2)]] {
            let actual = draw(&regions);
            for i in 0..16 {
                let expected = if matches!(i, 0 | 1 | 4 | 8) {
                    &full[2 * i..2 * i + 2]
                } else {
                    &[0x5a; 2][..]
                };
                assert_eq!(
                    &actual[2 * i..2 * i + 2],
                    expected,
                    "width={width} pixel={i}"
                );
            }
        }
    }
}

#[test]
fn single_pixel_strips_reassemble_full_frame_without_a_staging_buffer() {
    let resources = Resources::fixture();
    let words = words();
    for format in [
        PixelFormat::Rgba8888,
        PixelFormat::Argb8888,
        PixelFormat::Rgb565,
    ] {
        let bpp = format.bits_per_pixel() / 8;
        let mut output = Vec::new();
        for y in 0..6 {
            let mut row = vec![0; 8 * bpp];
            let mut surface =
                Surface::new(&mut row, Rect::new(0, y, 8, 1), 8 * bpp, format).unwrap();
            render_surface(&resources, &words, &mut surface, 1).unwrap();
            output.extend_from_slice(&row);
        }
        assert_eq!(output, full_render(&resources, &words, format, 1));
    }
}

#[test]
fn per_operation_fallback_preserves_destination_and_inherited_clip() {
    let resources = Resources::fixture();
    let words = words();
    let mut pixels = vec![0; 8 * 6 * 4];
    let mut surface = Surface::new(
        &mut pixels,
        Rect::new(0, 0, 8, 6),
        32,
        PixelFormat::Rgba8888,
    )
    .unwrap();
    render_surface(&resources, &[], &mut surface, 1).unwrap();
    for operation in DrawOps::new(&words, DamageRect::new(0, 0, 8, 6)) {
        render_operation(&resources, &operation.unwrap(), &mut surface, 1).unwrap();
    }
    assert_eq!(
        pixels,
        full_render(&resources, &words, PixelFormat::Rgba8888, 1)
    );

    let op_words = [draw_op::RECT, xy(0, 0), wh(8, 6), 0xff00_00ff];
    let operation = Operation {
        opcode: draw_op::RECT,
        words: &op_words,
        clip: DamageRect::new(2, 1, 4, 3),
    };
    let mut pixels = vec![0x61; 8 * 6 * 4];
    let mut surface = Surface::new(
        &mut pixels,
        Rect::new(0, 0, 8, 6),
        32,
        PixelFormat::Rgba8888,
    )
    .unwrap();
    render_operation(&resources, &operation, &mut surface, 1).unwrap();
    for y in 0..6 {
        for x in 0..8 {
            let start = (y * 8 + x) * 4;
            let expected = if (2..4).contains(&x) && (1..3).contains(&y) {
                [255, 0, 0, 255]
            } else {
                [0x61; 4]
            };
            assert_eq!(pixels[start..start + 4], expected);
        }
    }
}

#[test]
fn unsupported_and_invalid_targets_are_rejected_before_writes() {
    let resources = Resources::fixture();
    let list = DrawList::new();
    let device = DeviceTarget::new(1, Rect::new(0, 0, 8, 6), PixelFormat::Rgb565);
    let mut frame = FrameInput::new(&list, &resources, &[], Target::DeviceOwned(device));
    assert_eq!(
        RasterRenderer::new(1).unwrap().render(&mut frame),
        Err(RenderError::Unsupported)
    );

    let mut pixels = [0x37; 64];
    let mut surface =
        Surface::new(&mut pixels, Rect::new(0, 0, 8, 6), 8, PixelFormat::Gray8).unwrap();
    assert_eq!(
        render_surface(&resources, &[], &mut surface, 1),
        Err(RenderError::Unsupported)
    );
    assert_eq!(
        render_surface_regions(&resources, &[], &mut surface, 1, &[Rect::new(0, 0, 8, 6)]),
        Err(RenderError::Unsupported)
    );
    assert!(pixels.iter().all(|&byte| byte == 0x37));

    let mut surface =
        Surface::new(&mut pixels, Rect::new(7, 5, 2, 1), 4, PixelFormat::Rgb565).unwrap();
    assert_eq!(
        render_surface(&resources, &[], &mut surface, 1),
        Err(RenderError::InvalidFrame)
    );
    assert_eq!(
        render_surface_regions(&resources, &[], &mut surface, 1, &[Rect::new(7, 5, 1, 1)]),
        Err(RenderError::InvalidFrame)
    );
    assert!(pixels.iter().all(|&byte| byte == 0x37));

    for width in [f32::NAN, f32::INFINITY, 0.0, 65_536.0] {
        let invalid = Resources {
            width,
            height: 65_536.0,
        };
        let mut surface =
            Surface::new(&mut pixels, Rect::new(0, 0, 1, 1), 2, PixelFormat::Rgb565).unwrap();
        assert_eq!(
            render_surface(&invalid, &[], &mut surface, 1),
            Err(RenderError::InvalidFrame)
        );
    }
}

#[test]
fn malformed_and_forged_operation_records_return_errors() {
    let resources = Resources::fixture();
    let clip = DamageRect::new(0, 0, 8, 6);
    let mut pixels = [0u8; 8 * 6 * 2];
    let mut surface =
        Surface::new(&mut pixels, Rect::new(0, 0, 8, 6), 16, PixelFormat::Rgb565).unwrap();
    for words in [
        vec![u32::MAX],
        vec![draw_op::RECT],
        vec![draw_op::SCISSOR_POP],
        vec![draw_op::SCISSOR, xy(0, 0), wh(1, 1)],
    ] {
        assert_eq!(
            render_surface(&resources, &words, &mut surface, 1),
            Err(RenderError::InvalidFrame)
        );
    }
    let rect = [draw_op::RECT, xy(0, 0), wh(1, 1), 0xff00_00ff];
    let wrong_opcode = Operation {
        opcode: draw_op::TRI,
        words: &rect,
        clip,
    };
    assert_eq!(
        render_operation(&resources, &wrong_opcode, &mut surface, 1),
        Err(RenderError::InvalidFrame)
    );
    let extra_words = [rect, rect].concat();
    let not_one_record = Operation {
        opcode: draw_op::RECT,
        words: &extra_words,
        clip,
    };
    assert_eq!(
        render_operation(&resources, &not_one_record, &mut surface, 1),
        Err(RenderError::InvalidFrame)
    );
}

struct Views {
    texture: Option<TexView<'static>>,
    font: Option<FontView<'static>>,
}

impl RenderResources for Views {
    fn viewport(&self) -> (f32, f32) {
        (8.0, 6.0)
    }
    fn raster_revision(&self) -> u64 {
        0
    }
    fn texture(&self, _: i32) -> Option<TexView<'_>> {
        self.texture
    }
    fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
        self.font
    }
}

fn quad_words() -> [u32; 9] {
    [
        draw_op::TEX_QUAD,
        0,
        0,
        wh(2, 2),
        0,
        0,
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        u32::MAX,
    ]
}

#[test]
fn scaled_bgr565_matches_unaligned_sampling_in_a_clipped_rgb565_surface() {
    #[repr(align(2))]
    struct Aligned<const N: usize>([u8; N]);
    static PIXELS: Aligned<8> = Aligned([0x1f, 0, 0xe0, 7, 0, 0xf8, 0xaa, 0x55]);
    let resources = Views {
        texture: Some(TexView {
            pixels: &PIXELS.0,
            w: 2,
            h: 2,
            format: tex_format::BGR565,
            palette: None,
            linear: false,
        }),
        font: None,
    };
    let mut quad = quad_words();
    quad[3] = wh(8, 6);
    let region = Rect::new(1, 1, 6, 4);
    let draw = |pixels: &mut [u8]| {
        let mut surface = Surface::new(pixels, region, 16, PixelFormat::Rgb565).unwrap();
        render_surface(&resources, &quad, &mut surface, 1).unwrap();
    };
    let mut aligned = Aligned([0x79; 64]);
    let mut unaligned = Aligned([0x79; 65]);
    draw(&mut aligned.0);
    draw(&mut unaligned.0[1..]);
    assert_eq!(aligned.0, unaligned.0[1..]);
    assert_eq!(&aligned.0[..2], &0xf800u16.to_le_bytes());
    assert_eq!(&aligned.0[6..8], &0x07e0u16.to_le_bytes());
    assert_eq!(&aligned.0[32..34], &0x001fu16.to_le_bytes());
    assert_eq!(&aligned.0[12..16], &[0x79; 4]);
}

#[test]
fn scaled_and_unscaled_rgb565_match_unaligned_sampling_in_clipped_surfaces() {
    #[repr(align(2))]
    struct Aligned<const N: usize>([u8; N]);
    // LE RGB565: red (0xf800), green (0x07e0), blue (0x001f), mixed (0x55aa)
    static PIXELS: Aligned<8> = Aligned([0, 0xf8, 0xe0, 7, 0x1f, 0, 0xaa, 0x55]);
    let resources = Views {
        texture: Some(TexView {
            pixels: &PIXELS.0,
            w: 2,
            h: 2,
            format: tex_format::RGB565,
            palette: None,
            linear: false,
        }),
        font: None,
    };
    let mut quad = quad_words();
    quad[3] = wh(8, 6);
    let region = Rect::new(1, 1, 6, 4);
    let draw = |words: &[u32], region: Rect, stride: usize, pixels: &mut [u8]| {
        let mut surface = Surface::new(pixels, region, stride, PixelFormat::Rgb565).unwrap();
        render_surface(&resources, words, &mut surface, 1).unwrap();
    };
    let mut aligned = Aligned([0x79; 64]);
    let mut unaligned = Aligned([0x79; 65]);
    draw(&quad, region, 16, &mut aligned.0);
    draw(&quad, region, 16, &mut unaligned.0[1..]);
    assert_eq!(aligned.0, unaligned.0[1..]);
    assert_eq!(&aligned.0[..2], &0xf800u16.to_le_bytes());
    assert_eq!(&aligned.0[6..8], &0x07e0u16.to_le_bytes());
    assert_eq!(&aligned.0[32..34], &0x001fu16.to_le_bytes());
    assert_eq!(&aligned.0[12..16], &[0x79; 4]);

    // 1:1 unscaled copy exercises the direct copy_from_slice fast path.
    let mut unit_quad = quad_words();
    unit_quad[3] = wh(2, 2);
    let unit_region = Rect::new(0, 0, 2, 2);
    let mut unit_aligned = Aligned([0u8; 8]);
    let mut unit_unaligned = Aligned([0u8; 9]);
    draw(&unit_quad, unit_region, 4, &mut unit_aligned.0);
    draw(&unit_quad, unit_region, 4, &mut unit_unaligned.0[1..]);
    assert_eq!(unit_aligned.0, PIXELS.0);
    assert_eq!(unit_aligned.0, unit_unaligned.0[1..]);
}

fn assert_invalid_resource(resources: &impl RenderResources, words: &[u32]) {
    let mut pixels = [0; 8 * 6 * 4];
    let mut surface = Surface::new(
        &mut pixels,
        Rect::new(0, 0, 8, 6),
        32,
        PixelFormat::Rgba8888,
    )
    .unwrap();
    assert_eq!(
        render_surface(resources, words, &mut surface, 1),
        Err(RenderError::InvalidFrame)
    );
    let operation = Operation {
        opcode: words[0],
        words,
        clip: DamageRect::new(0, 0, 8, 6),
    };
    assert_eq!(
        render_operation(resources, &operation, &mut surface, 1),
        Err(RenderError::InvalidFrame)
    );
}

#[test]
fn invalid_resource_views_return_errors_at_both_public_entrypoints() {
    let texture = TexView {
        pixels: &[255; 16],
        w: 2,
        h: 2,
        format: tex_format::RGBA8,
        palette: None,
        linear: false,
    };
    for view in [
        TexView { w: 0, ..texture },
        TexView { h: 0, ..texture },
        TexView {
            pixels: &[255; 15],
            ..texture
        },
        TexView {
            format: tex_format::BGR565,
            pixels: &[255; 7],
            ..texture
        },
        TexView {
            format: tex_format::RGB565,
            pixels: &[255; 7],
            ..texture
        },
        TexView {
            format: tex_format::ABGR4444,
            pixels: &[255; 7],
            ..texture
        },
        TexView {
            format: tex_format::INDEXED8,
            palette: None,
            ..texture
        },
        TexView {
            format: tex_format::INDEXED8,
            palette: Some(&[255; 1023]),
            ..texture
        },
        TexView {
            format: tex_format::INDEXED8,
            palette: Some(&[255; 1024]),
            pixels: &[255; 3],
            ..texture
        },
        TexView {
            w: u32::MAX,
            ..texture
        },
        TexView {
            w: 65536,
            h: 65536,
            ..texture
        },
    ] {
        assert_invalid_resource(
            &Views {
                texture: Some(view),
                font: None,
            },
            &quad_words(),
        );
    }
    let font = FontView {
        bitmap: &[255; 4],
        cell_w: 2,
        cell_h: 2,
        raster_density: 1,
        glyph_count: 1,
    };
    let glyph = [draw_op::GLYPH_RUN, 1 << 16, u32::MAX, 0, 0];
    for view in [
        FontView { cell_w: 0, ..font },
        FontView { cell_h: 0, ..font },
        FontView {
            bitmap: &[255; 3],
            ..font
        },
        FontView {
            raster_density: 0,
            ..font
        },
        FontView {
            cell_w: u32::MAX,
            ..font
        },
        FontView {
            cell_w: u32::MAX,
            raster_density: 255,
            ..font
        },
    ] {
        assert_invalid_resource(
            &Views {
                texture: None,
                font: Some(view),
            },
            &glyph,
        );
    }
    for coordinate in [f32::NAN, f32::NEG_INFINITY, f32::MIN] {
        let mut quad = quad_words();
        quad[4] = coordinate.to_bits();
        assert_invalid_resource(
            &Views {
                texture: Some(TexView {
                    linear: true,
                    ..texture
                }),
                font: None,
            },
            &quad,
        );
    }
}

#[test]
fn missing_resources_and_out_of_range_glyphs_keep_skip_behavior() {
    let missing = Views {
        texture: None,
        font: None,
    };
    let invalid_glyph = Views {
        texture: None,
        font: Some(FontView {
            bitmap: &[],
            cell_w: 0,
            cell_h: 0,
            raster_density: 0,
            glyph_count: 1,
        }),
    };
    let quad = quad_words();
    let glyph = [draw_op::GLYPH_RUN, 1 << 16, u32::MAX, 0, 1];
    for (resources, words) in [
        (&missing, quad.as_slice()),
        (&missing, glyph.as_slice()),
        (&invalid_glyph, glyph.as_slice()),
    ] {
        let mut pixels = [0x57; 8 * 6 * 4];
        let mut surface = Surface::new(
            &mut pixels,
            Rect::new(0, 0, 8, 6),
            32,
            PixelFormat::Rgba8888,
        )
        .unwrap();
        let operation = Operation {
            opcode: words[0],
            words,
            clip: DamageRect::new(0, 0, 8, 6),
        };
        render_operation(resources, &operation, &mut surface, 1).unwrap();
        assert!(pixels.iter().all(|&byte| byte == 0x57));
    }
}

#[test]
fn each_operation_draws_from_the_same_resource_view_that_was_validated() {
    struct ChangingResources {
        calls: std::cell::Cell<usize>,
    }
    impl RenderResources for ChangingResources {
        fn viewport(&self) -> (f32, f32) {
            (8.0, 6.0)
        }
        fn raster_revision(&self) -> u64 {
            0
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            let calls = self.calls.get();
            self.calls.set(calls + 1);
            Some(TexView {
                pixels: if calls == 0 { &[255; 16] } else { &[] },
                w: 2,
                h: 2,
                format: tex_format::RGBA8,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let resources = ChangingResources {
        calls: std::cell::Cell::new(0),
    };
    let mut pixels = [0; 8 * 6 * 4];
    let mut surface = Surface::new(
        &mut pixels,
        Rect::new(0, 0, 8, 6),
        32,
        PixelFormat::Rgba8888,
    )
    .unwrap();
    render_surface(&resources, &quad_words(), &mut surface, 1).unwrap();
    assert_eq!(resources.calls.get(), 1);
    assert_eq!(&pixels[..8], &[255; 8]);
}
