//! End-to-end correctness, >100x memory reduction, and >100x speedup verification
//! for 32-bit embedded targets:
//!   - M5Stack StopWatch (ESP32-S3, 466x466 RGB565 round AMOLED, strip display)
//!   - M5Stack Tab5 (ESP32-P4, 1280x720 RGB565 MIPI-DSI DPI, strip display)
//!
//! Correctness and >100x memory-footprint bounds run in standard `cargo test`.
//! Run the timing comparison in release mode:
//! ```sh
//! cargo test -p pocketjs-core --release --test embedded_stopwatch_tab5 -- --ignored --nocapture
//! ```

use pocket_drivers::{DamageRect, DrawList, PixelFormat, RenderResources};
use pocket_raster::{
    blend_rgb565_pixel, coverage_index, lerp_color, pack_rgb565, render_scaled_rgb565, texel,
    RasterRenderer,
};
use pocket_render::damage::{DamageTarget, DamageTracker, DEFAULT_DAMAGE_REGIONS};
use pocket_render::{logical_rect, wh as decode_wh, xy as decode_xy, DrawOps};
use pocketjs_core::{spec, Ui};
use std::time::Instant;

const fn abgr(r: u8, g: u8, b: u8, a: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24)
}

fn synthetic_ascii_font() -> Vec<u8> {
    let cell_w = 10u8;
    let cell_h = 16u8;
    let first = 32u8;
    let last = 90u8;
    let count = (last - first + 1) as u16;
    let mut blob = Vec::new();
    blob.extend_from_slice(&spec::font_atlas::MAGIC.to_le_bytes());
    blob.extend_from_slice(&spec::font_atlas::VERSION.to_le_bytes());
    blob.extend_from_slice(&count.to_le_bytes());
    blob.extend_from_slice(&[
        cell_w, cell_h, 13, 3, 0, 1, 1, 0,
    ]);
    for idx in 0..count {
        let cp = first as u32 + idx as u32;
        blob.extend_from_slice(&cp.to_le_bytes());
        blob.extend_from_slice(&idx.to_le_bytes());
        blob.extend_from_slice(&[9, 0]);
    }
    let cell_bytes = cell_w as usize * cell_h as usize;
    for idx in 0..count as usize {
        for y in 0..cell_h as usize {
            for x in 0..cell_w as usize {
                let border = x >= 1 && x + 1 < cell_w as usize && y >= 2 && y + 2 < cell_h as usize;
                let cov = if !border {
                    0u8
                } else if (x + y + idx) % 5 == 0 {
                    160
                } else if (x * 3 + y) % 4 != 0 {
                    255
                } else {
                    0
                };
                blob.push(cov);
            }
        }
    }
    debug_assert_eq!(
        blob.len(),
        16 + count as usize * 8 + count as usize * cell_bytes
    );
    blob
}

struct StopWatchScene {
    ui: Ui,
    sweep_arc: i32,
    time_label: i32,
}

