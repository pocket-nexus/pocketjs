use pocket_drivers::{DamageRect, FontView};
use pocket_render::glyph_pages::{
    blend_glyph_run, fill_mask_rect, FontPages, GlyphPageLayout, GlyphSource, MAX_PAGES,
};

fn font(bitmap: &[u8], w: u32, h: u32, count: u16) -> FontView<'_> {
    FontView {
        bitmap,
        cell_w: w,
        cell_h: h,
        raster_density: 1,
        glyph_count: count,
    }
}

#[test]
fn a8_expansion_has_transparent_guards_and_exact_cell_pixels() {
    let view = font(&[10, 20, 30, 40, 50, 60, 70, 80], 2, 2, 2);
    let page = GlyphPageLayout::with_limit(view, 1, 8).unwrap();
    assert_eq!((page.width(), page.height(), page.count()), (8, 4, 2));
    let mut output = [99; 34];
    assert!(page.expand_a8(view, &mut output));
    assert_eq!(
        &output[..32],
        &[
            0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 0, 0, 50, 60, 0, 0, 30, 40, 0, 0, 70, 80, 0, 0, 0,
            0, 0, 0, 0, 0, 0
        ]
    );
    assert_eq!(&output[32..], &[99, 99]);
    let sampler = page.sampler(17);
    assert!(sampler.contains(1));
    assert!(!sampler.contains(2));
    assert_eq!(sampler.uv(1), [5.0 / 8.0, 0.25, 7.0 / 8.0, 0.75]);
    let mut short = [99; 31];
    assert!(!page.expand_a8(view, &mut short));
    assert_eq!(short, [99; 31]);
}

#[test]
fn a_growing_page_gains_cells_without_moving_the_others() {
    let bitmap: Vec<u8> = (0..2 * 3 * 40).map(|n| n as u8 + 1).collect();
    // 32 texels hold 8 cells of 4 across and 6 of 5 down: 47 glyphs a page.
    let page = |count| GlyphPageLayout::growing(font(&bitmap, 2, 3, count), 0, 33).unwrap();
    let at = |count| {
        let page = page(count);
        let mut texels = vec![0; page.coverage_bytes()];
        assert!(page.expand_a8(font(&bitmap, 2, 3, count), &mut texels));
        (page, texels)
    };
    let (small, before) = at(3);
    assert_eq!((small.width(), small.height(), small.count()), (32, 8, 3));
    assert_eq!(page(7).height(), 8, "a full row of cells");
    assert_eq!(page(8).height(), 16, "the first glyph of the second row");
    let (tall, after) = at(40);
    assert_eq!((tall.width(), tall.height()), (32, 32));
    assert_eq!(small.sampler(0).uv(2)[0], tall.sampler(0).uv(2)[0]);
    assert_eq!(
        small.sampler(0).uv(2)[1] * 8.0,
        tall.sampler(0).uv(2)[1] * 32.0
    );
    for y in 0..5 {
        assert_eq!(before[y * 32..y * 32 + 16], after[y * 32..y * 32 + 16]);
    }

    // The cells written one row at a time are the page's own.
    let mut texels = vec![0; tall.coverage_bytes()];
    texels[..before.len()].copy_from_slice(&before);
    let (mut from, mut places) = (small.count(), Vec::new());
    let mut cells = Vec::new();
    while let Some((place, next)) = tall.expand_cells(font(&bitmap, 2, 3, 40), from, &mut cells) {
        let [x, y, w, h] = place.map(|n| n as usize);
        for row in 0..h {
            let to = (y + row) * 32 + x;
            texels[to..to + w].copy_from_slice(&cells[row * w..(row + 1) * w]);
        }
        places.push(place);
        from = next;
    }
    assert_eq!(texels, after);
    assert_eq!(places[..2], [[16, 0, 16, 5], [0, 5, 32, 5]]);
    assert_eq!(from, 40);
    assert!(tall
        .expand_cells(font(&bitmap, 2, 3, 40), 40, &mut cells)
        .is_none());
    assert_eq!(
        tall.white_uv(),
        None,
        "a cell of 4 texels has no opaque patch"
    );
    let wide = GlyphPageLayout::growing(font(&[0; 32], 4, 4, 2), 1, 32).unwrap();
    assert_eq!(wide.white_uv(), Some([3.0 / 32.0, 3.0 / 8.0]));
}

