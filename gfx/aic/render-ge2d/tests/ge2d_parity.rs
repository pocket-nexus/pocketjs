use pocket_drivers::{
    DeviceTarget, FontView, PixelFormat, Rect as Region, RenderResources, Renderer, TexView,
};
use pocket_raster::{blend_rgb565_pixel, render_scaled_rgb565_window_over};
use pocket_render_aic_ge2d::geom::{channels, pack_wh, pack_xy, Clip};
use pocket_render_aic_ge2d::{
    AicGe2dRenderer, Bounds, Capabilities, Cmd, ExecError, Executor, MaskId, Rect, RendererConfig,
    TextureSource, Thresholds, TileId,
};
use pocket_spec::{draw_op, tex_format, GradDir};

struct OwnedTex {
    format: u32,
    w: u32,
    h: u32,
    pixels: Vec<u8>,
    palette: Option<Vec<u8>>,
    linear: bool,
}

struct MockResources {
    viewport: (f32, f32),
    font: Vec<u8>,
    textures: Vec<(i32, u64, OwnedTex)>,
}

impl RenderResources for MockResources {
    fn viewport(&self) -> (f32, f32) {
        self.viewport
    }

    fn raster_revision(&self) -> u64 {
        1
    }

    fn font_atlas(&self, slot: u8) -> Option<FontView<'_>> {
        if slot != 0 {
            return None;
        }
        Some(FontView {
            cell_w: 8,
            cell_h: 8,
            glyph_count: 2,
            raster_density: 1,
            bitmap: &self.font,
        })
    }

    fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        self.textures
            .iter()
            .find(|(h, _, _)| *h == handle)
            .map(|(_, _, t)| TexView {
                w: t.w,
                h: t.h,
                format: t.format,
                pixels: &t.pixels,
                palette: t.palette.as_deref(),
                linear: t.linear,
            })
    }

    fn texture_revision(&self, handle: i32) -> Option<u64> {
        self.textures
            .iter()
            .find(|(h, _, _)| *h == handle)
            .map(|(_, rev, _)| *rev)
    }
}

struct SoftwareGe2d {
    caps: Capabilities,
    fb: Vec<u16>,
    width: u32,
    height: u32,
    masks: [Vec<u8>; 2],
    tiles: [Vec<u16>; 2],
    textures: Vec<Option<OwnedTex>>,
    cmds: Vec<Cmd>,
}

impl SoftwareGe2d {
    fn new(width: u32, height: u32) -> Self {
        let caps = Capabilities {
            fill_opaque: true,
            fill_alpha: true,
            a8_blend: true,
            gradient: true,
            gradient_alpha: true,
            gradient_clip: true,
            blit: true,
            blit_mirror_y: true,
            blit_subtexel: false,
            portable_textures: true,
            owned_textures: true,
            coordinate_limit: 4096,
            min_scale_extent: 4,
            mask_row_align: 4,
            mask_bytes: 64 * 1024,
            tile_pixels: 64 * 1024,
            thresholds: Thresholds {
                min_fill: 16,
                min_gradient: 16,
                min_blend: 16,
                min_blit: 16,
            },
        };
        Self {
            fb: vec![0u16; (width * height) as usize],
            width,
            height,
            masks: [
                vec![0u8; caps.mask_bytes as usize],
                vec![0u8; caps.mask_bytes as usize],
            ],
            tiles: [
                vec![0u16; caps.tile_pixels as usize],
                vec![0u16; caps.tile_pixels as usize],
            ],
            textures: Vec::new(),
            cmds: Vec::new(),
            caps,
        }
    }

    fn pack_rgb565(r: u8, g: u8, b: u8) -> u16 {
        (((r as u16) >> 3) << 11) | (((g as u16) >> 2) << 5) | ((b as u16) >> 3)
    }

    fn lerp_channel(a: u32, b: u32, f: f32) -> u8 {
        let t = f.clamp(0.0, 1.0);
        ((a as f32 + (b as f32 - a as f32) * t) + 0.5) as u8
    }