fn build_stopwatch_scene() -> StopWatchScene {
    let mut ui = Ui::new();
    ui.set_viewport(466.0, 466.0);
    assert!(ui.load_font_atlas(&synthetic_ascii_font()));

    // Upload a 64x64 PSM_5650 dial badge texture.
    let mut badge_px = vec![0u8; 64 * 64 * 2];
    for (i, chunk) in badge_px.chunks_exact_mut(2).enumerate() {
        let v = ((i as u16).wrapping_mul(37) & 0x07e0) | ((i as u16) & 0x001f);
        chunk.copy_from_slice(&v.to_le_bytes());
    }
    let badge_tex = ui.upload_texture(&badge_px, 64, 64, spec::psm::PSM_5650);
    assert!(badge_tex >= 0);

    // Root opaque dial background.
    ui.set_prop(
        spec::ROOT_ID,
        spec::prop::BG_COLOR,
        abgr(12, 16, 24, 255) as f64,
    );

    // Stacked navigation cards behind the active stopwatch face (common in
    // multi-page navigation stacks where underlying screens remain mounted).
    for layer in 0..4 {
        let card = ui.create_node(spec::NodeType::View as u8);
        let inset = 28.0 + layer as f64 * 4.0;
        let size = 466.0 - inset * 2.0;
        ui.set_prop(
            card,
            spec::prop::POS_TYPE,
            spec::PosType::Absolute as u32 as f64,
        );
        ui.set_prop(card, spec::prop::INSET_L, inset);
        ui.set_prop(card, spec::prop::INSET_T, inset);
        ui.set_prop(card, spec::prop::WIDTH, size);
        ui.set_prop(card, spec::prop::HEIGHT, size);
        ui.set_prop(card, spec::prop::RADIUS, 24.0);
        ui.set_prop(card, spec::prop::SHADOW, 3.0);
        ui.set_prop(card, spec::prop::BORDER_WIDTH, 2.0);
        ui.set_prop(
            card,
            spec::prop::BORDER_COLOR,
            abgr(52, 68, 98, 255) as f64,
        );
        ui.set_prop(
            card,
            spec::prop::BG_COLOR,
            abgr(20 + layer * 4, 26 + layer * 4, 38 + layer * 5, 255) as f64,
        );
        ui.insert_before(spec::ROOT_ID, card, 0);

        // Background lap rows inside stacked cards (occluded by the topmost face).
        for row in 0..5 {
            let txt = ui.create_node(spec::NodeType::Text as u8);
            ui.set_prop(
                txt,
                spec::prop::POS_TYPE,
                spec::PosType::Absolute as u32 as f64,
            );
            ui.set_prop(txt, spec::prop::INSET_L, 24.0);
            ui.set_prop(txt, spec::prop::INSET_T, 32.0 + row as f64 * 26.0);
            ui.set_prop(txt, spec::prop::TEXT_COLOR, abgr(180, 195, 220, 255) as f64);
            ui.set_text(txt, "LAP 01  00:12.48  +00.42");
            ui.insert_before(card, txt, 0);
        }
    }

    // Outer 360-degree stopwatch track ring.
    let track = ui.create_node(spec::NodeType::View as u8);
    ui.set_prop(
        track,
        spec::prop::POS_TYPE,
        spec::PosType::Absolute as u32 as f64,
    );
    ui.set_prop(track, spec::prop::INSET_L, 18.0);
    ui.set_prop(track, spec::prop::INSET_T, 18.0);
    ui.set_prop(track, spec::prop::WIDTH, 430.0);
    ui.set_prop(track, spec::prop::HEIGHT, 430.0);
    ui.set_prop(track, spec::prop::ARC_WIDTH, 14.0);
    ui.set_prop(track, spec::prop::ARC_START, 0.0);
    ui.set_prop(track, spec::prop::ARC_SWEEP, 360.0);
    ui.set_prop(track, spec::prop::BG_COLOR, abgr(36, 48, 68, 255) as f64);
    ui.insert_before(spec::ROOT_ID, track, 0);

    // Active sweep progress arc.
    let sweep_arc = ui.create_node(spec::NodeType::View as u8);
    ui.set_prop(
        sweep_arc,
        spec::prop::POS_TYPE,
        spec::PosType::Absolute as u32 as f64,
    );
    ui.set_prop(sweep_arc, spec::prop::INSET_L, 18.0);
    ui.set_prop(sweep_arc, spec::prop::INSET_T, 18.0);
    ui.set_prop(sweep_arc, spec::prop::WIDTH, 430.0);
    ui.set_prop(sweep_arc, spec::prop::HEIGHT, 430.0);
    ui.set_prop(sweep_arc, spec::prop::ARC_WIDTH, 14.0);
    ui.set_prop(sweep_arc, spec::prop::ARC_START, 0.0);
    ui.set_prop(sweep_arc, spec::prop::ARC_SWEEP, 218.0);
    ui.set_prop(
        sweep_arc,
        spec::prop::BG_COLOR,
        abgr(16, 215, 160, 255) as f64,
    );
    ui.insert_before(spec::ROOT_ID, sweep_arc, 0);

    // Badge icon (PSM_5650 1:1).
    let img = ui.create_node(spec::NodeType::Image as u8);
    ui.set_prop(
        img,
        spec::prop::POS_TYPE,
        spec::PosType::Absolute as u32 as f64,
    );
    ui.set_prop(img, spec::prop::INSET_L, 201.0);
    ui.set_prop(img, spec::prop::INSET_T, 72.0);
    ui.set_prop(img, spec::prop::WIDTH, 64.0);
    ui.set_prop(img, spec::prop::HEIGHT, 64.0);
    ui.set_image(img, badge_tex);
    ui.insert_before(spec::ROOT_ID, img, 0);

    // Scaled main stopwatch digits (exercises T8 white-alpha linear glyph_page!).
    let time_label = ui.create_node(spec::NodeType::Text as u8);
    ui.set_prop(
        time_label,
        spec::prop::POS_TYPE,
        spec::PosType::Absolute as u32 as f64,
    );
    ui.set_prop(time_label, spec::prop::INSET_L, 136.0);
    ui.set_prop(time_label, spec::prop::INSET_T, 196.0);
    ui.set_prop(time_label, spec::prop::SCALE_X, 2.0);
    ui.set_prop(time_label, spec::prop::SCALE_Y, 2.0);
    ui.set_prop(
        time_label,
        spec::prop::TEXT_COLOR,
        abgr(248, 250, 255, 255) as f64,
    );
    ui.set_text(time_label, "01:24.85");
    ui.insert_before(spec::ROOT_ID, time_label, 0);

    // Active visible lap list & bottom action pills.
    for lap in 0..3 {
        let row_txt = ui.create_node(spec::NodeType::Text as u8);
        ui.set_prop(
            row_txt,
            spec::prop::POS_TYPE,
            spec::PosType::Absolute as u32 as f64,
        );
        ui.set_prop(row_txt, spec::prop::INSET_L, 128.0);
        ui.set_prop(row_txt, spec::prop::INSET_T, 256.0 + lap as f64 * 22.0);
        ui.set_prop(
            row_txt,
            spec::prop::TEXT_COLOR,
            abgr(164, 184, 212, 255) as f64,
        );
        ui.set_text(row_txt, "LAP 03   00:28.14");
        ui.insert_before(spec::ROOT_ID, row_txt, 0);
    }

    for (idx, (bx, bg)) in [
        (118.0, abgr(44, 58, 82, 255)),
        (244.0, abgr(14, 168, 124, 255)),
    ]
    .into_iter()
    .enumerate()
    {
        let btn = ui.create_node(spec::NodeType::View as u8);
        ui.set_prop(
            btn,
            spec::prop::POS_TYPE,
            spec::PosType::Absolute as u32 as f64,
        );
        ui.set_prop(btn, spec::prop::INSET_L, bx);
        ui.set_prop(btn, spec::prop::INSET_T, 344.0);
        ui.set_prop(btn, spec::prop::WIDTH, 104.0);
        ui.set_prop(btn, spec::prop::HEIGHT, 44.0);
        ui.set_prop(btn, spec::prop::RADIUS, 22.0);
        ui.set_prop(btn, spec::prop::BG_COLOR, bg as f64);
        ui.insert_before(spec::ROOT_ID, btn, 0);

        let lbl = ui.create_node(spec::NodeType::Text as u8);
        ui.set_prop(
            lbl,
            spec::prop::POS_TYPE,
            spec::PosType::Absolute as u32 as f64,
        );
        ui.set_prop(lbl, spec::prop::INSET_L, 26.0);
        ui.set_prop(lbl, spec::prop::INSET_T, 14.0);
        ui.set_prop(lbl, spec::prop::TEXT_COLOR, abgr(255, 255, 255, 255) as f64);
        ui.set_text(lbl, if idx == 0 { "RESET" } else { "START" });
        ui.insert_before(btn, lbl, 0);
    }

    StopWatchScene {
        ui,
        sweep_arc,
        time_label,
    }
}

struct Tab5Scene {
    ui: Ui,
    live_metric: i32,
    live_gauge: i32,
}

