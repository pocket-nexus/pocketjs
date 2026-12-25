# ArtInChip D125 (Luban-Lite) Platform

**An ArtInChip Luban-Lite firmware links one Rust archive, the C drivers in this directory, and its own board composition.** The archive (`programs/aic/archive`) exports the canonical runtime (`pocket-archive`) and the GE2D renderer C factory (`pocket-render-aic-ge2d::cabi`). The RT-Thread application creates a runtime from its exported host contract (`pocket_profile.h`), registers the QuickJS-NG guest, package source, GE2D hardware renderer (or software RGB565 fallback), `mpp_fb` display, and `rt_touch` input source, and starts the runner thread.

## Units

| Unit | Source | Role |
| --- | --- | --- |
| DrawList renderer and C factory | [`gfx/aic/render-ge2d/`](../../gfx/aic/render-ge2d) (`pocket-render-aic-ge2d`) | Plans DrawList batches, manages bump-allocated A8 masks, emits `pocket_aic_ge2d_cmd` streams with 4 px minimum scaled extents and 16x ratio bounds, and runs ordered CPU tile fallbacks. |
| Rust runtime archive | [`programs/aic/archive/`](../../programs/aic/archive) (`pocket-aic-runtime`) | Static library (`riscv32imafc-unknown-none-elf`) exporting `pocket-archive` (`software-renderer`) and `pocket-render-aic-ge2d::cabi`. |
| GE2D hardware executor | `ge2d/ge2d.c`, `ge2d/selftest.c` | Schedules ArtInChip `mpp_ge` (CMDQ or normal mode) behind `pocket_aic_ge2d_ops`, with a 12-case hardware pixel-parity selftest into an off-screen CMA buffer. |
| Runtime hooks and package source | `hooks/hooks.c`, `hooks/package.c` | Bounded **12 MiB O(1) TLSF heap** carved from `MEM_DEFAULT` PSRAM shared by Rust and QuickJS-NG, 64-bit microsecond clock via `aic_get_time_us()`, and an in-place `.pkb` package reader. |
| Framebuffer display | `display/display.c` | RGB565 output over `mpp_fb` (`AICFB_GET_SCREENINFO`, `AICFB_PAN_DISPLAY`, `AICFB_WAIT_FOR_VSYNC`, `AICFB_POWERON`). Supports `device_owned = true` (zero framebuffer D-Cache cleans with GE2D) and `device_owned = false` (row-bounded `aicos_dcache_clean_range` with CPU rasterization). |
| Capacitive touch | `input/touch.c` | Multi-contact RT-Thread `rt_touch` input (default `"gt911"`, up to 5 contacts) with interrupt latching and logical coordinate scaling. |
| QuickJS-NG guest and runner | `guest/guest.c`, `runner/runner.c` | QuickJS-NG 0.16.2 (`POCKET_QUICKJS_ENGINE_ABI_EMBEDDED_QUICKJS_NG_0_16_2`) over the shared TLSF heap and an RT-Thread runner thread (**384 KiB** default stack) with per-frame advance and present microsecond metrics. |

## Hardware Architecture

- **GE2D CMDQ execution (`ge2d/ge2d.c`)**: batches opaque fills, translucent fills (`GE_PD_NONE`, `src_alpha_mode = 0`), A8 coverage blends, linear gradients, and textured blits (`BGR565`, `ABGR4444`, `RGBA8` mapped to `MPP_FMT_ABGR_8888`, and `INDEXED8` expanded to `MPP_FMT_ABGR_8888`, with `POCKET_AIC_GE2D_BLIT_SUBTEXEL` via `blt.scale_phase`) into the 16 KB DMA command queue (`CONFIG_AIC_GE_CMDQ=y`, which requires disabling `CONFIG_RT_USING_PM`). `ge2d.c` emits every **48 commands** (~7–8 KB) to overlap hardware execution with CPU packing and avoid Luban-Lite 1.3.3 `cmdq_ops.c` comparing word `write_offset` against byte `total_size`.
- **A8 expansion ring**: GE2D has no native A8 mask format, so `exec_blend_a8` expands each A8 mask plane into a **512 KB CMA ARGB8888 ring buffer**, cleans the written range (`aicos_dcache_clean_range`), and queues `mpp_ge_bitblt` in CMDQ with zero mid-frame fences until the ring wraps.
- **CMDQ gradient ramp workaround**: Luban-Lite 1.3.3 `packages/artinchip/mpp/ge/cmdq_ops.c` writes `g_step` to `cmd[3]` instead of `cmd[2]` inside `update_gradient_cmd`. In CMDQ mode, `exec_gradient` synthesizes an `ARGB8888` ramp in the CMA ring buffer (1:1 when either dimension is under 4 px; otherwise sized to stay within the 4 px minimum and 16x scaler ratio) and stretches it through `mpp_ge_bitblt`.
- **CMA staging buffers**: two **64 KB** A8 mask planes, two **128 KB** RGB565 fallback tiles (`TileOut` copies synced framebuffer rows on CPU after D-Cache invalidation; `TileIn` repacks non-8-byte-aligned widths into the CMA ring before DMA so all GE2D strides stay 8-byte aligned), the **512 KB** ARGB8888 ring, and a **4 MiB** owned texture pool (`POCKET_AIC_GE2D_OWNED_TEXTURES`) allocated 64-byte aligned from `MEM_CMA`.
- **Scheduling policies (`include/pocket/aic.h`)**: `POCKET_AIC_GE2D_POLICY_HW` (full hardware offload) and `POCKET_AIC_GE2D_POLICY_SW_ONLY` (disables hardware capability flags for tiled CPU baseline comparisons).

## Build

Include `platforms/aic/SConscript` from a Luban-Lite RT-Thread application `SConscript`:

```python
objs += SConscript(os.path.join(POCKETJS_ROOT, 'platforms', 'aic', 'SConscript'),
                   variant_dir='pocketjs', duplicate=0)
```

Export the host contract and compile the application bundle (targeting `embedded-quickjs-ng-0.16.2` bytecode) before invoking `scons`:

```sh
QJS_SRC=$(python3 platforms/aic/tools/resolve_quickjs.py .)
bun tools/pocket.ts host export --config pocket.host.config.ts --out build/profile
POCKETJS_QUICKJS_SOURCE="$QJS_SRC" bun tools/pocket.ts compile --config pocket.host.config.ts --output build/app.pkb
POCKETJS_ENABLE=1 POCKET_PROFILE_EXPORT_DIR=$PWD/build/profile POCKET_BUNDLE=$PWD/build/app.pkb scons -j16
```

`CONFIG_POCKETJS_FAST_RASTER=y` builds the archive with `--features fast-raster`, the software rasterizer's kernels for `pocket_runtime_config.raster_quality = POCKET_RASTER_FAST`.

`tools/prepare_archive.py` strips soft-float `compiler-rt` C objects from `libpocket_aic_runtime.a` so the archive links against ArtInChip's `e907f` (`rv32imafc` / `ilp32f`) Xuantie GCC toolchain without floating-point ABI conflicts. `SConscript` compiles QuickJS-NG 0.16.2 with `-O2 -DNDEBUG -fno-strict-aliasing -funsigned-char` and exports `PocketjsEmbed(name, path)` to link a `.pkb` file into `.rodata` at 64-byte alignment as `pocketjs_<name>_data` and `pocketjs_<name>_size`.
