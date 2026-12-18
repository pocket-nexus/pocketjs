use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use pocket_drivers::{
    DeviceTarget, FontView, PixelFormat, Rect as Region, RenderResources, Renderer, TexView,
};
use pocket_raster::{blend_rgb565_pixel, linear_sample_coordinates, render_scaled_rgb565_over};
use pocket_render_hpm_gpu::geom::{pack_wh, pack_xy};
use pocket_render_hpm_gpu::{
    Bounds, Capabilities, Cmd, ExecError, Executor, Filter, HpmGpuRenderer, MaskId, RendererConfig,
    TextureSource, Thresholds, TileId,
};
use pocket_spec::{draw_op, tex_format, GradDir};

struct TestTexture {
    format: u32,
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    palette: Option<Vec<u8>>,
    linear: bool,
}

struct TestResources {
    viewport: (f32, f32),
    textures: HashMap<i32, TestTexture>,
    font_data: Vec<u8>,
}

impl TestResources {
    fn new(w: u32, h: u32) -> Self {
        let mut font_data = vec![0u8; 8 * 8 * 2];
        // Glyph 1: checker / ramp coverage
        for y in 0..8 {
            for x in 0..8 {
                font_data[64 + y * 8 + x] = ((x + y) * 18).min(255) as u8;
            }
        }
        Self {
            viewport: (w as f32, h as f32),
            textures: HashMap::new(),
            font_data,
        }
    }

    fn insert_rgba8888(&mut self, handle: i32, w: u32, h: u32, linear: bool) {
        let mut pixels = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                pixels.push(((x * 29 + 17) & 0xff) as u8);
                pixels.push(((y * 41 + 33) & 0xff) as u8);
                pixels.push((((x + y) * 19 + 70) & 0xff) as u8);
                pixels.push(if (x + y) % 3 == 0 { 180 } else { 255 });
            }
        }
        self.textures.insert(
            handle,
            TestTexture {
                format: tex_format::RGBA8,
                width: w,
                height: h,
                pixels,
                palette: None,
                linear,
            },
        );
    }

    fn insert_bgr565(&mut self, handle: i32, w: u32, h: u32) {
        let mut pixels = Vec::with_capacity((w * h * 2) as usize);
        for y in 0..h {
            for x in 0..w {
                let r5 = ((x * 3) & 31) as u16;
                let g6 = ((y * 5) & 63) as u16;
                let b5 = (((x + y) * 2) & 31) as u16;
                // PocketJS BGR565: R in low 5, G in mid 6, B in high 5.
                let word = r5 | (g6 << 5) | (b5 << 11);
                pixels.extend_from_slice(&word.to_le_bytes());
            }
        }
        self.textures.insert(
            handle,
            TestTexture {
                format: tex_format::BGR565,
                width: w,
                height: h,
                pixels,
                palette: None,
                linear: false,
            },
        );
    }

    fn insert_rgb565(&mut self, handle: i32, w: u32, h: u32) {
        let mut pixels = Vec::with_capacity((w * h * 2) as usize);
        for y in 0..h {
            for x in 0..w {
                let r5 = ((x * 5 + 3) & 31) as u16;
                let g6 = ((y * 7 + 1) & 63) as u16;
                let b5 = (((x + y) * 3) & 31) as u16;
                // PocketJS RGB565: R in high 5, G in mid 6, B in low 5.
                let word = (r5 << 11) | (g6 << 5) | b5;
                pixels.extend_from_slice(&word.to_le_bytes());
            }
        }
        self.textures.insert(
            handle,
            TestTexture {
                format: tex_format::RGB565,
                width: w,
                height: h,
                pixels,
                palette: None,
                linear: false,
            },
        );
    }

    fn insert_coverage_disc(&mut self, handle: i32, dim: u32) {
        let mut pixels = Vec::with_capacity((dim * dim * 4) as usize);
        let center = dim as f32 * 0.5;
        for y in 0..dim {
            for x in 0..dim {
                let dx = x as f32 + 0.5 - center;
                let dy = y as f32 + 0.5 - center;
                let dist2 = dx * dx + dy * dy;
                let alpha = if dist2 <= center * center { 220u8 } else { 0u8 };
                pixels.extend_from_slice(&[255, 255, 255, alpha]);
            }
        }
        self.textures.insert(
            handle,
            TestTexture {
                format: tex_format::RGBA8,
                width: dim,
                height: dim,
                pixels,
                palette: None,
                linear: false,
            },
        );
    }
}