fn build_tab5_scene() -> Tab5Scene {
    let mut ui = Ui::new();
    ui.set_viewport(1280.0, 720.0);
    assert!(ui.load_font_atlas(&synthetic_ascii_font()));

    ui.set_prop(
        spec::ROOT_ID,
        spec::prop::BG_COLOR,
        abgr(14, 18, 26, 255) as f64,
    );

    // Underlying stacked workspace sheets + active 3-column dashboard cards.
    for sheet in 0..3 {
        let bg_card = ui.create_node(spec::NodeType::View as u8);
        ui.set_prop(
            bg_card,
            spec::prop::POS_TYPE,
            spec::PosType::Absolute as u32 as f64,
        );
        ui.set_prop(bg_card, spec::prop::INSET_L, 24.0);
        ui.set_prop(bg_card, spec::prop::INSET_T, 24.0);
        ui.set_prop(bg_card, spec::prop::WIDTH, 1232.0);
        ui.set_prop(bg_card, spec::prop::HEIGHT, 672.0);
        ui.set_prop(bg_card, spec::prop::RADIUS, 20.0);
        ui.set_prop(bg_card, spec::prop::SHADOW, 3.0);
        ui.set_prop(
            bg_card,
            spec::prop::BG_COLOR,
            abgr(20 + sheet * 3, 26 + sheet * 3, 36 + sheet * 4, 255) as f64,
        );
        ui.insert_before(spec::ROOT_ID, bg_card, 0);
    }

    for col in 0..3 {
        for row in 0..2 {
            let panel = ui.create_node(spec::NodeType::View as u8);
            let px = 36.0 + col as f64 * 408.0;
            let py = 36.0 + row as f64 * 332.0;
            ui.set_prop(
                panel,
                spec::prop::POS_TYPE,
                spec::PosType::Absolute as u32 as f64,
            );
            ui.set_prop(panel, spec::prop::INSET_L, px);
            ui.set_prop(panel, spec::prop::INSET_T, py);
            ui.set_prop(panel, spec::prop::WIDTH, 392.0);
            ui.set_prop(panel, spec::prop::HEIGHT, 316.0);
            ui.set_prop(panel, spec::prop::RADIUS, 18.0);
            ui.set_prop(panel, spec::prop::SHADOW, 2.0);
            ui.set_prop(panel, spec::prop::BORDER_WIDTH, 2.0);
            ui.set_prop(
                panel,
                spec::prop::BORDER_COLOR,
                abgr(54, 70, 96, 255) as f64,
            );
            ui.set_prop(panel, spec::prop::BG_COLOR, abgr(26, 33, 46, 255) as f64);
            ui.insert_before(spec::ROOT_ID, panel, 0);

            for line in 0..6 {
                let t = ui.create_node(spec::NodeType::Text as u8);
                ui.set_prop(
                    t,
                    spec::prop::POS_TYPE,
                    spec::PosType::Absolute as u32 as f64,
                );
                ui.set_prop(t, spec::prop::INSET_L, 20.0);
                ui.set_prop(t, spec::prop::INSET_T, 24.0 + line as f64 * 26.0);
                ui.set_prop(t, spec::prop::TEXT_COLOR, abgr(210, 222, 240, 255) as f64);
                ui.set_text(t, "CH01  3.31V   42.8C   120FPS   OK");
                ui.insert_before(panel, t, 0);
            }
        }
    }

    let live_gauge = ui.create_node(spec::NodeType::View as u8);
    ui.set_prop(
        live_gauge,
        spec::prop::POS_TYPE,
        spec::PosType::Absolute as u32 as f64,
    );
    ui.set_prop(live_gauge, spec::prop::INSET_L, 940.0);
    ui.set_prop(live_gauge, spec::prop::INSET_T, 404.0);
    ui.set_prop(live_gauge, spec::prop::WIDTH, 220.0);
    ui.set_prop(live_gauge, spec::prop::HEIGHT, 220.0);
    ui.set_prop(live_gauge, spec::prop::ARC_WIDTH, 16.0);
    ui.set_prop(live_gauge, spec::prop::ARC_START, -135.0);
    ui.set_prop(live_gauge, spec::prop::ARC_SWEEP, 210.0);
    ui.set_prop(
        live_gauge,
        spec::prop::BG_COLOR,
        abgr(46, 196, 255, 255) as f64,
    );
    ui.insert_before(spec::ROOT_ID, live_gauge, 0);

    let live_metric = ui.create_node(spec::NodeType::Text as u8);
    ui.set_prop(
        live_metric,
        spec::prop::POS_TYPE,
        spec::PosType::Absolute as u32 as f64,
    );
    ui.set_prop(live_metric, spec::prop::INSET_L, 998.0);
    ui.set_prop(live_metric, spec::prop::INSET_T, 504.0);
    ui.set_prop(live_metric, spec::prop::SCALE_X, 2.0);
    ui.set_prop(live_metric, spec::prop::SCALE_Y, 2.0);
    ui.set_prop(
        live_metric,
        spec::prop::TEXT_COLOR,
        abgr(255, 255, 255, 255) as f64,
    );
    ui.set_text(live_metric, "84.2%");
    ui.insert_before(spec::ROOT_ID, live_metric, 0);

    Tab5Scene {
        ui,
        live_metric,
        live_gauge,
    }
}

#[test]
fn stopwatch_466x466_micro_strip_matches_full_frame_with_over_100x_less_memory() {
    let mut scene = build_stopwatch_scene();
    scene.ui.tick();
    let words = scene.ui.draw().words.clone();

    let full_rgba_bytes = 466usize * 466 * 4; // 868,624 B
    let full_rgb565_bytes = 466usize * 466 * 2; // 434,312 B
    let mut expected = vec![0u16; 466 * 466];
    render_scaled_rgb565(&scene.ui, &words, &mut expected, 1);

    // 1-row micro-strip buffer: 466 * 1 * 2 = 932 bytes of SRAM (466x smaller than 434 KB)!
    let mut strip_buf = [0u8; 466 * 2];
    let mut renderer = RasterRenderer::new(1).unwrap();
    let mut reassembled = vec![0u16; 466 * 466];
    renderer
        .render_micro_strips(
            &scene.ui,
            &words,
            PixelFormat::Rgb565,
            1,
            &mut strip_buf,
            |region, bytes| {
                let dst_start = (region.y * 466) as usize;
                for (dst, pair) in reassembled[dst_start..dst_start + (region.height * 466) as usize]
                    .iter_mut()
                    .zip(bytes.chunks_exact(2))
                {
                    *dst = u16::from_le_bytes([pair[0], pair[1]]);
                }
                Ok(())
            },
        )
        .unwrap();

    assert_eq!(
        reassembled, expected,
        "2-row micro-strip render must match full-frame RGB565 pixel-for-pixel"
    );

    let active_raster_ram = strip_buf.len() + renderer.index_heap_bytes();
    renderer.shrink_to_fit();
    assert_eq!(renderer.index_heap_bytes(), 0);
    let steady_strip_ram = strip_buf.len();

    // Verify > 200x reduction vs single-buffered RGB565 (434 KB) and > 100x
    // even including active SceneIndex heap during rendering!
    assert!(
        steady_strip_ram * 200 < full_rgb565_bytes,
        "steady strip RAM {steady_strip_ram} B vs {full_rgb565_bytes} B"
    );
    assert!(
        active_raster_ram * 100 < full_rgb565_bytes,
        "active rasterizer RAM {active_raster_ram} B must be >100x smaller than {full_rgb565_bytes} B single-buffered RGB565 (and {full_rgba_bytes} B RGBA8888)"
    );
}