    fn run_gradient(&mut self, bounds: Bounds, clip: Rect, from: u32, to: u32, dir: u32) {
        let horiz = dir == GradDir::ToRight as u32 || dir == GradDir::ToLeft as u32;
        let rev = dir == GradDir::ToTop as u32 || dir == GradDir::ToLeft as u32;
        let (a, b) = if rev { (to, from) } else { (from, to) };
        let (ar, ag, ab, aa) = channels(a);
        let (br, bg, bb, ba) = channels(b);
        let span = if horiz {
            (bounds.x1 - bounds.x0) as f32
        } else {
            (bounds.y1 - bounds.y0) as f32
        };
        for py in clip.y..clip.y + clip.h {
            for px in clip.x..clip.x + clip.w {
                let f = if horiz {
                    ((px as i32 - bounds.x0) as f32 + 0.5) / span
                } else {
                    ((py as i32 - bounds.y0) as f32 + 0.5) / span
                };
                let r = Self::lerp_channel(ar, br, f);
                let g = Self::lerp_channel(ag, bg, f);
                let bl = Self::lerp_channel(ab, bb, f);
                let al = Self::lerp_channel(aa, ba, f);
                let idx = (py * self.width + px) as usize;
                if al == 255 {
                    self.fb[idx] = Self::pack_rgb565(r, g, bl);
                } else {
                    blend_rgb565_pixel(&mut self.fb[idx], r as u32, g as u32, bl as u32, al as u32);
                }
            }
        }
    }

    fn sample_tex(tex: &OwnedTex, sx: u32, sy: u32) -> (u8, u8, u8, u8) {
        let i = (sy * tex.w + sx) as usize;
        match tex.format {
            tex_format::BGR565 => {
                let p = u16::from_le_bytes([tex.pixels[i * 2], tex.pixels[i * 2 + 1]]);
                let b5 = (p >> 11) & 0x1f;
                let g6 = (p >> 5) & 0x3f;
                let r5 = p & 0x1f;
                (
                    ((r5 << 3) | (r5 >> 2)) as u8,
                    ((g6 << 2) | (g6 >> 4)) as u8,
                    ((b5 << 3) | (b5 >> 2)) as u8,
                    255,
                )
            }
            tex_format::RGBA8 => (
                tex.pixels[i * 4],
                tex.pixels[i * 4 + 1],
                tex.pixels[i * 4 + 2],
                tex.pixels[i * 4 + 3],
            ),
            tex_format::ABGR4444 => {
                let p = u16::from_le_bytes([tex.pixels[i * 2], tex.pixels[i * 2 + 1]]);
                (
                    ((p & 0xf) * 17) as u8,
                    (((p >> 4) & 0xf) * 17) as u8,
                    (((p >> 8) & 0xf) * 17) as u8,
                    (((p >> 12) & 0xf) * 17) as u8,
                )
            }
            tex_format::INDEXED8 => {
                let pal = tex.palette.as_ref().unwrap();
                let k = tex.pixels[i] as usize * 4;
                (pal[k], pal[k + 1], pal[k + 2], pal[k + 3])
            }
            _ => (0, 0, 0, 0),
        }
    }
}

impl Executor for SoftwareGe2d {
    fn caps(&self) -> Capabilities {
        self.caps
    }

    fn begin(&mut self, _target: u64, width: u32, height: u32) -> Result<(), ExecError> {
        assert_eq!((width, height), (self.width, self.height));
        Ok(())
    }