impl RenderResources for TestResources {
    fn viewport(&self) -> (f32, f32) {
        self.viewport
    }
    fn raster_revision(&self) -> u64 {
        1
    }
    fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        self.textures.get(&handle).map(|t| TexView {
            pixels: &t.pixels,
            w: t.width,
            h: t.height,
            format: t.format,
            palette: t.palette.as_deref(),
            linear: t.linear,
        })
    }
    fn font_atlas(&self, slot: u8) -> Option<FontView<'_>> {
        (slot == 0).then_some(FontView {
            bitmap: &self.font_data,
            cell_w: 8,
            cell_h: 8,
            raster_density: 1,
            glyph_count: 2,
        })
    }
}

#[derive(Clone)]
struct StoredTex {
    format: u32,
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    palette: Option<Vec<u8>>,
}

#[derive(Default)]
struct State {
    cmds: Vec<Cmd>,
    pixels: Vec<u16>,
    width: usize,
    height: usize,
    flushes: u32,
    ends: u32,
    fences: u32,
    next_tex: u32,
    textures: HashMap<u32, StoredTex>,
}

struct MockExecutor {
    caps: Capabilities,
    state: Rc<RefCell<State>>,
    masks: [Vec<u8>; 2],
    tiles: [Vec<u16>; 2],
}

impl MockExecutor {
    fn new(caps: Capabilities) -> (Self, Rc<RefCell<State>>) {
        let state = Rc::new(RefCell::new(State::default()));
        let exec = Self {
            caps,
            state: Rc::clone(&state),
            masks: [
                vec![0u8; caps.mask_bytes as usize],
                vec![0u8; caps.mask_bytes as usize],
            ],
            tiles: [
                vec![0u16; caps.tile_pixels as usize],
                vec![0u16; caps.tile_pixels as usize],
            ],
        };
        (exec, state)
    }
}

fn pack565(r: u8, g: u8, b: u8) -> u16 {
    ((r as u16 >> 3) << 11) | ((g as u16 >> 2) << 5) | (b as u16 >> 3)
}

fn sample_stored(tex: &StoredTex, sx: u32, sy: u32) -> (u8, u8, u8, u8) {
    let sx = sx.min(tex.width - 1) as usize;
    let sy = sy.min(tex.height - 1) as usize;
    let idx = sy * tex.width as usize + sx;
    match tex.format {
        tex_format::BGR565 => {
            let w = u16::from_le_bytes([tex.pixels[idx * 2], tex.pixels[idx * 2 + 1]]);
            let r5 = (w & 0x1f) as u8;
            let g6 = ((w >> 5) & 0x3f) as u8;
            let b5 = ((w >> 11) & 0x1f) as u8;
            (
                (r5 << 3) | (r5 >> 2),
                (g6 << 2) | (g6 >> 4),
                (b5 << 3) | (b5 >> 2),
                255,
            )
        }
        tex_format::RGB565 => {
            let w = u16::from_le_bytes([tex.pixels[idx * 2], tex.pixels[idx * 2 + 1]]);
            let r5 = ((w >> 11) & 0x1f) as u8;
            let g6 = ((w >> 5) & 0x3f) as u8;
            let b5 = (w & 0x1f) as u8;
            (
                (r5 << 3) | (r5 >> 2),
                (g6 << 2) | (g6 >> 4),
                (b5 << 3) | (b5 >> 2),
                255,
            )
        }
        tex_format::RGBA8 => (
            tex.pixels[idx * 4],
            tex.pixels[idx * 4 + 1],
            tex.pixels[idx * 4 + 2],
            tex.pixels[idx * 4 + 3],
        ),
        tex_format::INDEXED8 => {
            let palette = tex.palette.as_deref().expect("T8 palette");
            let i = tex.pixels[idx] as usize * 4;
            (palette[i], palette[i + 1], palette[i + 2], palette[i + 3])
        }
        _ => (0, 0, 0, 0),
    }
}

