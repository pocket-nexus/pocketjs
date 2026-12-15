//! C ABI bridge for lock-free multi-core software band rendering on ESP-IDF.
//!
//! These symbols live in `pocket-idf-runtime` (`libpocket_idf_runtime.a`) so
//! the platform-neutral `pocket-archive` SDK ABI stays untouched while
//! `platforms/esp-idf/pocket_render_lanes` drives multi-core band stealing from
//! FreeRTOS tasks.
#![allow(clippy::missing_safety_doc)]

extern crate alloc;

use alloc::{boxed::Box, vec::Vec};
use core::{mem::align_of, ptr};
use pocket_drivers::{
    abi::{
        borrowed, pixel_format, rect, writable, AdapterError, CResources, PocketDrawList,
        PocketFrameInput, PocketRect, PocketRendererDescriptor, PocketSurface, PocketTarget,
        POCKET_PIXEL_FORMAT_ARGB8888, POCKET_PIXEL_FORMAT_RGB565, POCKET_PIXEL_FORMAT_RGBA8888,
        POCKET_STATUS_FAILED, POCKET_STATUS_INVALID, POCKET_STATUS_OK, POCKET_STATUS_UNSUPPORTED,
        POCKET_SYNC_IMMEDIATE, POCKET_TARGET_CPU_VISIBLE,
    },
    Rect, RenderError, Surface,
};
use pocket_raster::{ParallelBandPlan, RasterRenderer};

static SOFTWARE_FORMATS: [u32; 3] = [
    POCKET_PIXEL_FORMAT_RGBA8888,
    POCKET_PIXEL_FORMAT_ARGB8888,
    POCKET_PIXEL_FORMAT_RGB565,
];

/// Opaque per-renderer state shared between the coordinator core (exclusive
/// `&mut` during `prepare`/`finish`) and worker cores (shared `&` during
/// `run_job`).
pub struct PocketIdfSoftwareLanes {
    renderer: RasterRenderer,
    plan: ParallelBandPlan,
    damage: Vec<Rect>,
    pixels_ptr: *mut u8,
    pixels_len: usize,
}

// SAFETY: `pixels_ptr` is only dereferenced inside `pocket_idf_software_lanes_run_job`
// over strictly disjoint `(offset, len)` byte intervals per `job_index` while the
// C caller holds exclusive frame ownership between `prepare` and `finish`.
unsafe impl Send for PocketIdfSoftwareLanes {}
unsafe impl Sync for PocketIdfSoftwareLanes {}

fn render_status(error: RenderError) -> AdapterError {
    match error {
        RenderError::Unsupported => AdapterError::Unsupported,
        RenderError::InvalidFrame => AdapterError::Invalid,
        _ => AdapterError::Failed,
    }
}