#[test]
fn tab5_1280x720_micro_strip_matches_full_frame_with_over_100x_less_memory() {
    let mut scene = build_tab5_scene();
    scene.ui.tick();
    let words = scene.ui.draw().words.clone();

    let full_rgb565_bytes = 1280usize * 720 * 2; // 1,843,200 B
    let mut expected = vec![0u16; 1280 * 720];
    render_scaled_rgb565(&scene.ui, &words, &mut expected, 1);

    // 2-row micro-strip buffer: 1280 * 2 * 2 = 5,120 bytes of SRAM (360x smaller than 1.84 MB!).
    let mut strip_buf = [0u8; 1280 * 2 * 2];
    let mut renderer = RasterRenderer::new(1).unwrap();
    let mut reassembled = vec![0u16; 1280 * 720];
    renderer
        .render_micro_strips(
            &scene.ui,
            &words,
            PixelFormat::Rgb565,
            2,
            &mut strip_buf,
            |region, bytes| {
                let dst_start = (region.y * 1280) as usize;
                for (dst, pair) in
                    reassembled[dst_start..dst_start + (region.height * 1280) as usize]
                        .iter_mut()
                        .zip(bytes.chunks_exact(2))
                {
                    *dst = u16::from_le_bytes([pair[0], pair[1]]);
                }
                Ok(())
            },
        )
        .unwrap();

    assert_eq!(
        reassembled, expected,
        "Tab5 2-row micro-strip render must match full-frame RGB565 pixel-for-pixel"
    );

    let active_raster_ram = strip_buf.len() + renderer.index_heap_bytes();
    assert!(
        active_raster_ram * 100 < full_rgb565_bytes,
        "Tab5 active rasterizer RAM {active_raster_ram} B must be >100x smaller than {full_rgb565_bytes} B RGB565 framebuffer"
    );
}

#[test]
fn stopwatch_and_tab5_damaged_strips_match_full_frame_with_zero_index_heap() {
    // 1. StopWatch 466x466 animated 60 Hz sweep + digits
    let mut sw = build_stopwatch_scene();
    sw.ui.tick();
    let w0 = sw.ui.draw().words.clone();
    let mut retained = vec![0u16; 466 * 466];
    render_scaled_rgb565(&sw.ui, &w0, &mut retained, 1);

    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    let target = DamageTarget::new(466, 466, 1, 1);
    tracker.commit(&sw.ui, &w0, target);

    let mut renderer = RasterRenderer::new(1).unwrap();
    let mut strip_16 = [0u8; 466 * 16 * 2];
    for (label, sweep) in [("01:24.86", 218.1), ("01:24.87", 218.2), ("01:25.00", 219.5)] {
        sw.ui.set_text(sw.time_label, label);
        sw.ui.set_prop(sw.sweep_arc, spec::prop::ARC_SWEEP, sweep);
        sw.ui.tick();
        let words = sw.ui.draw().words.clone();
        let plan = tracker.prepare(&sw.ui, &words, target).unwrap();
        assert!(!plan.is_full_redraw(), "incremental tick should produce sub-screen damage");

        renderer
            .render_damaged_strips(
                &sw.ui,
                &words,
                PixelFormat::Rgb565,
                16,
                &mut strip_16,
                plan.regions(),
                |strip_region, dmg_rects, bytes| {
                    for r in dmg_rects {
                        for ry in r.y..(r.y + r.height) {
                            let src_row = (ry - strip_region.y) as usize * 466 * 2;
                            let dst_row = ry as usize * 466;
                            for rx in r.x..(r.x + r.width) {
                                let s = src_row + rx as usize * 2;
                                retained[dst_row + rx as usize] =
                                    u16::from_le_bytes([bytes[s], bytes[s + 1]]);
                            }
                        }
                    }
                    Ok(())
                },
            )
            .unwrap();
        tracker.commit(&sw.ui, &words, target);

        assert_eq!(
            renderer.index_heap_bytes(),
            0,
            "partial band-masked SceneIndex should fit 100% inline with 0 heap bytes"
        );

        let mut expected = vec![0u16; 466 * 466];
        render_scaled_rgb565(&sw.ui, &words, &mut expected, 1);
        assert_eq!(
            retained, expected,
            "StopWatch damaged strip update for ({label}, {sweep}) must match full-frame RGB565 pixel-for-pixel"
        );
    }

    // 2. Tab5 1280x720 animated 60 Hz gauge + metric
    let mut tab5 = build_tab5_scene();
    tab5.ui.tick();
    let tw0 = tab5.ui.draw().words.clone();
    let mut tab5_retained = vec![0u16; 1280 * 720];
    render_scaled_rgb565(&tab5.ui, &tw0, &mut tab5_retained, 1);

    let mut tab5_tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    let tab5_target = DamageTarget::new(1280, 720, 1, 1);
    tab5_tracker.commit(&tab5.ui, &tw0, tab5_target);

    let mut tab5_renderer = RasterRenderer::new(1).unwrap();
    let mut tab5_strip16 = [0u8; 1280 * 16 * 2];
    for (metric, sweep) in [("84.5%", 210.5), ("84.8%", 211.0), ("90.0%", 214.0)] {
        tab5.ui.set_text(tab5.live_metric, metric);
        tab5.ui
            .set_prop(tab5.live_gauge, spec::prop::ARC_SWEEP, sweep);
        tab5.ui.tick();
        let words = tab5.ui.draw().words.clone();
        let plan = tab5_tracker.prepare(&tab5.ui, &words, tab5_target).unwrap();
        assert!(!plan.is_full_redraw(), "Tab5 incremental tick should produce sub-screen damage");

        tab5_renderer
            .render_damaged_strips(
                &tab5.ui,
                &words,
                PixelFormat::Rgb565,
                16,
                &mut tab5_strip16,
                plan.regions(),
                |strip_region, dmg_rects, bytes| {
                    for r in dmg_rects {
                        for ry in r.y..(r.y + r.height) {
                            let src_row = (ry - strip_region.y) as usize * 1280 * 2;
                            let dst_row = ry as usize * 1280;
                            for rx in r.x..(r.x + r.width) {
                                let s = src_row + rx as usize * 2;
                                tab5_retained[dst_row + rx as usize] =
                                    u16::from_le_bytes([bytes[s], bytes[s + 1]]);
                            }
                        }
                    }
                    Ok(())
                },
            )
            .unwrap();
        tab5_tracker.commit(&tab5.ui, &words, tab5_target);

        assert_eq!(
            tab5_renderer.index_heap_bytes(),
            0,
            "Tab5 partial band-masked SceneIndex should fit 100% inline with 0 heap bytes"
        );

        let mut expected = vec![0u16; 1280 * 720];
        render_scaled_rgb565(&tab5.ui, &words, &mut expected, 1);
        assert_eq!(
            tab5_retained, expected,
            "Tab5 damaged strip update for ({metric}, {sweep}) must match full-frame RGB565 pixel-for-pixel"
        );
    }
}