fn sample_stored_uv(tex: &StoredTex, u: f32, v: f32, filter: Filter) -> (u8, u8, u8, u8) {
    if filter == Filter::Nearest {
        let sx = (u * tex.width as f32).clamp(0.0, (tex.width - 1) as f32) as u32;
        let sy = (v * tex.height as f32).clamp(0.0, (tex.height - 1) as f32) as u32;
        return sample_stored(tex, sx, sy);
    }
    let Some(sample) = linear_sample_coordinates(tex.width, tex.height, u, v) else {
        return (0, 0, 0, 0);
    };
    let c00 = sample_stored(tex, sample.x0, sample.y0);
    let c10 = sample_stored(tex, sample.x1, sample.y0);
    let c01 = sample_stored(tex, sample.x0, sample.y1);
    let c11 = sample_stored(tex, sample.x1, sample.y1);
    let lerp = |a: u8, b: u8, f: u32| ((a as u32 * (256 - f) + b as u32 * f) >> 8) as u8;
    let bilerp = |p00: u8, p10: u8, p01: u8, p11: u8| {
        let top = lerp(p00, p10, sample.fx);
        let bot = lerp(p01, p11, sample.fx);
        lerp(top, bot, sample.fy)
    };
    (
        bilerp(c00.0, c10.0, c01.0, c11.0),
        bilerp(c00.1, c10.1, c01.1, c11.1),
        bilerp(c00.2, c10.2, c01.2, c11.2),
        bilerp(c00.3, c10.3, c01.3, c11.3),
    )
}

fn eval_gradient(
    bounds: Bounds,
    from: u32,
    to: u32,
    dir: u32,
    px: i32,
    py: i32,
) -> (u8, u8, u8, u8) {
    let w = (bounds.x1 - bounds.x0).max(1);
    let h = (bounds.y1 - bounds.y0).max(1);
    let (pos, span) = match dir {
        d if d == GradDir::ToBottom as u32 => (py - bounds.y0, h),
        d if d == GradDir::ToTop as u32 => (bounds.y1 - 1 - py, h),
        d if d == GradDir::ToRight as u32 => (px - bounds.x0, w),
        d if d == GradDir::ToLeft as u32 => (bounds.x1 - 1 - px, w),
        _ => (0, 1),
    };
    let pos = pos.clamp(0, span - 1) as u32;
    let denom = (span - 1).max(1) as u32;
    let lerp = |a: u32, b: u32| ((a * (denom - pos) + b * pos + denom / 2) / denom) as u8;
    (
        lerp(from & 0xff, to & 0xff),
        lerp((from >> 8) & 0xff, (to >> 8) & 0xff),
        lerp((from >> 16) & 0xff, (to >> 16) & 0xff),
        lerp(from >> 24, to >> 24),
    )
}

impl Executor for MockExecutor {
    fn caps(&self) -> Capabilities {
        self.caps
    }

    fn begin(&mut self, _: u64, width: u32, height: u32) -> Result<(), ExecError> {
        let mut s = self.state.borrow_mut();
        let w = width as usize;
        let h = height as usize;
        s.width = w;
        s.height = h;
        s.pixels.resize(w * h, 0);
        Ok(())
    }

