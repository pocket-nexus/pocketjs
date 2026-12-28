use core::ffi::c_void;
use pocket_drivers::{abi::*, *};

#[derive(Default)]
struct Device {
    events: Vec<(u8, u64)>,
    formats: Vec<u32>,
    next: u64,
    fail: bool,
}
unsafe extern "C" fn descriptor(context: *mut c_void, out: *mut PocketRendererDescriptor) -> i32 {
    let device = unsafe { &mut *context.cast::<Device>() };
    unsafe {
        out.write(PocketRendererDescriptor {
            pixel_formats: device.formats.as_ptr(),
            pixel_format_count: device.formats.len(),
            target_kind: POCKET_TARGET_DEVICE_OWNED,
            synchronization: POCKET_SYNC_DEFERRED,
            draw_list_version: POCKET_DRAW_LIST_VERSION,
            ..PocketRendererDescriptor::empty()
        })
    };
    0
}
unsafe extern "C" fn render(
    context: *mut c_void,
    frame: *const PocketFrameInput,
    out: *mut u64,
) -> i32 {
    let device = unsafe { &mut *context.cast::<Device>() };
    let frame = unsafe { PocketFrameInput::read_prefix(frame) }.unwrap();
    assert!(!frame.resources.is_null());
    device.next += 1;
    unsafe { out.write(device.next) };
    device.events.push((0, device.next));
    0
}
unsafe extern "C" fn wait(context: *mut c_void, id: u64) -> i32 {
    let device = unsafe { &mut *context.cast::<Device>() };
    device.events.push((1, id));
    if device.fail {
        -3
    } else {
        0
    }
}
unsafe extern "C" fn retire(context: *mut c_void, id: u64) {
    unsafe { &mut *context.cast::<Device>() }
        .events
        .push((2, id));
}
struct Empty;
impl RenderResources for Empty {
    fn viewport(&self) -> (f32, f32) {
        (4., 4.)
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
fn table() -> PocketRendererV1 {
    PocketRendererV1 {
        descriptor: Some(descriptor),
        render: Some(render),
        wait: Some(wait),
        retire: Some(retire),
        ..PocketRendererV1::empty()
    }
}
fn submit(renderer: &mut CRenderer) -> u64 {
    let list = DrawList::default();
    let resources = Empty;
    let mut frame = FrameInput::new(
        &list,
        &resources,
        &[],
        Target::DeviceOwned(DeviceTarget::new(
            7,
            Rect::new(0, 0, 4, 4),
            PixelFormat::Rgba8888,
        )),
    );
    renderer.render(&mut frame).unwrap()
}
#[test]
fn descriptor_copies_formats_and_pending_submissions_retire_out_of_order() {
    let mut device = Device {
        formats: vec![POCKET_PIXEL_FORMAT_RGBA8888],
        ..Device::default()
    };
    let mut renderer =
        unsafe { CRenderer::new(&table(), (&mut device as *mut Device).cast()) }.unwrap();
    device.formats[0] = POCKET_PIXEL_FORMAT_RGB565;
    assert_eq!(renderer.descriptor().formats(), [PixelFormat::Rgba8888]);
    let a = submit(&mut renderer);
    let b = submit(&mut renderer);
    assert!(renderer.wait(&999).is_err());
    renderer.retire(999);
    renderer.retire(b);
    assert_eq!(device.events, [(0, 1), (0, 2), (1, 2), (2, 2)]);
    drop(renderer);
    assert_eq!(
        device.events,
        [(0, 1), (0, 2), (1, 2), (2, 2), (1, 1), (2, 1)]
    );
    assert_ne!(a, b);
}
#[test]
fn terminal_wait_errors_are_not_repolled_and_still_release_exactly_once() {
    let mut device = Device {
        formats: vec![POCKET_PIXEL_FORMAT_RGBA8888],
        fail: true,
        ..Device::default()
    };
    let mut renderer =
        unsafe { CRenderer::new(&table(), (&mut device as *mut Device).cast()) }.unwrap();
    let id = submit(&mut renderer);
    assert_eq!(renderer.wait(&id), Err(RenderError::Failed));
    assert_eq!(renderer.wait(&id), Err(RenderError::Failed));
    renderer.retire(id);
    renderer.retire(id);
    drop(renderer);
    assert_eq!(device.events, [(0, 1), (1, 1), (2, 1)]);
}
#[test]
fn zero_copy_keeps_local_c_headers_until_wait_and_retires_after_presentation() {
    let mut device = Device {
        formats: vec![POCKET_PIXEL_FORMAT_RGBA8888],
        ..Device::default()
    };
    unsafe extern "C" fn zero_descriptor(
        context: *mut c_void,
        out: *mut PocketRendererDescriptor,
    ) -> i32 {
        unsafe {
            descriptor(context, out);
            (*out).zero_copy = 1;
        }
        0
    }
    let mut table = table();
    table.descriptor = Some(zero_descriptor);
    table.render_zero_copy = Some(render);
    let mut renderer =
        unsafe { CRenderer::new(&table, (&mut device as *mut Device).cast()) }.unwrap();
    let list = DrawList::default();
    let resources = Empty;
    let mut frame = FrameInput::new(
        &list,
        &resources,
        &[],
        Target::DeviceOwned(DeviceTarget::new(
            7,
            Rect::new(0, 0, 4, 4),
            PixelFormat::Rgba8888,
        )),
    );
    let id = unsafe { renderer.render_zero_copy(&mut frame) }.unwrap();
    assert_eq!(device.events, [(0, 1), (1, 1)]);
    renderer.wait(&id).unwrap();
    renderer.retire(id);
    assert_eq!(device.events, [(0, 1), (1, 1), (2, 1)]);
}
#[test]
fn input_adapter_copies_extended_records_and_discards_failed_poll_contributions() {
    #[repr(C)]
    struct Extended {
        axis: PocketAxisSample,
        extra: u64,
    }
    struct Context {
        fail: bool,
    }
    unsafe extern "C" fn classes(_: *mut c_void) -> u32 {
        POCKET_INPUT_CLASS_AXIS_ABSOLUTE
    }
    unsafe extern "C" fn poll(context: *mut c_void, builder: *mut PocketInputFrameBuilder) -> i32 {
        let item = Extended {
            axis: PocketAxisSample {
                struct_size: core::mem::size_of::<Extended>(),
                axis: 2,
                value: 0.25,
            },
            extra: 99,
        };
        let frame = PocketInputFrame {
            buttons: 4,
            axes: &item.axis,
            axis_count: 1,
            ..PocketInputFrame::empty()
        };
        let builder = unsafe { PocketInputFrameBuilder::read_prefix(builder) }.unwrap();
        assert_eq!(
            unsafe { builder.append.unwrap()(builder.context, &frame) },
            0
        );
        if unsafe { &*context.cast::<Context>() }.fail {
            -3
        } else {
            0
        }
    }
    let mut context = Context { fail: false };
    let table = PocketInputSourceV1 {
        classes: Some(classes),
        poll: Some(poll),
        ..PocketInputSourceV1::empty()
    };
    let mut input =
        unsafe { CInputSource::new(&table, (&mut context as *mut Context).cast()) }.unwrap();
    let mut frame = InputFrameBuilder::new();
    input.poll(&mut frame);
    assert_eq!(frame.axes, [AxisSample { id: 2, value: 0.25 }]);
    assert_eq!(frame.buttons, 4);
    context.fail = true;
    assert!(context.fail);
    frame.clear();
    input.poll(&mut frame);
    assert!(frame.axes.is_empty());
    assert_eq!(frame.buttons, 0);
    assert_eq!(input.last_error(), Some(AdapterError::Failed));
}
#[test]
fn input_adapter_adds_scroll_and_reads_frames_written_before_it_as_zero() {
    struct Context {
        scroll: [f32; 2],
    }
    unsafe extern "C" fn classes(_: *mut c_void) -> u32 {
        POCKET_INPUT_CLASS_POINTER
    }
    unsafe extern "C" fn poll(context: *mut c_void, builder: *mut PocketInputFrameBuilder) -> i32 {
        let scroll = unsafe { &*context.cast::<Context>() }.scroll;
        let pointer = PocketPointer {
            x: 1500.5,
            y: 20.,
            ..PocketPointer::empty()
        };
        let current = PocketInputFrame {
            pointer: &pointer,
            scroll,
            ..PocketInputFrame::empty()
        };
        // A source compiled before scroll existed announces a shorter record.
        let older = PocketInputFrame {
            struct_size: core::mem::offset_of!(PocketInputFrame, scroll),
            scroll: [1000., 1000.],
            ..PocketInputFrame::empty()
        };
        let builder = unsafe { PocketInputFrameBuilder::read_prefix(builder) }.unwrap();
        for frame in [&current, &older, &current] {
            let status = unsafe { builder.append.unwrap()(builder.context, frame) };
            if status != 0 {
                return status;
            }
        }
        0
    }
    let mut context = Context { scroll: [2.5, -4.] };
    let table = PocketInputSourceV1 {
        classes: Some(classes),
        poll: Some(poll),
        ..PocketInputSourceV1::empty()
    };
    let mut input =
        unsafe { CInputSource::new(&table, (&mut context as *mut Context).cast()) }.unwrap();
    let mut frame = InputFrameBuilder::new();
    frame.scroll = [1., 1.];
    input.poll(&mut frame);
    assert_eq!(frame.scroll, [6., -7.]);
    assert_eq!(frame.pointer.map(|pointer| pointer.x), Some(1500.5));
    frame.clear();
    assert_eq!(frame.scroll, [0., 0.]);
    context.scroll = [f32::NAN, 0.];
    assert!(context.scroll[0].is_nan());
    input.poll(&mut frame);
    assert_eq!(frame.scroll, [0., 0.]);
    assert_eq!(input.last_error(), Some(AdapterError::Invalid));
}
#[test]
fn resource_bridge_writes_only_the_consumers_known_prefix() {
    #[repr(C)]
    struct Short {
        size: usize,
        pixels: *const u8,
        guard: usize,
    }
    struct Resource;
    impl RenderResources for Resource {
        fn viewport(&self) -> (f32, f32) {
            (1., 1.)
        }
        fn raster_revision(&self) -> u64 {
            9
        }
        fn texture(&self, _: i32) -> Option<TexView<'_>> {
            Some(TexView {
                pixels: &[1, 2, 3, 4],
                w: 1,
                h: 1,
                format: pocket_spec::tex_format::RGBA8,
                palette: None,
                linear: false,
            })
        }
        fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
            None
        }
    }
    let bridge = ResourceBridge::new(&Resource);
    let header = bridge.header();
    let mut output = Short {
        size: core::mem::offset_of!(Short, guard),
        pixels: core::ptr::null(),
        guard: 0x1234,
    };
    assert_eq!(
        unsafe { header.texture.unwrap()(header.context, 0, (&mut output as *mut Short).cast()) },
        0
    );
    assert!(!output.pixels.is_null());
    assert_eq!(output.guard, 0x1234);
}

