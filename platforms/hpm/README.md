# HPMicro HPM6880 Platform

**An HPM6880 firmware links one Rust archive, the C drivers in this directory, and its own board composition.** The archive (`programs/hpm/archive`) bundles the canonical runtime and the HPM GPU renderer's C factory. The downstream HPM SDK application creates a runtime from its exported host contract, registers the QuickJS-NG guest, package source, GPU renderer, Parallel RGB display, and input sources, and starts the FreeRTOS runner task. The application owns board startup, linker scripts, framebuffer storage, and bundle selection.

## Units

| Unit | Source | Role |
| --- | --- | --- |
| DrawList renderer and C factory | [`gfx/hpm/render-gpu/`](../../gfx/hpm/render-gpu) (`pocket-render-hpm-gpu`) | Plans DrawList batches, manages bump-allocated A8 masks, emits `pocket_hpm_gpu_cmd` streams, and runs ordered CPU tile fallbacks. |
| Rust runtime archive | [`programs/hpm/archive/`](../../programs/hpm/archive) (`pocket-hpm-runtime`) | Static library (`riscv32imafc-unknown-none-elf`) exporting `pocket-archive` and `pocket-render-hpm-gpu::cabi`. |
| Hybrid GPU executor | `gpu/device.c`, `gpu/vglite.c`, `gpu/pdma.c`, `gpu/selftest.c` | Schedules Vivante GC555 VG-Lite and `HPM_PDMA` behind `pocket_hpm_gpu_ops`, with a 22-case hardware pixel-parity selftest. |
| Parallel RGB display | `display/display.c` | Drives LCDC0 over the native Parallel RGB router (`pixelmux_rgb_sel_lcdc0`) without patching `hpm_sdk`, with a **BOE TV070WS5-B00-4000** (`1024x600`, 49.5 MHz, 58 Hz) timing preset, `buffer_count` swapchain reporting, and Layer 0 `SHADOW_DONE` VSYNC flips. |
| Runtime hooks and package source | `hooks/hooks.c`, `hooks/package.c` | Provides a bounded **16 MiB O(1) TLSF heap** in cached SDRAM shared by Rust and QuickJS-NG, a 64-bit microsecond clock over the 24 MHz `HPM_MCHTMR`, and an in-place `.pkb` package reader. |
| Input sources | `input/keys.c`, `input/touch.c` | Debounced GPIO keys with optional UART0 key injection and optional I2C capacitive touch (`CONFIG_HPM_TOUCH=1`). |
| QuickJS-NG guest and runner | `guest/guest.c`, `runner/runner.c` | Wraps QuickJS-NG 0.16.2 with bounded heap/stack limits and ticks `pocket_runtime_advance` / `pocket_runtime_present` on a FreeRTOS task. |

## Hardware Architecture

- **Vivante GC555 VG-Lite (`gpu/vglite.c`)**: batches opaque fills (`vg_lite_clear`), translucent fills (`vg_lite_blit_rect` over a 1x1 white pixel in `VG_LITE_MULTIPLY_IMAGE_MODE`), four-point convex solid quads, A8 coverage blends (`VG_LITE_A8`, 16-byte row alignment), clipped and translucent linear gradients (`vg_lite_blit_rect` over a 32-slot deduplicated non-cacheable 256x1 `VG_LITE_RGBA8888` ramp cache), and textured axis-aligned (including sub-texel UV clip windows) or four-point blits (`RGB565`, `BGR565`, `ABGR4444`, `RGBA8`, `INDEXED8` with CLUT cache). Deferred frame submissions and dual-plane A8 rollovers kick the command buffer with `vg_lite_flush()` without blocking CPU progress. Unclipped blits omit scissor state switches when destination bounds lie inside the clip rectangle.
- **HPM_PDMA (`gpu/pdma.c`)**: executes interrupt-driven 2D RGB565 transfers for CPU fallback tiles (`TileOut` / `TileIn`), idle large opaque clears, and 1:1 opaque un-tinted RGB565 blits.
- **Staging buffers (`gpu/device.c`)**: two 128 KB A8 mask planes and two 128 KB RGB565 fallback tiles live in L1-cached `SDRAM` (64-byte aligned, with targeted `l1c_dc_writeback` and `l1c_dc_invalidate` around hardware transfers). A **6 MiB texture staging pool** lives in `SDRAM_NONCACHEABLE` (`ATTR_PLACE_AT_NONCACHEABLE`, 64-byte aligned, 16-pixel stride padded) that copies `RGB565` without channel conversion and converts `BGR565` to standard RGB565 so both VG-Lite (`VG_LITE_BGR565`) and PDMA (`display_pixel_format_rgb565`) read the same buffer with zero D-cache maintenance and enable `POCKET_HPM_GPU_OWNED_TEXTURES` for asynchronous Deferred rendering.
- **Scheduling policies (`include/pocket/hpm.h`)**: `POCKET_HPM_GPU_POLICY_HYBRID` (default), `POCKET_HPM_GPU_POLICY_VGLITE_ONLY`, `POCKET_HPM_GPU_POLICY_PDMA_PREFERRED`, and `POCKET_HPM_GPU_POLICY_SW_ONLY` (disables GPU capability flags for CPU baseline comparisons).

## CMake Integration

Include `platforms/hpm/CMakeLists.txt` from an `hpm_sdk` FreeRTOS + VG-Lite application `CMakeLists.txt` after `find_package(hpm-sdk REQUIRED ...)` and `project(...)`:

```cmake
set(CONFIG_FREERTOS 1)
set(CONFIG_VGLITE 1)
find_package(hpm-sdk REQUIRED HINTS $ENV{HPM_SDK_BASE})
project(my_hpm6880_app)

sdk_app_inc("${POCKET_PROFILE_EXPORT_DIR}")
include("${POCKETJS_ROOT}/platforms/hpm/CMakeLists.txt")
pocketjs_hpm_embed(NAME pocketjs_app FILE "${POCKET_BUNDLE}")
```

`pocketjs_hpm_embed(NAME <sym> FILE <path>)` generates a 64-byte aligned `.rodata` symbol (`<sym>_data` and `<sym>_size`) from a compiled `.pkb` bundle. `prepare_archive.cmake` strips soft-float `compiler-rt` C objects from `libpocket_hpm_runtime.a` so the archive links against `rv32imafc` / `ilp32f` GCC toolchains without ABI flag conflicts.

| Variable | Default | Purpose |
| --- | --- | --- |
| `POCKETJS_RUST_FROM_SOURCE` | `ON` | Builds `programs/hpm/archive` via `cargo build --release --locked --no-default-features` for `riscv32imafc-unknown-none-elf`. |
| `POCKETJS_FAST_RASTER` | `OFF` | Adds `--features fast-raster` to that build: the software rasterizer's kernels for `pocket_runtime_config.raster_quality = POCKET_RASTER_FAST`. |
| `POCKETJS_RUST_ARCHIVE` | empty | Prebuilt `libpocket_hpm_runtime.a` path when `POCKETJS_RUST_FROM_SOURCE=OFF`. |
| `POCKETJS_QUICKJS_SOURCE` | auto | Path to QuickJS-NG sources; resolved from Cargo's locked `rquickjs-sys` crate when omitted. |
| `POCKETJS_HPM_HEAP_KB` | `16384` | Shared TLSF heap size in KB. |
| `POCKETJS_HPM_GPU_TEX_POOL_KB` | `6144` | Non-cacheable GPU texture staging pool in KB. |