    fn submit(&mut self, cmds: &[Cmd]) -> Result<(), ExecError> {
        for &cmd in cmds {
            self.cmds.push(cmd);
            match cmd {
                Cmd::Fill { dst, color } => {
                    let p = Self::pack_rgb565(color[0], color[1], color[2]);
                    for y in dst.y..dst.y + dst.h {
                        let start = (y * self.width + dst.x) as usize;
                        self.fb[start..start + dst.w as usize].fill(p);
                    }
                }
                Cmd::FillAlpha { dst, color, alpha } => {
                    for y in dst.y..dst.y + dst.h {
                        for x in dst.x..dst.x + dst.w {
                            let idx = (y * self.width + x) as usize;
                            blend_rgb565_pixel(
                                &mut self.fb[idx],
                                color[0] as u32,
                                color[1] as u32,
                                color[2] as u32,
                                alpha as u32,
                            );
                        }
                    }
                }
                Cmd::BlendA8 {
                    dst,
                    mask,
                    color,
                    alpha,
                } => {
                    let plane = &self.masks[mask.mask.0 as usize];
                    for dy in 0..dst.h {
                        let row = mask.offset as usize + (dy * mask.stride) as usize;
                        for dx in 0..dst.w {
                            let cov = plane[row + dx as usize] as u32;
                            let a = (cov * alpha as u32 + 127) / 255;
                            if a == 0 {
                                continue;
                            }
                            let idx = ((dst.y + dy) * self.width + dst.x + dx) as usize;
                            blend_rgb565_pixel(
                                &mut self.fb[idx],
                                color[0] as u32,
                                color[1] as u32,
                                color[2] as u32,
                                a,
                            );
                        }
                    }
                }
                Cmd::Gradient {
                    bounds,
                    clip,
                    from,
                    to,
                    direction,
                } => self.run_gradient(bounds, clip, from, to, direction),
                Cmd::Blit {
                    texture,
                    src_rect,
                    dst,
                    clip,
                    mirror,
                    modulate,
                    ..
                } => {
                    assert_eq!(dst, clip);
                    let tex = self.textures[(texture - 1) as usize].as_ref().unwrap();
                    let ga = modulate >> 24;
                    for dy in 0..dst.h {
                        let sy = if mirror.y {
                            src_rect.y + src_rect.h - 1 - (dy * src_rect.h / dst.h)
                        } else {
                            src_rect.y + (dy * src_rect.h / dst.h)
                        };
                        for dx in 0..dst.w {
                            let sx = if mirror.x {
                                src_rect.x + src_rect.w - 1 - (dx * src_rect.w / dst.w)
                            } else {
                                src_rect.x + (dx * src_rect.w / dst.w)
                            };
                            let (r, g, b, a) = Self::sample_tex(tex, sx, sy);
                            let eff = (a as u32 * ga + 127) / 255;
                            if eff == 0 {
                                continue;
                            }
                            let idx = ((dst.y + dy) * self.width + dst.x + dx) as usize;
                            if eff == 255 {
                                self.fb[idx] = Self::pack_rgb565(r, g, b);
                            } else {
                                blend_rgb565_pixel(
                                    &mut self.fb[idx],
                                    r as u32,
                                    g as u32,
                                    b as u32,
                                    eff,
                                );
                            }
                        }
                    }
                }
                Cmd::TileOut { tile, src } => {
                    let plane = &mut self.tiles[tile.0 as usize];
                    for dy in 0..src.h {
                        let src_off = ((src.y + dy) * self.width + src.x) as usize;
                        let dst_off = (dy * src.w) as usize;
                        plane[dst_off..dst_off + src.w as usize]
                            .copy_from_slice(&self.fb[src_off..src_off + src.w as usize]);
                    }
                }
                Cmd::TileIn { tile, dst } => {
                    let plane = &self.tiles[tile.0 as usize];
                    for dy in 0..dst.h {
                        let src_off = (dy * dst.w) as usize;
                        let dst_off = ((dst.y + dy) * self.width + dst.x) as usize;
                        self.fb[dst_off..dst_off + dst.w as usize]
                            .copy_from_slice(&plane[src_off..src_off + dst.w as usize]);
                    }
                }
                Cmd::Fence => {}
            }
        }
        Ok(())
    }

    fn fence(&mut self) -> Result<(), ExecError> {
        Ok(())
    }

    fn end(&mut self) -> Result<(), ExecError> {
        Ok(())
    }

    fn mask_mut(&mut self, mask: MaskId) -> &mut [u8] {
        &mut self.masks[mask.0 as usize]
    }

    fn tile_mut(&mut self, tile: TileId) -> &mut [u16] {
        &mut self.tiles[tile.0 as usize]
    }

    unsafe fn register_texture(&mut self, source: &TextureSource<'_>) -> Result<u32, ExecError> {
        self.textures.push(Some(OwnedTex {
            format: source.format,
            w: source.width,
            h: source.height,
            pixels: source.pixels.to_vec(),
            palette: source.palette.map(<[u8]>::to_vec),
            linear: false,
        }));
        Ok(self.textures.len() as u32)
    }

    fn release_texture(&mut self, id: u32) {
        if let Some(slot) = self.textures.get_mut((id - 1) as usize) {
            *slot = None;
        }
    }
}