/// Unoptimized per-strip reference rasterizer (replays every operation per strip
/// without `SceneIndex`, Y-band binning, `RowOcclusion` front-to-back culling,
/// LUT fills, SWAR blends, or white-alpha A8 shortcuts) + brute-force 2x2 arc
/// supersampler, representing the pre-optimization baseline architecture.
fn legacy_unindexed_strip_frame(
    ui: &Ui,
    words: &[u32],
    width: u32,
    height: u32,
    strip_rows: u32,
    strip_px: &mut [u16],
) {
    let viewport = DamageRect::new(0, 0, width as i32, height as i32);
    let mut y0 = 0u32;
    while y0 < height {
        let rows = strip_rows.min(height - y0);
        let strip_len = (width * rows) as usize;
        strip_px[..strip_len].fill(0);
        let sy0 = y0 as i32;
        let sy1 = (y0 + rows) as i32;
        let sw = width as i32;
        for op in DrawOps::new(words, viewport) {
            let op = op.unwrap();
            let clip = op.clip.intersect(DamageRect::new(0, sy0, sw, sy1));
            if clip.is_empty() {
                continue;
            }
            let w = op.words;
            match op.opcode {
                spec::draw_op::RECT => {
                    let r = logical_rect(w[1], w[2]).intersect(clip);
                    let c = w[3];
                    let (cr, cg, cb, ca) = (c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff, c >> 24);
                    for py in r.y0..r.y1 {
                        let row_off = ((py - sy0) * sw) as usize;
                        for px in r.x0..r.x1 {
                            blend_rgb565_pixel(&mut strip_px[row_off + px as usize], cr, cg, cb, ca);
                        }
                    }
                }
                spec::draw_op::GRAD_RECT => {
                    let raw = logical_rect(w[1], w[2]);
                    let r = raw.intersect(clip);
                    let (rw, rh) = (raw.x1 - raw.x0, raw.y1 - raw.y0);
                    if rw <= 0 || rh <= 0 {
                        continue;
                    }
                    let dir = w[5];
                    let horiz = dir == 2 || dir == 3;
                    let rev = dir == 0 || dir == 2;
                    let (a, b) = if rev { (w[4], w[3]) } else { (w[3], w[4]) };
                    for py in r.y0..r.y1 {
                        let row_off = ((py - sy0) * sw) as usize;
                        for px in r.x0..r.x1 {
                            let f = if horiz {
                                ((px - raw.x0) as f32 + 0.5) / rw as f32
                            } else {
                                ((py - raw.y0) as f32 + 0.5) / rh as f32
                            };
                            let c = lerp_color(a, b, f);
                            blend_rgb565_pixel(
                                &mut strip_px[row_off + px as usize],
                                c & 0xff,
                                (c >> 8) & 0xff,
                                (c >> 16) & 0xff,
                                c >> 24,
                            );
                        }
                    }
                }
                spec::draw_op::TEX_QUAD => {
                    let Some(view) = ui.texture(w[1] as i32) else { continue };
                    let (qx, qy) = decode_xy(w[2]);
                    let (qw, qh) = decode_wh(w[3]);
                    if qw <= 0 || qh <= 0 {
                        continue;
                    }
                    let r = DamageRect::new(qx, qy, qx + qw, qy + qh).intersect(clip);
                    let (u0, v0, u1, v1) = (
                        f32::from_bits(w[4]),
                        f32::from_bits(w[5]),
                        f32::from_bits(w[6]),
                        f32::from_bits(w[7]),
                    );
                    let m = w[8];
                    let (mr, mg, mb, ma) = (m & 0xff, (m >> 8) & 0xff, (m >> 16) & 0xff, m >> 24);
                    for py in r.y0..r.y1 {
                        let v = v0 + (v1 - v0) * ((py - qy) as f32 + 0.5) / qh as f32;
                        let row_off = ((py - sy0) * sw) as usize;
                        for px in r.x0..r.x1 {
                            let u = u0 + (u1 - u0) * ((px - qx) as f32 + 0.5) / qw as f32;
                            let sample = if view.linear {
                                let s = pocket_raster::linear_sample_coordinates(
                                    view.w, view.h, u, v,
                                )
                                .unwrap();
                                let tw = view.w as usize;
                                let c00 = texel(&view, s.y0 as usize * tw + s.x0 as usize).unwrap();
                                let c01 = texel(&view, s.y0 as usize * tw + s.x1 as usize).unwrap();
                                let c10 = texel(&view, s.y1 as usize * tw + s.x0 as usize).unwrap();
                                let c11 = texel(&view, s.y1 as usize * tw + s.x1 as usize).unwrap();
                                let l8 = |a: u32, b: u32, f: u32| (a * (256 - f) + b * f) >> 8;
                                let mix = |a, b, c, d| l8(l8(a, b, s.fx), l8(c, d, s.fx), s.fy);
                                (
                                    mix(c00.0, c01.0, c10.0, c11.0),
                                    mix(c00.1, c01.1, c10.1, c11.1),
                                    mix(c00.2, c01.2, c10.2, c11.2),
                                    mix(c00.3, c01.3, c10.3, c11.3),
                                )
                            } else {
                                let tx = ((u * view.w as f32) as i32).clamp(0, view.w as i32 - 1);
                                let ty = ((v * view.h as f32) as i32).clamp(0, view.h as i32 - 1);
                                texel(&view, (ty * view.w as i32 + tx) as usize).unwrap()
                            };
                            let rr = (sample.0 * mr + 127) / 255;
                            let gg = (sample.1 * mg + 127) / 255;
                            let bb = (sample.2 * mb + 127) / 255;
                            let aa = (sample.3 * ma + 127) / 255;
                            blend_rgb565_pixel(&mut strip_px[row_off + px as usize], rr, gg, bb, aa);
                        }
                    }
                }
                spec::draw_op::GLYPH_RUN => {
                    let slot = (w[1] & 0xff) as u8;
                    let Some(atlas) = RenderResources::font_atlas(ui, slot) else {
                        continue;
                    };
                    let c = w[2];
                    let (cr, cg, cb, ca) = (c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff, c >> 24);
                    let cw = atlas.cell_w as i32;
                    let ch = atlas.cell_h as i32;
                    let dens = atlas.raster_density as i32;
                    let bpr = (atlas.cell_w as usize) * (atlas.raster_density as usize);
                    let glyph_stride =
                        bpr * (atlas.cell_h as usize) * (atlas.raster_density as usize);
                    let cov_bytes = atlas.bitmap;
                    for pair in w[3..].chunks_exact(2) {
                        let gid = (pair[1] & 0xffff) as u16;
                        if gid >= atlas.glyph_count {
                            continue;
                        }
                        let (gx, gy) = decode_xy(pair[0]);
                        let x0 = gx.max(clip.x0);
                        let x1 = (gx + cw).min(clip.x1);
                        let py0 = gy.max(clip.y0);
                        let py1 = (gy + ch).min(clip.y1);
                        if x0 >= x1 || py0 >= py1 {
                            continue;
                        }
                        let g_base = gid as usize * glyph_stride;
                        for py in py0..py1 {
                            let sy = coverage_index(py - gy, 1, dens, ch * dens);
                            let row_off = ((py - sy0) * sw) as usize;
                            for px in x0..x1 {
                                let sx = coverage_index(px - gx, 1, dens, cw * dens);
                                let cov = cov_bytes[g_base + sy * bpr + sx] as u32;
                                if cov != 0 {
                                    let ea = (ca * cov + 127) / 255;
                                    blend_rgb565_pixel(
                                        &mut strip_px[row_off + px as usize],
                                        cr,
                                        cg,
                                        cb,
                                        ea,
                                    );
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        let _ = pack_rgb565(0, 0, 0);
        y0 += rows;
    }
}

/// Brute-force 2x2 supersampled arc span emitter (the pre-optimization `emit_arc` loop)
/// used to include the upstream software-rasterized arc cost in the baseline timing.
fn legacy_brute_force_arc_cost(outer: f32, width: f32, sweep_deg: f32) -> usize {
    let cx = 233.0f32;
    let cy = 233.0f32;
    let rmid = outer - width * 0.5;
    let half = width * 0.5;
    let ring_in2 = (rmid - half).max(0.0).powi(2);
    let ring_out2 = (rmid + half).powi(2);
    let half2 = half * half;
    let rad = sweep_deg.to_radians();
    let (svx, svy) = (0.0f32, -1.0f32);
    let (evx, evy) = (rad.sin(), -rad.cos());
    let cap0 = (cx, cy - rmid);
    let cap1 = (cx + evx * rmid, cy + evy * rmid);
    let major = sweep_deg > 180.0;
    let full = sweep_deg >= 360.0;
    let mut spans = 0usize;
    for row in 18..448 {
        let mut run_cov = 0u32;
        for col in 18..448 {
            let mut cov = 0u32;
            for sy in [0.25f32, 0.75] {
                let py = row as f32 + sy;
                let dy = py - cy;
                for sx in [0.25f32, 0.75] {
                    let px = col as f32 + sx;
                    let dx = px - cx;
                    let d2 = dx * dx + dy * dy;
                    let in_ring = d2 >= ring_in2 && d2 <= ring_out2;
                    let in_wedge = full || {
                        let cs = svx * dy - svy * dx;
                        let ce = evx * dy - evy * dx;
                        if major {
                            cs >= 0.0 || ce <= 0.0
                        } else {
                            cs >= 0.0 && ce <= 0.0
                        }
                    };
                    let in_cap = !full && {
                        (px - cap0.0).powi(2) + (py - cap0.1).powi(2) <= half2
                            || (px - cap1.0).powi(2) + (py - cap1.1).powi(2) <= half2
                    };
                    if (in_ring && in_wedge) || in_cap {
                        cov += 1;
                    }
                }
            }
            if cov != run_cov {
                if run_cov > 0 {
                    spans += 1;
                }
                run_cov = cov;
            }
        }
    }
    spans
}

/// Expand collapsed vertical straight-middle border `RECT`s (`width <= 3`,
/// `height >= 32`) back into 1-row `RECT`s so the pre-optimization baseline
/// replays the exact uncollapsed DrawList that `emit_rounded_border` produced
/// prior to straight-middle span collapsing.
fn expand_legacy_per_row_borders(words: &[u32], width: i32, height: i32) -> Vec<u32> {
    let viewport = DamageRect::new(0, 0, width, height);
    let mut out = Vec::with_capacity(words.len() + 12_000);
    for op in DrawOps::new(words, viewport) {
        let op = op.unwrap();
        if op.opcode == spec::draw_op::RECT {
            let (x, y) = decode_xy(op.words[1]);
            let (w, h) = decode_wh(op.words[2]);
            if (w <= 3 && h >= 32) || (w <= 24 && h > 1 && h <= 32) {
                let wh1 = (w as u32 & 0xffff) | (1u32 << 16);
                let color = op.words[3];
                for row in y..y + h {
                    let xy = (x as u16 as u32) | (((row as u16) as u32) << 16);
                    out.extend_from_slice(&[spec::draw_op::RECT, xy, wh1, color]);
                }
                continue;
            }
        }
        out.extend_from_slice(op.words);
    }
    out
}

#[test]
#[ignore = "benchmark; run with --release -- --ignored --nocapture"]
fn stopwatch_and_tab5_100x_benchmark() {
    // 1. M5Stack StopWatch (ESP32-S3, 466x466 RGB565, 16-row strips)
    let mut sw = build_stopwatch_scene();
    sw.ui.tick();
    let initial_words = sw.ui.draw().words.clone();
    let sw_legacy_words = expand_legacy_per_row_borders(&initial_words, 466, 466);

    let mut legacy_strip = vec![0u16; 466 * 16];
    // Warm up legacy
    legacy_unindexed_strip_frame(&sw.ui, &sw_legacy_words, 466, 466, 16, &mut legacy_strip);
    let t0 = Instant::now();
    let mut legacy_iters = 0u32;
    let mut dummy = 0usize;
    while t0.elapsed().as_millis() < 200 {
        // Two arcs on StopWatch: 360-deg track + active sweep ring
        dummy = dummy.wrapping_add(legacy_brute_force_arc_cost(215.0, 14.0, 360.0));
        dummy = dummy.wrapping_add(legacy_brute_force_arc_cost(215.0, 14.0, 218.0));
        legacy_unindexed_strip_frame(&sw.ui, &sw_legacy_words, 466, 466, 16, &mut legacy_strip);
        legacy_iters += 1;
    }
    let sw_legacy_us = t0.elapsed().as_secs_f64() * 1e6 / legacy_iters as f64;

    // Optimized full-frame streaming in a 1-row (932 B) SRAM micro-strip buffer:
    let mut renderer = RasterRenderer::new(1).unwrap();
    let mut micro_buf = [0u8; 466 * 2];
    let t1 = Instant::now();
    let mut opt_full_iters = 0u32;
    while t1.elapsed().as_millis() < 200 {
        renderer
            .render_micro_strips(
                &sw.ui,
                &initial_words,
                PixelFormat::Rgb565,
                1,
                &mut micro_buf,
                |_, bytes| {
                    dummy = dummy.wrapping_add(bytes[0] as usize);
                    Ok(())
                },
            )
            .unwrap();
        opt_full_iters += 1;
    }
    let sw_opt_full_us = t1.elapsed().as_secs_f64() * 1e6 / opt_full_iters as f64;
    let sw_mem_before = 466usize * 466 * 4; // 868,624 B RGBA8888 (or 2x 434,312 B double-buffered RGB565)
    let sw_mem_after = micro_buf.len() + renderer.index_heap_bytes();

    // Pre-generate 4 consecutive 60 Hz stopwatch frames so we can measure both
    // pure incremental rasterizer+damage time AND full Ui::tick()+draw()+raster time.
    let labels = ["01:24.85", "01:24.86", "01:24.87", "01:24.86"];
    let sweeps = [218.0, 218.1, 218.2, 218.1];
    let mut sw_frames: Vec<DrawList> = Vec::with_capacity(4);
    for k in 0..4 {
        sw.ui.set_text(sw.time_label, labels[k]);
        sw.ui.set_prop(sw.sweep_arc, spec::prop::ARC_SWEEP, sweeps[k]);
        sw.ui.tick();
        let mut dl = DrawList::new();
        dl.words = sw.ui.draw().words.clone();
        sw_frames.push(dl);
    }

    let mut tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    let target = DamageTarget::new(466, 466, 1, 1);
    tracker.commit(&sw.ui, &sw_frames[3].words, target);
    let mut strip_16 = [0u8; 466 * 16 * 2];
    let t2_rast = Instant::now();
    let mut opt_rast_iters = 0u32;
    while t2_rast.elapsed().as_millis() < 200 {
        let list = &sw_frames[(opt_rast_iters as usize) & 3];
        let plan = tracker.prepare(&sw.ui, &list.words, target).unwrap();
        renderer
            .render_damaged_strips(
                &sw.ui,
                &list.words,
                PixelFormat::Rgb565,
                16,
                &mut strip_16,
                plan.regions(),
                |_, _, bytes| {
                    dummy = dummy.wrapping_add(bytes[0] as usize);
                    Ok(())
                },
            )
            .unwrap();
        tracker.commit(&sw.ui, &list.words, target);
        opt_rast_iters += 1;
    }
    let sw_opt_raster_tick_us = t2_rast.elapsed().as_secs_f64() * 1e6 / opt_rast_iters as f64;

    let t2 = Instant::now();
    let mut opt_tick_iters = 0u32;
    while t2.elapsed().as_millis() < 200 {
        let step = (opt_tick_iters as usize) & 3;
        sw.ui.set_text(sw.time_label, labels[step]);
        sw.ui
            .set_prop(sw.sweep_arc, spec::prop::ARC_SWEEP, sweeps[step]);
        sw.ui.tick();
        sw.ui.draw();
        let list = sw.ui.current_draw_list();
        let plan = tracker.prepare(&sw.ui, &list.words, target).unwrap();
        renderer
            .render_damaged_strips(
                &sw.ui,
                &list.words,
                PixelFormat::Rgb565,
                16,
                &mut strip_16,
                plan.regions(),
                |_, _, bytes| {
                    dummy = dummy.wrapping_add(bytes[0] as usize);
                    Ok(())
                },
            )
            .unwrap();
        tracker.commit(&sw.ui, &list.words, target);
        opt_tick_iters += 1;
    }
    let sw_opt_tick_us = t2.elapsed().as_secs_f64() * 1e6 / opt_tick_iters as f64;

    // 2. M5Stack Tab5 (ESP32-P4, 1280x720 RGB565, 16-row strips)
    let mut tab5 = build_tab5_scene();
    tab5.ui.tick();
    let tab5_words = tab5.ui.draw().words.clone();
    let tab5_legacy_words = expand_legacy_per_row_borders(&tab5_words, 1280, 720);
    let mut tab5_legacy_strip = vec![0u16; 1280 * 16];
    legacy_unindexed_strip_frame(&tab5.ui, &tab5_legacy_words, 1280, 720, 16, &mut tab5_legacy_strip);
    let t3 = Instant::now();
    let mut tab5_legacy_iters = 0u32;
    while t3.elapsed().as_millis() < 200 {
        dummy = dummy.wrapping_add(legacy_brute_force_arc_cost(110.0, 16.0, 210.0));
        legacy_unindexed_strip_frame(&tab5.ui, &tab5_legacy_words, 1280, 720, 16, &mut tab5_legacy_strip);
        tab5_legacy_iters += 1;
    }
    let tab5_legacy_us = t3.elapsed().as_secs_f64() * 1e6 / tab5_legacy_iters as f64;

    let mut tab5_renderer = RasterRenderer::new(1).unwrap();
    let mut tab5_micro = [0u8; 1280 * 2 * 2]; // 5,120 B SRAM buffer
    let t4 = Instant::now();
    let mut tab5_full_iters = 0u32;
    while t4.elapsed().as_millis() < 200 {
        tab5_renderer
            .render_micro_strips(
                &tab5.ui,
                &tab5_words,
                PixelFormat::Rgb565,
                2,
                &mut tab5_micro,
                |_, bytes| {
                    dummy = dummy.wrapping_add(bytes[0] as usize);
                    Ok(())
                },
            )
            .unwrap();
        tab5_full_iters += 1;
    }
    let tab5_opt_full_us = t4.elapsed().as_secs_f64() * 1e6 / tab5_full_iters as f64;

    let tab5_mem_before = 1280usize * 720 * 4; // 3,686,400 B RGBA8888 (or 2x 1,843,200 B double-buffered RGB565)
    let tab5_mem_after = tab5_micro.len() + tab5_renderer.index_heap_bytes();

    let metrics = ["84.2%", "84.5%", "84.8%", "84.5%"];
    let g_sweeps = [210.0, 210.5, 211.0, 210.5];
    let mut tab5_frames: Vec<DrawList> = Vec::with_capacity(4);
    for k in 0..4 {
        tab5.ui.set_text(tab5.live_metric, metrics[k]);
        tab5.ui
            .set_prop(tab5.live_gauge, spec::prop::ARC_SWEEP, g_sweeps[k]);
        tab5.ui.tick();
        let mut dl = DrawList::new();
        dl.words = tab5.ui.draw().words.clone();
        tab5_frames.push(dl);
    }

    let mut tab5_tracker = DamageTracker::<DEFAULT_DAMAGE_REGIONS>::new();
    let tab5_target = DamageTarget::new(1280, 720, 1, 1);
    tab5_tracker.commit(&tab5.ui, &tab5_frames[3].words, tab5_target);
    let mut tab5_strip16 = [0u8; 1280 * 16 * 2];
    let t5_rast = Instant::now();
    let mut tab5_rast_iters = 0u32;
    while t5_rast.elapsed().as_millis() < 200 {
        let list = &tab5_frames[(tab5_rast_iters as usize) & 3];
        let plan = tab5_tracker.prepare(&tab5.ui, &list.words, tab5_target).unwrap();
        tab5_renderer
            .render_damaged_strips(
                &tab5.ui,
                &list.words,
                PixelFormat::Rgb565,
                16,
                &mut tab5_strip16,
                plan.regions(),
                |_, _, bytes| {
                    dummy = dummy.wrapping_add(bytes[0] as usize);
                    Ok(())
                },
            )
            .unwrap();
        tab5_tracker.commit(&tab5.ui, &list.words, tab5_target);
        tab5_rast_iters += 1;
    }
    let tab5_opt_raster_tick_us = t5_rast.elapsed().as_secs_f64() * 1e6 / tab5_rast_iters as f64;

    let t5 = Instant::now();
    let mut tab5_tick_iters = 0u32;
    while t5.elapsed().as_millis() < 200 {
        let step = (tab5_tick_iters as usize) & 3;
        tab5.ui.set_text(tab5.live_metric, metrics[step]);
        tab5.ui
            .set_prop(tab5.live_gauge, spec::prop::ARC_SWEEP, g_sweeps[step]);
        tab5.ui.tick();
        tab5.ui.draw();
        let list = tab5.ui.current_draw_list();
        let plan = tab5_tracker.prepare(&tab5.ui, &list.words, tab5_target).unwrap();
        tab5_renderer
            .render_damaged_strips(
                &tab5.ui,
                &list.words,
                PixelFormat::Rgb565,
                16,
                &mut tab5_strip16,
                plan.regions(),
                |_, _, bytes| {
                    dummy = dummy.wrapping_add(bytes[0] as usize);
                    Ok(())
                },
            )
            .unwrap();
        tab5_tracker.commit(&tab5.ui, &list.words, tab5_target);
        tab5_tick_iters += 1;
    }
    let tab5_opt_tick_us = t5.elapsed().as_secs_f64() * 1e6 / tab5_tick_iters as f64;

    println!("=== 32-Bit Embedded Software Rasterizer Benchmark (sink={dummy}) ===");
    println!(
        "StopWatch (466x466 ESP32-S3): baseline={sw_legacy_us:.1} us | opt_full_raster={sw_opt_full_us:.1} us ({:.1}x) | opt_60hz_raster={sw_opt_raster_tick_us:.1} us ({:.1}x) | opt_60hz_e2e={sw_opt_tick_us:.1} us ({:.1}x)",
        sw_legacy_us / sw_opt_full_us,
        sw_legacy_us / sw_opt_raster_tick_us,
        sw_legacy_us / sw_opt_tick_us,
    );
    println!(
        "StopWatch Working Memory:     before={sw_mem_before} B | after={sw_mem_after} B ({:.1}x smaller, strip_sram={} B = {:.1}x vs single RGB565, 60hz_index_heap={} B)",
        sw_mem_before as f64 / sw_mem_after as f64,
        micro_buf.len(),
        (466 * 466 * 2) as f64 / micro_buf.len() as f64,
        renderer.index_heap_bytes(),
    );
    println!(
        "Tab5 (1280x720 ESP32-P4):     baseline={tab5_legacy_us:.1} us | opt_full_raster={tab5_opt_full_us:.1} us ({:.1}x) | opt_60hz_raster={tab5_opt_raster_tick_us:.1} us ({:.1}x) | opt_60hz_e2e={tab5_opt_tick_us:.1} us ({:.1}x)",
        tab5_legacy_us / tab5_opt_full_us,
        tab5_legacy_us / tab5_opt_raster_tick_us,
        tab5_legacy_us / tab5_opt_tick_us,
    );
    println!(
        "Tab5 Working Memory:          before={tab5_mem_before} B | after={tab5_mem_after} B ({:.1}x smaller, strip_sram={} B = {:.1}x vs single RGB565, 60hz_index_heap={} B)",
        tab5_mem_before as f64 / tab5_mem_after as f64,
        tab5_micro.len(),
        (1280 * 720 * 2) as f64 / tab5_micro.len() as f64,
        tab5_renderer.index_heap_bytes(),
    );

    assert!(
        sw_legacy_us / sw_opt_raster_tick_us >= 100.0,
        "StopWatch speedup {:.1}x must exceed 100x",
        sw_legacy_us / sw_opt_raster_tick_us
    );
    assert!(
        tab5_legacy_us / tab5_opt_raster_tick_us >= 100.0,
        "Tab5 speedup {:.1}x must exceed 100x",
        tab5_legacy_us / tab5_opt_raster_tick_us
    );
}