    fn submit(&mut self, cmds: &[Cmd]) -> Result<(), ExecError> {
        let mut s = self.state.borrow_mut();
        s.cmds.extend_from_slice(cmds);
        let width = s.width;
        for &cmd in cmds {
            match cmd {
                Cmd::Fill {
                    dst,
                    color: [r, g, b],
                } => {
                    let c = pack565(r, g, b);
                    for y in dst.y..dst.y + dst.h {
                        for x in dst.x..dst.x + dst.w {
                            s.pixels[y as usize * width + x as usize] = c;
                        }
                    }
                }
                Cmd::FillAlpha {
                    dst,
                    color: [r, g, b],
                    alpha,
                } => {
                    for y in dst.y..dst.y + dst.h {
                        for x in dst.x..dst.x + dst.w {
                            let idx = y as usize * width + x as usize;
                            blend_rgb565_pixel(
                                &mut s.pixels[idx],
                                r as u32,
                                g as u32,
                                b as u32,
                                alpha as u32,
                            );
                        }
                    }
                }
                Cmd::BlendA8 {
                    dst,
                    mask,
                    color: [r, g, b],
                    alpha,
                } => {
                    assert_eq!(
                        mask.stride % self.caps.mask_row_align.max(1),
                        0,
                        "A8 stride {} is not aligned to {}",
                        mask.stride,
                        self.caps.mask_row_align
                    );
                    let plane = &self.masks[mask.mask.0 as usize];
                    for y in 0..dst.h {
                        for x in 0..dst.w {
                            let m = plane[mask.offset as usize + (y * mask.stride + x) as usize];
                            let a = (m as u32 * alpha as u32 + 127) / 255;
                            let idx = (dst.y + y) as usize * width + (dst.x + x) as usize;
                            blend_rgb565_pixel(&mut s.pixels[idx], r as u32, g as u32, b as u32, a);
                        }
                    }
                }
                Cmd::Gradient {
                    bounds,
                    clip,
                    from,
                    to,
                    direction,
                } => {
                    for y in clip.y..clip.y + clip.h {
                        for x in clip.x..clip.x + clip.w {
                            let (r, g, b, a) =
                                eval_gradient(bounds, from, to, direction, x as i32, y as i32);
                            let idx = y as usize * width + x as usize;
                            blend_rgb565_pixel(
                                &mut s.pixels[idx],
                                r as u32,
                                g as u32,
                                b as u32,
                                a as u32,
                            );
                        }
                    }
                }
                Cmd::Blit {
                    texture,
                    src_rect,
                    subtexel,
                    dst,
                    clip,
                    mirror,
                    modulate,
                    filter,
                } => {
                    let tex = s
                        .textures
                        .get(&texture)
                        .expect("registered texture")
                        .clone();
                    let mr = modulate & 0xff;
                    let mg = (modulate >> 8) & 0xff;
                    let mb = (modulate >> 16) & 0xff;
                    let ma = modulate >> 24;
                    for y in clip.y..clip.y + clip.h {
                        for x in clip.x..clip.x + clip.w {
                            let (tr, tg, tb, ta) = if let Some(uv) = subtexel {
                                let [su0, sv0, su1, sv1] = uv.coords();
                                let tx =
                                    su0 + (su1 - su0) * ((x - clip.x) as f32 + 0.5) / clip.w as f32;
                                let ty =
                                    sv0 + (sv1 - sv0) * ((y - clip.y) as f32 + 0.5) / clip.h as f32;
                                sample_stored_uv(
                                    &tex,
                                    tx / tex.width as f32,
                                    ty / tex.height as f32,
                                    filter,
                                )
                            } else {
                                let dy = y - dst.y;
                                let sy_rel = (dy * src_rect.h) / dst.h;
                                let sy = if mirror.y {
                                    src_rect.y + src_rect.h - 1 - sy_rel
                                } else {
                                    src_rect.y + sy_rel
                                };
                                let dx = x - dst.x;
                                let sx_rel = (dx * src_rect.w) / dst.w;
                                let sx = if mirror.x {
                                    src_rect.x + src_rect.w - 1 - sx_rel
                                } else {
                                    src_rect.x + sx_rel
                                };
                                sample_stored(&tex, sx, sy)
                            };
                            let r = (tr as u32 * mr + 127) / 255;
                            let g = (tg as u32 * mg + 127) / 255;
                            let b = (tb as u32 * mb + 127) / 255;
                            let a = (ta as u32 * ma + 127) / 255;
                            let idx = y as usize * width + x as usize;
                            blend_rgb565_pixel(&mut s.pixels[idx], r, g, b, a);
                        }
                    }
                }
                Cmd::FillQuad { .. } | Cmd::BlitQuad { .. } | Cmd::Fence => {}
                Cmd::TileOut { tile, src } => {
                    for y in 0..src.h {
                        for x in 0..src.w {
                            self.tiles[tile.0 as usize][(y * src.w + x) as usize] =
                                s.pixels[(src.y + y) as usize * width + (src.x + x) as usize];
                        }
                    }
                }
                Cmd::TileIn { tile, dst } => {
                    for y in 0..dst.h {
                        for x in 0..dst.w {
                            s.pixels[(dst.y + y) as usize * width + (dst.x + x) as usize] =
                                self.tiles[tile.0 as usize][(y * dst.w + x) as usize];
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<(), ExecError> {
        self.state.borrow_mut().flushes += 1;
        Ok(())
    }

    fn fence(&mut self) -> Result<(), ExecError> {
        self.state.borrow_mut().fences += 1;
        Ok(())
    }

    fn end(&mut self) -> Result<(), ExecError> {
        self.state.borrow_mut().ends += 1;
        Ok(())
    }

    fn mask_mut(&mut self, mask: MaskId) -> &mut [u8] {
        &mut self.masks[mask.0 as usize]
    }

    fn tile_mut(&mut self, tile: TileId) -> &mut [u16] {
        &mut self.tiles[tile.0 as usize]
    }

    unsafe fn register_texture(&mut self, source: &TextureSource<'_>) -> Result<u32, ExecError> {
        let mut s = self.state.borrow_mut();
        s.next_tex += 1;
        let id = s.next_tex;
        s.textures.insert(
            id,
            StoredTex {
                format: source.format,
                width: source.width,
                height: source.height,
                pixels: source.pixels.to_vec(),
                palette: source.palette.map(|p| p.to_vec()),
            },
        );
        Ok(id)
    }

    fn release_texture(&mut self, id: u32) {
        self.state.borrow_mut().textures.remove(&id);
    }
}

fn hpm6880_caps() -> Capabilities {
    Capabilities {
        fill_opaque: true,
        fill_alpha: true,
        fill_quad: true,
        a8_blend: true,
        gradient: true,
        gradient_alpha: true,
        gradient_clip: true,
        blit: true,
        blit_mirror_y: true,
        blit_subtexel: true,
        blit_quad: true,
        blit_modulate: true,
        portable_textures: true,
        owned_textures: true,
        coordinate_limit: 2048,
        mask_row_align: 16,
        mask_bytes: 128 * 1024,
        tile_pixels: 64 * 1024,
        thresholds: Thresholds {
            min_fill: 1,
            min_gradient: 1,
            min_blend: 1,
            min_blit: 1,
        },
    }
}

fn unpack565(p: u16) -> (i32, i32, i32) {
    (
        ((p >> 11) & 31) as i32,
        ((p >> 5) & 63) as i32,
        (p & 31) as i32,
    )
}

fn assert_pixels_close(actual: &[u16], expected: &[u16], max_diff: i32) {
    assert_eq!(actual.len(), expected.len());
    for (i, (&a, &e)) in actual.iter().zip(expected.iter()).enumerate() {
        let (ar, ag, ab) = unpack565(a);
        let (er, eg, eb) = unpack565(e);
        let diff = (ar - er).abs().max((ag - eg).abs()).max((ab - eb).abs());
        assert!(
            diff <= max_diff,
            "pixel {i} mismatch: actual=0x{a:04x} ({ar},{ag},{ab}), expected=0x{e:04x} ({er},{eg},{eb})"
        );
    }
}

#[test]
fn parity_fills_gradients_glyphs_blits_and_deferred_ownership() {
    let mut res = TestResources::new(64, 48);
    res.insert_bgr565(1, 16, 16);
    res.insert_rgba8888(2, 16, 16, false);
    res.insert_rgb565(3, 16, 16);

    // DrawList: opaque bg rect, clipped translucent linear gradient, alpha rect,
    // glyph run (unaligned width 13 -> tests 16-byte stride align), RGB565 & RGBA8888 blits.
    let words: Vec<u32> = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(64, 48),
        0xff20_3040,
        // Clipped translucent gradient
        draw_op::SCISSOR,
        pack_xy(8, 6),
        pack_wh(30, 20),
        draw_op::GRAD_RECT,
        pack_xy(4, 4),
        pack_wh(40, 28),
        0x80ff_0000,
        0xc000_ff00,
        GradDir::ToRight as u32,
        draw_op::SCISSOR_POP,
        // Translucent solid rect
        draw_op::RECT,
        pack_xy(10, 28),
        pack_wh(24, 12),
        0x7f11_88ee,
        // Glyph run (1 glyph of 8x8 -> stride must align up to 16)
        draw_op::GLYPH_RUN,
        1u32 << 16,
        0xffff_cc44,
        pack_xy(2, 2),
        1,
        // BGR565 blit
        draw_op::TEX_QUAD,
        1,
        pack_xy(40, 4),
        pack_wh(16, 16),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xffff_ffff,
        // RGB565 blit
        draw_op::TEX_QUAD,
        3,
        pack_xy(44, 24),
        pack_wh(16, 16),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xffff_ffff,
        // Mirrored + modulated RGBA8888 blit
        draw_op::TEX_QUAD,
        2,
        pack_xy(40, 24),
        pack_wh(16, 16),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        0xccdd_aa88,
    ];

    let (exec, state) = MockExecutor::new(hpm6880_caps());
    let mut renderer = HpmGpuRenderer::new(
        RendererConfig {
            scale: 1,
            max_textures: 16,
        },
        exec,
    )
    .expect("create renderer");

    let full = Region::new(0, 0, 64, 48);
    let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[full], &target)
        .expect("render");

    // Owned textures kick hardware asynchronously via flush() and remain in flight until wait().
    assert_eq!(state.borrow().flushes, 1);
    assert_eq!(state.borrow().ends, 0);
    renderer.wait(&sub).expect("wait");
    assert_eq!(state.borrow().ends, 1);

    let stats = renderer.stats();
    assert_eq!(stats.gpu_fills, 2);
    assert_eq!(stats.gpu_gradients, 1);
    assert_eq!(stats.gpu_blends, 1);
    assert_eq!(stats.gpu_copies, 3);
    assert_eq!(stats.software_ops, 0);

    let mut reference = vec![0u16; 64 * 48];
    render_scaled_rgb565_over(&res, &words, &mut reference, 1);
    assert_pixels_close(&state.borrow().pixels, &reference, 1);

    renderer.retire(sub);
}

#[test]
fn a8_mask_banding_respects_16_byte_row_alignment() {
    let res = TestResources::new(40, 32);
    // Tiny mask buffer: 64 bytes -> width 20 aligns to stride 32, so max 2 rows per band!
    let mut caps = hpm6880_caps();
    caps.fill_alpha = false;
    caps.mask_bytes = 64;
    let (exec, state) = MockExecutor::new(caps);
    let mut renderer = HpmGpuRenderer::new(
        RendererConfig {
            scale: 1,
            max_textures: 4,
        },
        exec,
    )
    .unwrap();

    let words = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(40, 32),
        0xff10_2030,
        draw_op::RECT,
        pack_xy(5, 4),
        pack_wh(20, 6),
        0x80ff_8040,
    ];
    let full = Region::new(0, 0, 40, 32);
    let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[full], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();

    let blends: Vec<_> = state
        .borrow()
        .cmds
        .iter()
        .filter_map(|cmd| match *cmd {
            Cmd::BlendA8 { dst, mask, .. } => Some((dst, mask)),
            _ => None,
        })
        .collect();
    assert_eq!(blends.len(), 3, "6 rows / 2 rows per band = 3 bands");
    for (dst, mask) in blends {
        assert_eq!(dst.w, 20);
        assert_eq!(dst.h, 2);
        assert_eq!(mask.stride, 32);
    }

    let mut reference = vec![0u16; 40 * 32];
    render_scaled_rgb565_over(&res, &words, &mut reference, 1);
    assert_pixels_close(&state.borrow().pixels, &reference, 1);
    renderer.retire(sub);
}

#[test]
fn non_axis_aligned_tri_pair_emits_fill_quad() {
    let res = TestResources::new(64, 64);
    let (exec, state) = MockExecutor::new(hpm6880_caps());
    let mut renderer = HpmGpuRenderer::new(RendererConfig::default(), exec).unwrap();
    let color = 0xff33_aa55;
    let words = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(64, 64),
        0xff00_0000,
        draw_op::TRI,
        pack_xy(10, 10),
        pack_xy(50, 14),
        pack_xy(44, 52),
        color,
        color,
        color,
        draw_op::TRI,
        pack_xy(10, 10),
        pack_xy(44, 52),
        pack_xy(14, 48),
        color,
        color,
        color,
    ];
    let full = Region::new(0, 0, 64, 64);
    let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[full], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();
    assert!(
        state
            .borrow()
            .cmds
            .iter()
            .any(|cmd| matches!(cmd, Cmd::FillQuad { color: c, .. } if *c == color)),
        "expected FillQuad command"
    );
    renderer.retire(sub);
}

#[test]
fn cpu_fallback_tile_roundtrip_preserves_painter_order() {
    let res = TestResources::new(32, 32);
    let (exec, state) = MockExecutor::new(hpm6880_caps());
    let mut renderer = HpmGpuRenderer::new(RendererConfig::default(), exec).unwrap();

    // Background rect -> Gouraud triangle (forces CPU tile fallback) -> foreground rect.
    let words = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(32, 32),
        0xff11_2233,
        draw_op::TRI,
        pack_xy(4, 4),
        pack_xy(28, 6),
        pack_xy(16, 28),
        0xffff_0000,
        0xff00_ff00,
        0xff00_00ff,
        draw_op::RECT,
        pack_xy(12, 12),
        pack_wh(10, 10),
        0x80ff_ffff,
    ];
    let full = Region::new(0, 0, 32, 32);
    let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[full], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();

    assert!(renderer.stats().cpu_tiles >= 1);
    assert!(renderer.stats().software_ops >= 1);
    let mut reference = vec![0u16; 32 * 32];
    render_scaled_rgb565_over(&res, &words, &mut reference, 1);
    assert_pixels_close(&state.borrow().pixels, &reference, 1);
    renderer.retire(sub);
}

#[test]
fn rounded_corners_and_rotated_glyphs_avoid_full_card_a8_blowup() {
    let mut res = TestResources::new(64, 48);
    res.insert_coverage_disc(7, 16);
    let card_color = 0xffe0_8020u32;
    let corner = |x: i32, y: i32, u0: f32, v0: f32, u1: f32, v1: f32| -> [u32; 9] {
        [
            draw_op::TEX_QUAD,
            7,
            pack_xy(x, y),
            pack_wh(8, 8),
            u0.to_bits(),
            v0.to_bits(),
            u1.to_bits(),
            v1.to_bits(),
            card_color,
        ]
    };
    let mut words: Vec<u32> = vec![draw_op::RECT, pack_xy(0, 0), pack_wh(64, 48), 0xff10_1820];
    // Four disjoint 8x8 corners of a 64x48 rounded card.
    words.extend_from_slice(&corner(0, 0, 0.0, 0.0, 0.5, 0.5));
    words.extend_from_slice(&corner(56, 0, 0.5, 0.0, 1.0, 0.5));
    words.extend_from_slice(&corner(0, 40, 0.0, 0.5, 0.5, 1.0));
    words.extend_from_slice(&corner(56, 40, 0.5, 0.5, 1.0, 1.0));
    // Two adjacent 8x8 coverage quads (like horizontal scaled glyphs).
    words.extend_from_slice(&corner(16, 20, 0.0, 0.0, 0.5, 0.5));
    words.extend_from_slice(&corner(24, 20, 0.5, 0.0, 1.0, 0.5));

    // 1. HPM6880 GC555 capabilities: all 6 coverage quads take hardware modulated Blit,
    //    and a rotated coverage TEX_TRI pair takes hardware BlitQuad.
    let mut words_with_rot = words.clone();
    words_with_rot.extend_from_slice(&[
        draw_op::TEX_TRI,
        7,
        pack_xy(30, 8),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        pack_xy(42, 12),
        1.0f32.to_bits(),
        0.0f32.to_bits(),
        pack_xy(38, 24),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        card_color,
        draw_op::TEX_TRI,
        7,
        pack_xy(30, 8),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        pack_xy(38, 24),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        pack_xy(26, 20),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        card_color,
    ]);

    let (exec, state) = MockExecutor::new(hpm6880_caps());
    let mut renderer = HpmGpuRenderer::new(RendererConfig::default(), exec).unwrap();
    let full = Region::new(0, 0, 64, 48);
    let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words_with_rot, &res, &[full], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();
    let stats = renderer.stats();
    assert_eq!(stats.gpu_copies, 7);
    assert_eq!(stats.gpu_blends, 0);
    assert_eq!(stats.software_ops, 0);
    assert!(state
        .borrow()
        .cmds
        .iter()
        .any(|cmd| matches!(cmd, Cmd::BlitQuad { .. })));
    renderer.retire(sub);

    // 2. Fallback capabilities without blit_modulate: disjoint corners split into 4 tight
    //    8x8 BlendA8 ops instead of a 64x48 full-card mask, while adjacent glyphs merge.
    let mut no_mod_caps = hpm6880_caps();
    no_mod_caps.blit_modulate = false;
    let (exec2, state2) = MockExecutor::new(no_mod_caps);
    let mut renderer2 = HpmGpuRenderer::new(RendererConfig::default(), exec2).unwrap();
    let sub2 = renderer2
        .render_parts(&words, &res, &[full], &target)
        .unwrap();
    renderer2.wait(&sub2).unwrap();
    let blend_areas: Vec<u32> = state2
        .borrow()
        .cmds
        .iter()
        .filter_map(|cmd| match *cmd {
            Cmd::BlendA8 { dst, .. } => Some(dst.area()),
            _ => None,
        })
        .collect();
    assert_eq!(blend_areas, vec![64, 64, 64, 64, 128]);
    let mut reference = vec![0u16; 64 * 48];
    render_scaled_rgb565_over(&res, &words, &mut reference, 1);
    assert_pixels_close(&state2.borrow().pixels, &reference, 1);
    renderer2.retire(sub2);
}

#[test]
fn subtexel_clipped_scaled_tex_quad_stays_on_gpu_with_pixel_parity() {
    for linear in [false, true] {
        let mut res = TestResources::new(48, 36);
        res.insert_rgba8888(3, 16, 16, linear);

        // Non-integer scaled image clipped at scroll container edges (fractional texel UVs).
        let words: Vec<u32> = vec![
            draw_op::RECT,
            pack_xy(0, 0),
            pack_wh(48, 36),
            0xff28_1c34,
            draw_op::TEX_QUAD,
            3,
            pack_xy(4, 3),
            pack_wh(19, 15),
            (3.0f32 / 25.0).to_bits(),
            (2.0f32 / 19.0).to_bits(),
            (22.0f32 / 25.0).to_bits(),
            (17.0f32 / 19.0).to_bits(),
            0xd0ee_ccff,
            // Mirrored X sub-texel blit
            draw_op::TEX_QUAD,
            3,
            pack_xy(26, 6),
            pack_wh(17, 21),
            (21.0f32 / 23.0).to_bits(),
            (1.0f32 / 13.0).to_bits(),
            (4.0f32 / 23.0).to_bits(),
            (12.0f32 / 13.0).to_bits(),
            0xffff_ffff,
        ];

        let (exec, state) = MockExecutor::new(hpm6880_caps());
        let mut renderer = HpmGpuRenderer::new(RendererConfig::default(), exec).unwrap();
        let full = Region::new(0, 0, 48, 36);
        let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
        let sub = renderer
            .render_parts(&words, &res, &[full], &target)
            .unwrap();
        renderer.wait(&sub).unwrap();

        let stats = renderer.stats();
        assert_eq!(stats.gpu_copies, 2);
        assert_eq!(stats.software_ops, 0);
        assert!(state.borrow().cmds.iter().any(|cmd| matches!(
            cmd,
            Cmd::Blit {
                subtexel: Some(_),
                ..
            }
        )));

        let mut reference = vec![0u16; 48 * 36];
        render_scaled_rgb565_over(&res, &words, &mut reference, 1);
        assert_pixels_close(&state.borrow().pixels, &reference, 1);
        renderer.retire(sub);
    }
}

#[test]
fn scanline_1x1_aa_edges_and_dual_mask_rollover_avoid_unnecessary_stalls() {
    let res = TestResources::new(48, 24);
    let mut caps = hpm6880_caps();
    // Each 8x8 glyph run takes 16*8 = 128 bytes -> plane 0 holds 1 run, plane 1 holds 1 run.
    caps.mask_bytes = 128;
    let (exec, state) = MockExecutor::new(caps);
    let mut renderer = HpmGpuRenderer::new(RendererConfig::default(), exec).unwrap();

    let mut words: Vec<u32> = vec![draw_op::RECT, pack_xy(0, 0), pack_wh(48, 24), 0xff12_2436];
    // 10 scanlines with 1x1 translucent AA left/right edges interleaved with 30x1 spans.
    for y in 2..12 {
        words.extend_from_slice(&[draw_op::RECT, pack_xy(4, y), pack_wh(1, 1), 0x6040_a0ff]);
        words.extend_from_slice(&[draw_op::RECT, pack_xy(5, y), pack_wh(30, 1), 0xff40_a0ff]);
        words.extend_from_slice(&[draw_op::RECT, pack_xy(35, y), pack_wh(1, 1), 0x6040_a0ff]);
    }
    // Two 8x8 glyph runs on distinct planes: switching plane 0 -> plane 1 flushes asynchronously
    // with 0 fences!
    words.extend_from_slice(&[
        draw_op::GLYPH_RUN,
        1u32 << 16,
        0xffff_ffff,
        pack_xy(2, 14),
        1,
    ]);
    words.extend_from_slice(&[
        draw_op::GLYPH_RUN,
        1u32 << 16,
        0xffff_cc44,
        pack_xy(20, 14),
        1,
    ]);

    let full = Region::new(0, 0, 48, 24);
    let target = DeviceTarget::new(1, full, PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[full], &target)
        .unwrap();
    // 1 flush on plane 0 -> plane 1 rollover + 1 flush at end of deferred render_parts = 2 flushes, 0 fences!
    assert_eq!(state.borrow().fences, 0);
    assert_eq!(state.borrow().flushes, 2);
    renderer.wait(&sub).unwrap();

    let stats = renderer.stats();
    assert_eq!(stats.software_ops, 0);
    assert_eq!(stats.cpu_tiles, 0);
    assert_eq!(stats.fences, 0);

    let mut reference = vec![0u16; 48 * 24];
    render_scaled_rgb565_over(&res, &words, &mut reference, 1);
    assert_pixels_close(&state.borrow().pixels, &reference, 1);
    renderer.retire(sub);
}