#[test]
fn incomplete_or_overflowing_font_storage_is_rejected() {
    assert!(GlyphSource::from_font(font(&[1, 2, 3], 2, 2, 1), 0).is_none());
    let mut bad = font(&[], u32::MAX, 2, 1);
    bad.raster_density = 2;
    assert!(GlyphSource::from_font(bad, 0).is_none());
    assert!(GlyphPageLayout::with_limit(font(&[1], 1, 1, 1), 0, 2).is_none());
}

#[test]
fn a8_mask_preserves_strip_origin_clip_and_painter_alpha() {
    let view = font(&[255, 128, 64, 0], 2, 2, 1);
    let mut mask = [0; 8];
    let xy = 10u32 | (20 << 16);
    assert!(blend_glyph_run(
        view,
        &[xy, 0, xy, 0],
        &mut mask,
        4,
        [9, 20],
        DamageRect::new(10, 20, 12, 22),
        1,
        128
    ));
    assert_eq!(mask, [0, 192, 112, 0, 0, 60, 0, 0]);
    assert!(!fill_mask_rect(&mut mask, 4, 3, 0, 2, 1, 9));
    assert_eq!(mask, [0, 192, 112, 0, 0, 60, 0, 0]);
}

#[test]
fn compressed_psp_pages_use_original_stride_and_abgr4444_rounding() {
    let view = font(&[0, 8, 9, 255, 17, 128, 254, 255], 4, 1, 2);
    let source = GlyphSource::new(view, 3, 3).unwrap();
    let mut cache = FontPages::default();
    let (page, _) = cache.get(source, 7, 0, 100).unwrap();
    assert_eq!(page.cell_width, 3);
    let pixels = unsafe {
        std::slice::from_raw_parts(page.pixels.as_ptr() as *const u16, page.pixels.len() * 8)
    };
    assert_eq!(&pixels[..6], &[0, 0, 0x1fff, 0x1fff, 0x8fff, 0xffff]);
}

#[test]
fn psp_pages_keep_both_displays_and_versions_pinned_until_individual_retirement() {
    let data = vec![255; 64 * 128];
    let source = GlyphSource::from_font(font(&data, 64, 128, 1), 0).unwrap();
    let mut cache = FontPages::default();
    for revision in 0..MAX_PAGES as u64 {
        cache.get(source, revision, 0, 100 + revision).unwrap();
    }
    cache.get(source, 0, 0, 200).unwrap();
    assert!(cache.get(source, 99, 0, 999).is_none());
    cache.retire(100);
    assert!(cache.get(source, 99, 0, 999).is_none());
    cache.retire(200);
    assert!(cache.get(source, 99, 0, 999).is_some());
    assert!(cache.resident_bytes() <= MAX_PAGES * 64 * 128 * 2);
}

#[test]
fn scaled_placement_overflow_is_rejected_before_mask_writes() {
    let mut mask = [33; 4];
    let clip = DamageRect::new(0, 0, 2, 2);
    assert!(!blend_glyph_run(
        font(&[], u32::MAX, 1, 0),
        &[0, 0],
        &mut mask,
        2,
        [0, 0],
        clip,
        u32::MAX,
        255
    ));
    assert!(!blend_glyph_run(
        font(&[], 1 << 31, 1, 0),
        &[32767, 0],
        &mut mask,
        2,
        [0, 0],
        clip,
        u32::MAX,
        255
    ));
    assert_eq!(mask, [33; 4]);
}