struct Panel {
    pixels: [[u8; 16]; 2],
    surface: PocketSurface,
    slot: usize,
    short_identity: bool,
    waits: Vec<u64>,
}
unsafe extern "C" fn panel_descriptor(_: *mut c_void, out: *mut PocketDisplayDescriptor) -> i32 {
    unsafe {
        out.write(PocketDisplayDescriptor {
            role: POCKET_DISPLAY_ROLE_PRIMARY,
            width: 2,
            height: 2,
            pixel_format: POCKET_PIXEL_FORMAT_RGBA8888,
            stride_bytes: 8,
            target_kind: POCKET_TARGET_CPU_VISIBLE,
            flags: POCKET_DISPLAY_DOUBLE_BUFFERED
                | POCKET_DISPLAY_PIPELINED_ACQUIRE
                | POCKET_DISPLAY_FRAME_STORAGE,
            refresh_width: 1,
            refresh_height: 1,
            window_x_alignment: 1,
            window_y_alignment: 1,
            ..PocketDisplayDescriptor::empty()
        });
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn panel_identity(context: *mut c_void, out: *mut PocketBufferIdentity) -> i32 {
    let panel = unsafe { &mut *context.cast::<Panel>() };
    unsafe {
        out.write(PocketBufferIdentity {
            struct_size: if panel.short_identity {
                core::mem::offset_of!(PocketBufferIdentity, generation)
            } else {
                core::mem::size_of::<PocketBufferIdentity>()
            },
            buffer: 17,
            generation: 23,
        });
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn panel_acquire(
    context: *mut c_void,
    region: *const PocketRect,
    out: *mut PocketTarget,
) -> i32 {
    let panel = unsafe { &mut *context.cast::<Panel>() };
    panel.surface = PocketSurface {
        pixels: panel.pixels[panel.slot].as_mut_ptr(),
        byte_length: 16,
        stride_bytes: 8,
        pixel_format: POCKET_PIXEL_FORMAT_RGBA8888,
        region,
        ..PocketSurface::empty()
    };
    unsafe {
        out.write(PocketTarget {
            kind: POCKET_TARGET_CPU_VISIBLE,
            pixel_format: POCKET_PIXEL_FORMAT_RGBA8888,
            region,
            surface: &mut panel.surface,
            ..PocketTarget::empty()
        });
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn panel_flush(
    context: *mut c_void,
    _: *const PocketRect,
    _: usize,
    out: *mut u64,
) -> i32 {
    let panel = unsafe { &mut *context.cast::<Panel>() };
    unsafe {
        out.write(panel.slot as u64);
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn panel_wait(context: *mut c_void, token: u64) -> i32 {
    unsafe { &mut *context.cast::<Panel>() }.waits.push(token);
    POCKET_STATUS_OK
}
#[test]
fn display_pipeline_rejects_in_flight_storage_and_consumes_tokens_out_of_order() {
    let mut panel = Panel {
        pixels: [[0; 16]; 2],
        surface: PocketSurface::empty(),
        slot: 0,
        short_identity: false,
        waits: vec![],
    };
    let table = PocketDisplayOutputV1 {
        descriptor: Some(panel_descriptor),
        acquire: Some(panel_acquire),
        flush: Some(panel_flush),
        wait: Some(panel_wait),
        frame_identity: Some(panel_identity),
        ..PocketDisplayOutputV1::empty()
    };
    let mut display = unsafe { CDisplay::new(&table, (&mut panel as *mut Panel).cast()) }.unwrap();
    assert_eq!(
        display.frame_identity().unwrap(),
        Some(BufferIdentity {
            buffer: 17,
            generation: 23
        })
    );
    let region = Rect::new(0, 0, 2, 2);
    display.acquire(region).unwrap();
    // Abandon an acquired buffer after a renderer rejected its input.
    assert!(display.frame_identity().is_ok());
    display.acquire(region).unwrap();
    let a = display.flush(&[region]).unwrap();
    assert!(matches!(
        display.acquire(region),
        Err(DisplayError::InvalidTarget)
    ));
    assert!(display.frame_identity().is_err());
    panel.slot = 1;
    display.acquire(region).unwrap();
    let b = display.flush(&[region]).unwrap();
    assert!(matches!(
        display.acquire(region),
        Err(DisplayError::InvalidTarget)
    ));
    display.wait(b).unwrap();
    assert!(display.wait(b).is_err());
    display.wait(a).unwrap();
    assert_eq!(panel.waits, [1, 0]);
    panel.short_identity = true;
    assert_eq!(display.frame_identity(), Err(DisplayError::InvalidTarget));
    panel.short_identity = false;
    assert!(display.frame_identity().is_ok());
    display.acquire(region).unwrap();
    display.flush(&[region]).unwrap();
    drop(display);
    assert_eq!(panel.waits, [1, 0, 1]);
}

#[test]
fn queued_flush_flag_requires_a_device_owned_target() {
    unsafe extern "C" fn queued(context: *mut c_void, out: *mut PocketDisplayDescriptor) -> i32 {
        let target_kind = unsafe { *context.cast::<u32>() };
        unsafe {
            out.write(PocketDisplayDescriptor {
                role: POCKET_DISPLAY_ROLE_PRIMARY,
                width: 2,
                height: 2,
                pixel_format: POCKET_PIXEL_FORMAT_RGBA8888,
                stride_bytes: 8,
                target_kind,
                flags: POCKET_DISPLAY_QUEUED_FLUSH,
                refresh_width: 1,
                refresh_height: 1,
                window_x_alignment: 1,
                window_y_alignment: 1,
                ..PocketDisplayDescriptor::empty()
            });
        }
        POCKET_STATUS_OK
    }
    let table = PocketDisplayOutputV1 {
        descriptor: Some(queued),
        acquire: Some(panel_acquire),
        flush: Some(panel_flush),
        wait: Some(panel_wait),
        ..PocketDisplayOutputV1::empty()
    };
    let mut kind = POCKET_TARGET_DEVICE_OWNED;
    let display = unsafe { CDisplay::new(&table, (&mut kind as *mut u32).cast()) }.unwrap();
    assert!(display.descriptor().queued_flush);
    kind = POCKET_TARGET_CPU_VISIBLE;
    assert!(unsafe { CDisplay::new(&table, (&mut kind as *mut u32).cast()) }.is_err());
}

#[test]
fn c_display_propagates_buffer_count_and_rejects_invalid_values() {
    unsafe extern "C" fn triple(context: *mut c_void, out: *mut PocketDisplayDescriptor) -> i32 {
        let count = unsafe { *context.cast::<u32>() };
        unsafe {
            out.write(PocketDisplayDescriptor {
                role: POCKET_DISPLAY_ROLE_PRIMARY,
                width: 2,
                height: 2,
                pixel_format: POCKET_PIXEL_FORMAT_RGB565,
                stride_bytes: 4,
                target_kind: POCKET_TARGET_DEVICE_OWNED,
                flags: POCKET_DISPLAY_DOUBLE_BUFFERED
                    | POCKET_DISPLAY_PARTIAL_REFRESH
                    | POCKET_DISPLAY_FRAME_STORAGE,
                refresh_width: 1,
                refresh_height: 1,
                window_x_alignment: 1,
                window_y_alignment: 1,
                buffer_count: count,
                ..PocketDisplayDescriptor::empty()
            });
        }
        POCKET_STATUS_OK
    }
    let table = PocketDisplayOutputV1 {
        descriptor: Some(triple),
        acquire: Some(panel_acquire),
        flush: Some(panel_flush),
        wait: Some(panel_wait),
        ..PocketDisplayOutputV1::empty()
    };
    let mut count = 3u32;
    let display = unsafe { CDisplay::new(&table, (&mut count as *mut u32).cast()) }.unwrap();
    assert_eq!(display.descriptor().buffer_count, 3);
    assert_eq!(display.descriptor().effective_buffer_count(), 3);

    count = 0;
    let display = unsafe { CDisplay::new(&table, (&mut count as *mut u32).cast()) }.unwrap();
    assert_eq!(display.descriptor().buffer_count, 0);
    assert_eq!(display.descriptor().effective_buffer_count(), 2);

    for invalid in [1u32, 256u32] {
        count = invalid;
        assert!(unsafe { CDisplay::new(&table, (&mut count as *mut u32).cast()) }.is_err());
    }
}

#[test]
fn c_display_hands_luminance_rows_to_its_blit_callback() {
    /// A strip of 8 by 2 `Gray8Class` pixels, and what its callback was asked.
    struct Strip {
        pixels: [u8; 32],
        region: PocketRect,
        surface: PocketSurface,
        flags: u32,
        format: u32,
        status: i32,
        asked: Vec<PocketGrayBlit>,
    }
    unsafe extern "C" fn describe(context: *mut c_void, out: *mut PocketDisplayDescriptor) -> i32 {
        let strip = unsafe { &*context.cast::<Strip>() };
        unsafe {
            out.write(PocketDisplayDescriptor {
                role: POCKET_DISPLAY_ROLE_PRIMARY,
                width: 8,
                height: 2,
                pixel_format: strip.format,
                stride_bytes: 16,
                target_kind: POCKET_TARGET_CPU_VISIBLE,
                flags: strip.flags,
                refresh_width: 1,
                refresh_height: 1,
                window_x_alignment: 1,
                window_y_alignment: 1,
                ..PocketDisplayDescriptor::empty()
            });
        }
        POCKET_STATUS_OK
    }
    unsafe extern "C" fn acquire(
        context: *mut c_void,
        region: *const PocketRect,
        out: *mut PocketTarget,
    ) -> i32 {
        let strip = unsafe { &mut *context.cast::<Strip>() };
        strip.region = unsafe { region.read() };
        strip.surface = PocketSurface {
            pixels: strip.pixels.as_mut_ptr(),
            byte_length: strip.pixels.len(),
            region: &strip.region,
            stride_bytes: 16,
            pixel_format: strip.format,
            ..PocketSurface::empty()
        };
        unsafe {
            out.write(PocketTarget {
                kind: POCKET_TARGET_CPU_VISIBLE,
                region: &strip.region,
                pixel_format: strip.format,
                surface: &mut strip.surface,
                ..PocketTarget::empty()
            });
        }
        POCKET_STATUS_OK
    }
    unsafe extern "C" fn blit(context: *mut c_void, blit: *const PocketGrayBlit) -> i32 {
        let strip = unsafe { &mut *context.cast::<Strip>() };
        strip.asked.push(unsafe { blit.read() });
        strip.status
    }
    let mut table = PocketDisplayOutputV1 {
        descriptor: Some(describe),
        acquire: Some(acquire),
        flush: Some(panel_flush),
        wait: Some(panel_wait),
        blit: Some(blit),
        ..PocketDisplayOutputV1::empty()
    };
    let mut strip = Strip {
        pixels: [0; 32],
        region: PocketRect::empty(),
        surface: PocketSurface::empty(),
        flags: POCKET_DISPLAY_GRAY_BLIT,
        format: POCKET_PIXEL_FORMAT_GRAY8_CLASS,
        status: POCKET_STATUS_OK,
        asked: Vec::new(),
    };
    let context: *mut c_void = (&mut strip as *mut Strip).cast();
    let texels = [7u8; 64];
    let palette = [[9u8, 9, 9, 255]; 256];
    for (status, palette) in [
        (POCKET_STATUS_OK, None),
        (POCKET_STATUS_UNSUPPORTED, Some(&palette)),
        (POCKET_STATUS_FAILED, None),
    ] {
        unsafe { (*context.cast::<Strip>()).status = status };
        let mut display = unsafe { CDisplay::new(&table, context) }.unwrap();
        assert!(display.descriptor().gray_blit);
        let Target::CpuVisible(mut surface) = display.acquire(Rect::new(0, 0, 8, 2)).unwrap()
        else {
            panic!("a CPU-visible display acquired another target");
        };
        let (pixels, blitter) = surface.parts_mut();
        let first = pixels[2..].as_ptr();
        let drawn = blitter
            .expect("a GRAY_BLIT display has a blitter")
            .blit(GrayBlit {
                pixels: &mut pixels[2..28],
                stride_bytes: 16,
                format: PixelFormat::Gray8Class,
                width: 5,
                height: 2,
                texels: &texels,
                texel_width: 16,
                x: 3,
                y: 1,
                palette,
                revision: 11,
            });
        assert_eq!(drawn, status == POCKET_STATUS_OK);
        let asked = unsafe { (*context.cast::<Strip>()).asked.pop() }.unwrap();
        assert_eq!(asked.struct_size, core::mem::size_of::<PocketGrayBlit>());
        assert_eq!(asked.pixels.cast_const(), first);
        assert_eq!(
            (
                asked.stride_bytes,
                asked.pixel_format,
                asked.width,
                asked.height
            ),
            (16, POCKET_PIXEL_FORMAT_GRAY8_CLASS, 5, 2)
        );
        assert_eq!(
            (
                asked.texels,
                asked.texel_byte_length,
                asked.texel_width,
                asked.x,
                asked.y
            ),
            (texels.as_ptr(), 64, 16, 3, 1)
        );
        assert_eq!(asked.revision, 11);
        match palette {
            Some(palette) => {
                assert_eq!(asked.format, pocket_spec::tex_format::INDEXED8);
                assert_eq!(asked.palette, palette.as_ptr().cast());
            }
            None => {
                assert_eq!(asked.format, pocket_spec::tex_format::GRAY8);
                assert!(asked.palette.is_null());
            }
        }
    }

    // Without the flag the callback is not used.
    strip.flags = 0;
    let context: *mut c_void = (&mut strip as *mut Strip).cast();
    let mut display = unsafe { CDisplay::new(&table, context) }.unwrap();
    assert!(!display.descriptor().gray_blit);
    let Target::CpuVisible(mut surface) = display.acquire(Rect::new(0, 0, 8, 2)).unwrap() else {
        panic!("a CPU-visible display acquired another target");
    };
    assert!(surface.parts_mut().1.is_none());
    drop(display);

    // The flag needs the callback and a gray target the CPU sees.
    strip.flags = POCKET_DISPLAY_GRAY_BLIT;
    strip.format = POCKET_PIXEL_FORMAT_RGB565;
    let context: *mut c_void = (&mut strip as *mut Strip).cast();
    assert!(unsafe { CDisplay::new(&table, context) }.is_err());
    strip.format = POCKET_PIXEL_FORMAT_GRAY8_CLASS;
    table.blit = None;
    let context: *mut c_void = (&mut strip as *mut Strip).cast();
    assert!(unsafe { CDisplay::new(&table, context) }.is_err());
}

static TRANSFERRED: [u8; 4] = [1, 2, 3, 4];
static RELEASED: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
unsafe extern "C" fn package_length(_: *mut c_void, out: *mut usize) -> i32 {
    unsafe { out.write(TRANSFERRED.len()) };
    POCKET_STATUS_OK
}
unsafe extern "C" fn package_range(
    _: *mut c_void,
    offset: usize,
    buffer: *mut u8,
    capacity: usize,
    read: *mut usize,
) -> i32 {
    let count = capacity.min(TRANSFERRED.len() - offset);
    unsafe {
        core::ptr::copy_nonoverlapping(TRANSFERRED.as_ptr().add(offset), buffer, count);
        read.write(count);
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn package_release(context: *mut c_void, bytes: *const u8, length: usize) {
    assert_eq!(context, 7usize as *mut c_void);
    assert_eq!(bytes, TRANSFERRED.as_ptr());
    assert_eq!(length, TRANSFERRED.len());
    RELEASED.fetch_add(1, core::sync::atomic::Ordering::Relaxed);
}
unsafe extern "C" fn package_take(_: *mut c_void, out: *mut PocketPackageStorage) -> i32 {
    unsafe {
        out.write(PocketPackageStorage {
            bytes: TRANSFERRED.as_ptr(),
            length: TRANSFERRED.len(),
            release: Some(package_release),
            release_context: 7usize as *mut c_void,
            flags: POCKET_PACKAGE_STORAGE_VERIFIED,
            ..PocketPackageStorage::empty()
        })
    };
    POCKET_STATUS_OK
}
unsafe extern "C" fn package_take_unsupported(_: *mut c_void, _: *mut PocketPackageStorage) -> i32 {
    POCKET_STATUS_UNSUPPORTED
}

#[test]
fn c_package_source_transfers_storage_in_place_and_releases_it_once() {
    let table = PocketPackageSourceV1 {
        length: Some(package_length),
        range: Some(package_range),
        take: Some(package_take),
        ..PocketPackageSourceV1::empty()
    };
    let mut source = unsafe { CPackageSource::new(&table, core::ptr::null_mut()) }.unwrap();
    assert!(!source.verified());
    let bytes = source.take_bytes().unwrap();
    assert_eq!(bytes.as_ref().as_ptr(), TRANSFERRED.as_ptr());
    assert_eq!(bytes.as_ref(), &TRANSFERRED);
    assert!(source.verified());
    assert_eq!(RELEASED.load(core::sync::atomic::Ordering::Relaxed), 0);
    drop(bytes);
    assert_eq!(RELEASED.load(core::sync::atomic::Ordering::Relaxed), 1);

    // A source without the callback, or one that declines, is copied.
    for take in [None, Some(package_take_unsupported as PocketPackageTakeFn)] {
        let table = PocketPackageSourceV1 { take, ..table };
        let mut source = unsafe { CPackageSource::new(&table, core::ptr::null_mut()) }.unwrap();
        assert!(matches!(source.take_bytes(), Err(SourceError::Unsupported)));
        assert!(!source.verified());
        let mut copy = [0u8; 4];
        assert_eq!(source.range(0, &mut copy), Ok(4));
        assert_eq!(copy, TRANSFERRED);
    }
}

unsafe extern "C" fn package_sections(_: *mut c_void, out: *mut PocketPackageSections) -> i32 {
    unsafe {
        out.write(PocketPackageSections {
            plan_offset: 8,
            plan_length: 4,
            js_offset: 2,
            js_length: 3,
            worker_js_offset: usize::MAX,
            host_abi: 12,
            ..PocketPackageSections::empty()
        });
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn package_sections_overflow(
    _: *mut c_void,
    out: *mut PocketPackageSections,
) -> i32 {
    unsafe {
        out.write(PocketPackageSections {
            plan_offset: usize::MAX,
            plan_length: 2,
            ..PocketPackageSections::empty()
        });
    }
    POCKET_STATUS_OK
}
unsafe extern "C" fn package_sections_unsupported(
    _: *mut c_void,
    _: *mut PocketPackageSections,
) -> i32 {
    POCKET_STATUS_UNSUPPORTED
}

#[test]
fn c_package_source_states_its_sections_or_holds_a_container() {
    let table = PocketPackageSourceV1 {
        length: Some(package_length),
        range: Some(package_range),
        ..PocketPackageSourceV1::empty()
    };
    // Without the callback, or when it answers UNSUPPORTED, the bytes are a container.
    for sections in [
        None,
        Some(package_sections_unsupported as PocketPackageSectionsFn),
    ] {
        let table = PocketPackageSourceV1 { sections, ..table };
        let mut source = unsafe { CPackageSource::new(&table, core::ptr::null_mut()) }.unwrap();
        assert_eq!(source.sections(), Ok(None));
    }
    // A zero length is an absent section, whatever its offset.
    let stated = PocketPackageSourceV1 {
        sections: Some(package_sections),
        ..table
    };
    let mut source = unsafe { CPackageSource::new(&stated, core::ptr::null_mut()) }.unwrap();
    assert_eq!(
        source.sections(),
        Ok(Some(PackageSections {
            host_abi: 12,
            plan: 8..12,
            js: Some(2..5),
            pak: None,
            bytecode: None,
            worker_js: None,
            worker_bytecode: None,
        }))
    );
    // A program has a plan, and its end is a representable offset.
    for sections in [package_sections_overflow as PocketPackageSectionsFn, {
        unsafe extern "C" fn no_plan(_: *mut c_void, out: *mut PocketPackageSections) -> i32 {
            unsafe { out.write(PocketPackageSections::empty()) };
            POCKET_STATUS_OK
        }
        no_plan
    }] {
        let table = PocketPackageSourceV1 {
            sections: Some(sections),
            ..table
        };
        let mut source = unsafe { CPackageSource::new(&table, core::ptr::null_mut()) }.unwrap();
        assert_eq!(source.sections(), Err(SourceError::OutOfBounds));
    }
}