fn channel_diff(a: u16, b: u16) -> u16 {
    let dr = ((a >> 11) as i32 - (b >> 11) as i32).unsigned_abs() as u16;
    let dg = (((a >> 5) & 0x3f) as i32 - ((b >> 5) & 0x3f) as i32).unsigned_abs() as u16;
    let db = ((a & 0x1f) as i32 - (b & 0x1f) as i32).unsigned_abs() as u16;
    dr.max(dg).max(db)
}

#[test]
fn ge2d_matches_raster_for_fills_gradients_glyphs_and_blits() {
    let mut font = vec![0u8; 128];
    for y in 1..7 {
        for x in 1..7 {
            font[y * 8 + x] = 200;
            font[64 + y * 8 + x] = if (x + y) % 2 == 0 { 255 } else { 96 };
        }
    }
    let mut rgba = vec![0u8; 8 * 8 * 4];
    for y in 0..8 {
        for x in 0..8 {
            let i = (y * 8 + x) * 4;
            rgba[i] = (x * 32) as u8;
            rgba[i + 1] = (y * 32) as u8;
            rgba[i + 2] = 180;
            rgba[i + 3] = if x < 4 { 255 } else { 140 };
        }
    }
    let res = MockResources {
        viewport: (64.0, 48.0),
        font,
        textures: vec![(
            1,
            1,
            OwnedTex {
                format: tex_format::RGBA8,
                w: 8,
                h: 8,
                pixels: rgba,
                palette: None,
                linear: false,
            },
        )],
    };

    let words = vec![
        // Opaque background fill
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(64, 48),
        0xff20_3040,
        // Translucent fill
        draw_op::RECT,
        pack_xy(4, 4),
        pack_wh(24, 16),
        0x8010_80e0,
        // Clipped vertical gradient with alpha
        draw_op::SCISSOR,
        pack_xy(20, 8),
        pack_wh(36, 20),
        draw_op::GRAD_RECT,
        pack_xy(16, 4),
        pack_wh(44, 28),
        0xff10_20f0,
        0xc0f0_8010,
        GradDir::ToBottom as u32,
        draw_op::SCISSOR_POP,
        // Glyph run (2 glyphs, font slot 0)
        draw_op::GLYPH_RUN,
        2 << 16,
        0xfffa_e0c0,
        pack_xy(8, 28),
        0,
        pack_xy(18, 28),
        1,
        // Textured blit (scaled 2x)
        draw_op::TEX_QUAD,
        1,
        pack_xy(36, 26),
        pack_wh(16, 16),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xffff_ffff,
    ];

    let mut expected = vec![0u16; 128 * 96];
    render_scaled_rgb565_window_over(&res, &words, &mut expected, 2, Clip::new(0, 0, 64, 48));

    let exec = SoftwareGe2d::new(128, 96);
    let mut renderer = AicGe2dRenderer::new(
        RendererConfig {
            scale: 2,
            max_textures: 8,
        },
        exec,
    )
    .unwrap();
    let target = DeviceTarget::new(1, Region::new(0, 0, 128, 96), PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[Region::new(0, 0, 128, 96)], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();
    let stats = renderer.stats();
    assert!(stats.gpu_fills >= 2);
    assert_eq!(stats.gpu_gradients, 1);
    assert_eq!(stats.gpu_blends, 1);
    assert_eq!(stats.gpu_copies, 1);
    assert_eq!(stats.fences, 0);

    let actual = &renderer.executor().fb;
    let max_diff = expected
        .iter()
        .zip(actual.iter())
        .map(|(&a, &b)| channel_diff(a, b))
        .max()
        .unwrap_or(0);
    assert!(
        max_diff <= 1,
        "expected pixel parity within 1 LSB, got diff={max_diff}"
    );
    renderer.retire(sub);
}

#[test]
fn small_scaled_blit_falls_back_to_cpu_respecting_min_scale_extent() {
    let tex = OwnedTex {
        format: tex_format::BGR565,
        w: 2,
        h: 2,
        pixels: vec![0xff; 8],
        palette: None,
        linear: false,
    };
    let res = MockResources {
        viewport: (32.0, 32.0),
        font: vec![0u8; 128],
        textures: vec![(1, 1, tex)],
    };
    // 2x2 texture scaled to 16x16 physical -> src < 4, must fall back to CPU tile
    let words = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(32, 32),
        0xff00_0000,
        draw_op::TEX_QUAD,
        1,
        pack_xy(4, 4),
        pack_wh(8, 8),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xffff_ffff,
    ];
    let exec = SoftwareGe2d::new(64, 64);
    let mut renderer = AicGe2dRenderer::new(
        RendererConfig {
            scale: 2,
            max_textures: 4,
        },
        exec,
    )
    .unwrap();
    let target = DeviceTarget::new(1, Region::new(0, 0, 64, 64), PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[Region::new(0, 0, 64, 64)], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();
    let stats = renderer.stats();
    assert_eq!(stats.gpu_copies, 0);
    assert_eq!(stats.software_ops, 1);
    assert_eq!(stats.cpu_tiles, 1);
    renderer.retire(sub);
}

#[test]
fn subtexel_clipped_scaled_blit_uses_hardware_and_respects_16x_limit() {
    let tex = OwnedTex {
        format: tex_format::BGR565,
        w: 8,
        h: 8,
        pixels: vec![0x1f; 8 * 8 * 2],
        palette: None,
        linear: false,
    };
    let res = MockResources {
        viewport: (64.0, 64.0),
        font: vec![0u8; 128],
        textures: vec![(1, 1, tex)],
    };
    // Clipped partial damage across a scaled 8x8 -> 30x30 physical image produces
    // fractional texel UV edges (subtexel) within the 16x GE2D scaler bound.
    let words = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(64, 64),
        0xff00_0000,
        draw_op::TEX_QUAD,
        1,
        pack_xy(4, 4),
        pack_wh(15, 15),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xffff_ffff,
    ];
    let mut exec = SoftwareGe2d::new(128, 128);
    exec.caps.blit_subtexel = true;
    let mut renderer = AicGe2dRenderer::new(
        RendererConfig {
            scale: 2,
            max_textures: 4,
        },
        exec,
    )
    .unwrap();
    let target = DeviceTarget::new(1, Region::new(0, 0, 128, 128), PixelFormat::Rgb565);
    let sub = renderer
        .render_parts(&words, &res, &[Region::new(10, 10, 20, 20)], &target)
        .unwrap();
    renderer.wait(&sub).unwrap();
    let stats = renderer.stats();
    assert_eq!(stats.gpu_copies, 1);
    assert_eq!(stats.software_ops, 0);
    assert_eq!(stats.cpu_tiles, 0);
    assert!(renderer.executor().cmds.iter().any(|c| matches!(
        c,
        Cmd::Blit {
            subtexel: Some(_),
            ..
        }
    )));
    renderer.retire(sub);

    // 8x8 texture stretched to 200x200 logical (400x400 physical = 50x > 16x)
    // clipped into a partial region must fall back to CPU instead of emitting
    // an out-of-range scaler ratio.
    let extreme_res = MockResources {
        viewport: (256.0, 256.0),
        font: vec![0u8; 128],
        textures: vec![(
            1,
            1,
            OwnedTex {
                format: tex_format::BGR565,
                w: 8,
                h: 8,
                pixels: vec![0x1f; 8 * 8 * 2],
                palette: None,
                linear: false,
            },
        )],
    };
    let extreme_words = vec![
        draw_op::RECT,
        pack_xy(0, 0),
        pack_wh(256, 256),
        0xff00_0000,
        draw_op::TEX_QUAD,
        1,
        pack_xy(0, 0),
        pack_wh(200, 200),
        0.0f32.to_bits(),
        0.0f32.to_bits(),
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        0xffff_ffff,
    ];
    let mut exec2 = SoftwareGe2d::new(512, 512);
    exec2.caps.blit_subtexel = true;
    let mut renderer2 = AicGe2dRenderer::new(
        RendererConfig {
            scale: 2,
            max_textures: 4,
        },
        exec2,
    )
    .unwrap();
    let target2 = DeviceTarget::new(1, Region::new(0, 0, 512, 512), PixelFormat::Rgb565);
    let sub2 = renderer2
        .render_parts(
            &extreme_words,
            &extreme_res,
            &[Region::new(10, 10, 20, 20)],
            &target2,
        )
        .unwrap();
    renderer2.wait(&sub2).unwrap();
    let stats2 = renderer2.stats();
    assert_eq!(stats2.gpu_copies, 0);
    assert_eq!(stats2.software_ops, 1);
    assert_eq!(stats2.cpu_tiles, 1);
    renderer2.retire(sub2);
}