unsafe fn collect_damage(
    pointer: *const PocketRect,
    count: usize,
    out: &mut Vec<Rect>,
) -> Result<(), AdapterError> {
    out.clear();
    if count == 0 {
        return Ok(());
    }
    if pointer.is_null() || !(pointer as usize).is_multiple_of(align_of::<PocketRect>()) {
        return Err(AdapterError::Invalid);
    }
    out.try_reserve(count).map_err(|_| AdapterError::Failed)?;
    let mut cursor = pointer.cast::<u8>();
    for _ in 0..count {
        let record =
            unsafe { PocketRect::read_prefix(cursor.cast()) }.ok_or(AdapterError::Invalid)?;
        if !record.struct_size.is_multiple_of(align_of::<PocketRect>())
            || record.x.checked_add(record.width).is_none()
            || record.y.checked_add(record.height).is_none()
        {
            return Err(AdapterError::Invalid);
        }
        if record.width != 0 && record.height != 0 {
            out.push(Rect::new(record.x, record.y, record.width, record.height));
        }
        cursor = cursor.wrapping_add(record.struct_size);
    }
    Ok(())
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_create(
    scale: u32,
) -> *mut PocketIdfSoftwareLanes {
    let Ok(renderer) = RasterRenderer::new(scale) else {
        return ptr::null_mut();
    };
    let layout = core::alloc::Layout::new::<PocketIdfSoftwareLanes>();
    let raw = unsafe { alloc::alloc::alloc(layout).cast::<PocketIdfSoftwareLanes>() };
    if raw.is_null() {
        return ptr::null_mut();
    }
    unsafe {
        raw.write(PocketIdfSoftwareLanes {
            renderer,
            plan: ParallelBandPlan::new(),
            damage: Vec::new(),
            pixels_ptr: ptr::null_mut(),
            pixels_len: 0,
        });
    }
    raw
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_destroy(lanes: *mut PocketIdfSoftwareLanes) {
    if lanes.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(lanes));
    }
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_shrink_to_fit(
    lanes: *mut PocketIdfSoftwareLanes,
) {
    let Some(state) = (unsafe { lanes.as_mut() }) else {
        return;
    };
    state.pixels_ptr = ptr::null_mut();
    state.pixels_len = 0;
    state.damage.clear();
    state.damage.shrink_to_fit();
    state.plan.shrink_to_fit();
    state.renderer.shrink_to_fit();
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_descriptor(
    lanes: *const PocketIdfSoftwareLanes,
    out: *mut PocketRendererDescriptor,
) -> i32 {
    if lanes.is_null() || out.is_null() {
        return POCKET_STATUS_INVALID;
    }
    let value = PocketRendererDescriptor {
        pixel_formats: SOFTWARE_FORMATS.as_ptr(),
        pixel_format_count: SOFTWARE_FORMATS.len(),
        target_kind: POCKET_TARGET_CPU_VISIBLE,
        synchronization: POCKET_SYNC_IMMEDIATE,
        draw_list_version: pocket_spec::DRAW_LIST_VERSION,
        ..PocketRendererDescriptor::empty()
    };
    if unsafe { value.write_prefix(out) } {
        POCKET_STATUS_OK
    } else {
        POCKET_STATUS_INVALID
    }
}

unsafe fn prepare_inner(
    lanes: *mut PocketIdfSoftwareLanes,
    input: *const PocketFrameInput,
    band_rows: u32,
    out_jobs: *mut u32,
) -> Result<(), AdapterError> {
    let state = unsafe { lanes.as_mut() }.ok_or(AdapterError::Invalid)?;
    state.pixels_ptr = ptr::null_mut();
    state.pixels_len = 0;
    if out_jobs.is_null() {
        return Err(AdapterError::Invalid);
    }
    unsafe {
        *out_jobs = 0;
    }

    let frame = unsafe { PocketFrameInput::read_prefix(input) }.ok_or(AdapterError::Invalid)?;
    let list = unsafe { PocketDrawList::read_prefix(frame.list) }.ok_or(AdapterError::Invalid)?;
    if list.version != pocket_spec::DRAW_LIST_VERSION {
        return Err(AdapterError::Unsupported);
    }
    let target = unsafe { PocketTarget::read_prefix(frame.target) }.ok_or(AdapterError::Invalid)?;
    if target.kind != POCKET_TARGET_CPU_VISIBLE {
        return Err(AdapterError::Unsupported);
    }
    let format = pixel_format(target.pixel_format)?;
    let raw = unsafe { PocketSurface::read_prefix(target.surface) }.ok_or(AdapterError::Invalid)?;
    let region = unsafe { rect(raw.region) }?;
    if region != unsafe { rect(target.region) }? || raw.pixel_format != target.pixel_format {
        return Err(AdapterError::Invalid);
    }
    let surface = Surface::new(
        unsafe { writable(raw.pixels, raw.byte_length) }?,
        region,
        raw.stride_bytes,
        format,
    )
    .map_err(|_| AdapterError::Invalid)?;
    let resources = unsafe { CResources::new(frame.resources) }?;
    let words = unsafe { borrowed(list.words, list.word_count) }?;
    unsafe { collect_damage(frame.damage, frame.damage_count, &mut state.damage) }?;

    let jobs = state
        .renderer
        .prepare_parallel_bands(
            &mut state.plan,
            &resources,
            words,
            &surface,
            &state.damage,
            band_rows,
        )
        .map_err(render_status)?;
    let jobs_u32 = u32::try_from(jobs).map_err(|_| AdapterError::Failed)?;
    drop(surface);

    if jobs_u32 > 0 {
        state.pixels_ptr = raw.pixels;
        state.pixels_len = raw.byte_length;
    }
    unsafe {
        *out_jobs = jobs_u32;
    }
    Ok(())
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_prepare(
    lanes: *mut PocketIdfSoftwareLanes,
    input: *const PocketFrameInput,
    band_rows: u32,
    out_jobs: *mut u32,
) -> i32 {
    unsafe { prepare_inner(lanes, input, band_rows, out_jobs) }
        .map(|_| POCKET_STATUS_OK)
        .unwrap_or_else(AdapterError::status)
}

unsafe fn run_job_inner(
    lanes: *const PocketIdfSoftwareLanes,
    input: *const PocketFrameInput,
    job_index: u32,
) -> Result<(), AdapterError> {
    let state = unsafe { lanes.as_ref() }.ok_or(AdapterError::Invalid)?;
    let job_idx = usize::try_from(job_index).map_err(|_| AdapterError::Invalid)?;
    let (offset, len) = state
        .plan
        .job_byte_range(job_idx)
        .ok_or(AdapterError::Invalid)?;
    if state.pixels_ptr.is_null()
        || offset
            .checked_add(len)
            .is_none_or(|end| end > state.pixels_len)
    {
        return Err(AdapterError::Invalid);
    }

    let frame = unsafe { PocketFrameInput::read_prefix(input) }.ok_or(AdapterError::Invalid)?;
    let list = unsafe { PocketDrawList::read_prefix(frame.list) }.ok_or(AdapterError::Invalid)?;
    if list.version != pocket_spec::DRAW_LIST_VERSION {
        return Err(AdapterError::Unsupported);
    }
    let resources = unsafe { CResources::new(frame.resources) }?;
    let words = unsafe { borrowed(list.words, list.word_count) }?;

    let band_pixels =
        unsafe { core::slice::from_raw_parts_mut(state.pixels_ptr.add(offset), len) };

    state
        .plan
        .render_band(&state.renderer, &resources, words, job_idx, band_pixels)
        .map_err(render_status)
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_run_job(
    lanes: *const PocketIdfSoftwareLanes,
    input: *const PocketFrameInput,
    job_index: u32,
) -> i32 {
    let status = unsafe { run_job_inner(lanes, input, job_index) }
        .map(|_| POCKET_STATUS_OK)
        .unwrap_or_else(AdapterError::status);
    match status {
        POCKET_STATUS_OK
        | POCKET_STATUS_INVALID
        | POCKET_STATUS_UNSUPPORTED
        | POCKET_STATUS_FAILED => status,
        other => other,
    }
}

#[no_mangle]
pub unsafe extern "C" fn pocket_idf_software_lanes_finish(lanes: *mut PocketIdfSoftwareLanes) {
    let Some(state) = (unsafe { lanes.as_mut() }) else {
        return;
    };
    state.pixels_ptr = ptr::null_mut();
    state.pixels_len = 0;
}

#[cfg(test)]
mod tests {
    use super::*;
    use pocket_drivers::{abi::ResourceBridge, FontView, PixelFormat, RenderResources, TexView};
    use pocket_spec::draw_op;
    use std::{thread, vec};

    struct SimpleResources;
    impl RenderResources for SimpleResources {
        fn viewport(&self) -> (f32, f32) {
            (64.0, 64.0)
        }
        fn raster_revision(&self) -> u64 {
            1
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            None
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }

    #[test]
    fn cabi_prepare_and_concurrent_run_job_match_single_core() {
        let words = [
            draw_op::RECT,
            (4u32 & 0xffff) | (4u32 << 16),
            (56u32 & 0xffff) | (56u32 << 16),
            0xff33_88ee,
            draw_op::RECT,
            (12u32 & 0xffff) | (10u32 << 16),
            (32u32 & 0xffff) | (44u32 << 16),
            0x8022_dd44,
        ];
        let res = SimpleResources;
        let mut expected = vec![0x77u8; 64 * 64 * 2];
        let damage_rects = [Rect::new(8, 8, 48, 48)];
        {
            let mut surf = Surface::new(
                &mut expected,
                Rect::new(0, 0, 64, 64),
                128,
                PixelFormat::Rgb565,
            )
            .unwrap();
            pocket_raster::render_surface_regions(&res, &words, &mut surf, 1, &damage_rects)
                .unwrap();
        }

        let mut actual = vec![0x77u8; 64 * 64 * 2];
        let bridge = ResourceBridge::new(&res);
        let res_header = bridge.header();
        let list = PocketDrawList {
            version: pocket_spec::DRAW_LIST_VERSION,
            words: words.as_ptr(),
            word_count: words.len(),
            ..PocketDrawList::empty()
        };
        let region = PocketRect {
            x: 0,
            y: 0,
            width: 64,
            height: 64,
            ..PocketRect::empty()
        };
        let mut surface = PocketSurface {
            pixels: actual.as_mut_ptr(),
            byte_length: actual.len(),
            stride_bytes: 128,
            pixel_format: POCKET_PIXEL_FORMAT_RGB565,
            region: &region,
            ..PocketSurface::empty()
        };
        let target = PocketTarget {
            kind: POCKET_TARGET_CPU_VISIBLE,
            pixel_format: POCKET_PIXEL_FORMAT_RGB565,
            region: &region,
            surface: &mut surface,
            ..PocketTarget::empty()
        };
        let c_damage = [PocketRect {
            x: 8,
            y: 8,
            width: 48,
            height: 48,
            ..PocketRect::empty()
        }];
        let frame = PocketFrameInput {
            list: &list,
            resources: &res_header,
            target: &target,
            damage: c_damage.as_ptr(),
            damage_count: c_damage.len(),
            ..PocketFrameInput::empty()
        };

        unsafe {
            let lanes = pocket_idf_software_lanes_create(1);
            assert!(!lanes.is_null());

            let mut desc = PocketRendererDescriptor::empty();
            assert_eq!(
                pocket_idf_software_lanes_descriptor(lanes, &mut desc),
                POCKET_STATUS_OK
            );
            assert_eq!(desc.pixel_format_count, 3);

            let mut jobs = 0u32;
            assert_eq!(
                pocket_idf_software_lanes_prepare(lanes, &frame, 16, &mut jobs),
                POCKET_STATUS_OK
            );
            assert_eq!(jobs, 4);

            let lanes_addr = lanes as usize;
            let frame_addr = (&frame as *const PocketFrameInput) as usize;
            thread::scope(|scope| {
                for job in 0..jobs {
                    scope.spawn(move || {
                        let st = pocket_idf_software_lanes_run_job(
                            lanes_addr as *const PocketIdfSoftwareLanes,
                            frame_addr as *const PocketFrameInput,
                            job,
                        );
                        assert_eq!(st, POCKET_STATUS_OK);
                    });
                }
            });

            pocket_idf_software_lanes_finish(lanes);
            assert_eq!(
                pocket_idf_software_lanes_run_job(lanes, &frame, 0),
                POCKET_STATUS_INVALID
            );
            pocket_idf_software_lanes_shrink_to_fit(lanes);
            pocket_idf_software_lanes_destroy(lanes);
        }
        assert_eq!(actual, expected);
    }
}
