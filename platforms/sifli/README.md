# SiFli SF32LB5x platform

**A SiFli program links one Rust archive, the drivers in this directory and
its own composition.** The archive (`programs/sifli/archive`) contains the
canonical runtime and the EPIC renderer's C factory. The program creates a
runtime from its exported host contract, registers the generated QuickJS guest, a
package source, the renderer, the framebuffer display and input sources, and
starts the runner thread. It owns board files, the partition table,
`proj.conf`, framebuffer storage and any switching between applications.

| Unit | Source | Kconfig |
| --- | --- | --- |
| DrawList renderer and its C factory | [`gfx/sifli/render-epic/`](../../gfx/sifli/render-epic) (Rust, `pocket-render-sifli-epic`) | linked through the archive |
| EPIC executor behind `pocket_epic_ops`, VG Lite on SF32LB58 | `epic/` | `POCKETJS_EPIC`, `POCKETJS_EPIC_VGLITE` |
| Register access to EPIC on 52x, 56x, 57x and 58x, in the style of the SDK's `drivers/ll` headers | `ll/ll_epic.h` | |
| `pocket_host_*` heap, panic and log hooks; memory package source | `hooks/hooks.c`, `hooks/package.c` | `POCKETJS` |
| SF32LB57x and SF32LB58x MPU tables | `hooks/mpu.c` | `POCKETJS_MPU_OVERRIDE` |
| Framebuffer ring over the RT-Thread `lcd` device | `display/display.c` | `POCKETJS_DISPLAY` |
| Board keys, touch contacts | `input/keys.c`, `input/touch.c` | `POCKETJS_INPUT_KEYS`, `POCKETJS_INPUT_TOUCH` |
| Generated QuickJS guest with heap and stack limits | `guest/guest.c` | `POCKETJS_GUEST_QUICKJS` |
| Mote scene textures in the QuickJS-NG guest | [`mote/bridge.c`](mote/bridge.c), [shared bindings](../mote/bridge.c) | `POCKETJS_MOTE` |
| Runner thread | `runner/runner.c` | `POCKETJS_RUNNER` |
| Native texture baker | `tools/build/sifli/epic.ts` | |

`include/pocket/sifli.h` declares the drivers;
`gfx/sifli/render-epic/include/pocket/render_sifli_epic.h` declares the renderer factory
and the executor table. Only the runner and `POCKETJS_EPIC_QUEUE` create
threads. Only `epic/` includes EPIC and VG Lite headers, and it owns
`EPIC_IRQHandler`: keep `BSP_USING_EPIC` (the SDK's `drv_epic`) and LVGL out of the build.
**The executor writes EPIC's registers and calls no `HAL_EPIC_*` function.**

## Build

The project's `SConscript` includes the SDK, then this directory, then its own
sources; `Kconfig.proj` sources the menu:

```python
objs.extend(SConscript(os.path.join(POCKETJS_ROOT, 'platforms', 'sifli', 'SConscript'),
                       variant_dir='pocketjs', duplicate=0))
```

```
source "$POCKETJS_ROOT/platforms/sifli/Kconfig"
```

```sh
bun tools/pocket.ts host export --config pocket.host.config.ts --out build/profile
bun tools/pocket.ts compile --config pocket.host.config.ts --output build/app.pkb
bun tools/build/sifli/epic.ts --bundle build/app.pkb --out build/app.epic
POCKET_PROFILE_EXPORT_DIR=$PWD/build/profile scons --board=<board> -j8
```

**Viewport, render scale, raster density and tick rate come from the exported
host contract**, not from Kconfig; the SConscript stops when
`POCKET_PROFILE_EXPORT_DIR` holds no `pocket_profile.h`. `PocketjsEmbed(name,
path)`, exported by the SConscript, links a file in `.rodata` at **64-byte
alignment** as `pocketjs_<name>_data` with its length in the 32-bit
`pocketjs_<name>_size`; programs embed the bundle and the `.epic`
table with it.

The embedded file is a dependency of its assembly **object**, so replacing
bundle or texture bytes rebuilds the `.incbin` object. A program link also
depends on the Rust archive even though it is passed through `LINKFLAGS_POST`.

With `POCKETJS_RUST_FROM_SOURCE=y` the SConscript runs `cargo build --release
--locked --no-default-features --target thumbv8m.main-none-eabihf` on
`programs/sifli/archive` from the checkout root, so rustup selects the
toolchain in `rust-toolchain.toml`; the target must be installed. Without it,
`POCKET_RUNTIME_ARCHIVE` names a prebuilt `libpocket_sifli_runtime.a`. **Every
SF32LB5x HCPU is a Cortex-M33 with FPU; one target serves 52x through 58x.**

## Renderer

**The target is a device-owned RGB565 framebuffer; the renderer is Deferred.**
A display hands out device handle N for `framebuffers[N - 1]`, and the
executor binds the same array. The presentation coordinator supplies the
damage rectangles of the framebuffer it acquired, so damage history follows
each framebuffer's retained pixels.

Per frame the renderer decodes the DrawList once with `pocket-render`,
recovers the rectangles and quads the core flattened into triangle pairs, and
groups consecutive coverage-only texture quads into one A8 run. For each
damage rectangle it clears the covering logical pixels and replays every
planned item clipped to it. An item goes to hardware when the executor's
capabilities include it and its physical area reaches the executor's
threshold; otherwise it joins a CPU batch.

| DrawList operation | Hardware command | CPU path |
| --- | --- | --- |
| RECT, opaque | `Fill` | below `min_fill` |
| RECT, translucent | `FillAlpha`, else an A8 plane filled with the alpha | below `min_blend` |
| GRAD_RECT | `Gradient` for unclipped opaque two-stop gradients | clipped or translucent |
| GLYPH_RUN | atlas coverage in an A8 plane, one `BlendA8` per band | below `min_blend` |
| TEX_QUAD, coverage-only texture | consecutive quads in one A8 plane | below `min_blend` |
| TEX_QUAD, other textures | `Blit` of a registered texture | fractional texel edges, no registration, tint or vertical mirror without the capability |
| TEX_TRI pair | `Blit` when upright; `BlitQuad` on 57x and with VG Lite; `BlitRotate` on 52x after preflight | unpaired, no registration, unsupported transform |
| TRI pair, flat color | `Fill`/`FillAlpha` when upright, else a solid `BlitQuad` with VG Lite | unpaired, Gouraud colors |
| SCISSOR, TEXT_RUN | none | none |

**Damage clips writes without changing a scaled texture's sampling map.**
An on-screen quad within the coordinate limit keeps its original source and
destination rectangles and passes damage/scissor bounds as `Blit.clip`.
Fractional UVs introduced only by damage do not force CPU rendering. Larger
or off-screen quads still need an integral source crop; source UVs are never
rounded to make a hardware operation fit.

**The CPU never writes a framebuffer.** A CPU batch renders with
`engine/raster` into one of two SRAM tiles after `TileOut` copied the target
band into it and a fence completed the copy; `TileIn` copies it back. A8 runs
larger than a plane split into row bands, and a plane is rewritten only after
a fence retired the blend that read it. Fills and bands split at
`EPIC_COORD_MAX` (**1010 on 56x/58x, 505 on 52x/57x**).

CPU texture and triangle fallbacks bound their copied tiles to their
geometry, intersected with damage and scissors. Triangle fallback traverses the exact covered interval
of each row and steps integer edge weights, preserving the rasterizer's
pixel-center coverage and UV interpolation.

**52x rotates native texture rectangles through EPIC.** `BlitRotate` keeps
the source rectangle and four destination vertices, with a separate clip.
The executor's read-only `can_blit_rotate` callback fits rotation and uniform
scale to the rounded vertices before the renderer submits a command. The
angle is quantized to 0.1 degree and inverse scale to units of 1/1024.
After quantization, every vertex must remain within **one physical pixel per
axis** of its supplied position. The source width plus height and destination
extents must each fit the coordinate limit. Reflections, nonuniform scales,
shear and perspective outside that tolerance, RGB tint and missing native
registrations retain CPU rendering. Solid-color triangles still require
VG Lite or CPU rendering.

The engine rotates texel centers; the executor offsets the edge-based DrawList
mapping by half a texel/pixel to preserve placement. EPIC's sampling and edge
coverage need not match the software rasterizer at arbitrary angles. Damage
and scissors clip the hardware result without changing its mapping. The
rotation capability is separate from `blit_quad`; 52x does not enable VG
Lite. Older executor ops tables omit the optional tail callback and keep
the CPU path.

**57x draws a projected image with one 3x3 matrix.** The core emits a 2.5D
image as up to 64 cells of two triangles, and a clipped one as a fan. The
renderer fits one projective map to all of them and submits one `BlitQuad`
when every vertex lands within **1.5 pixels** of its position; other images
keep CPU rendering. The executor inverts the map and draws the part of the clip that
the quad's bounding box covers. The matrix applies to EPIC's layer 2,
which **reads no L8 texture on 57x**: the registers accept the format and the
blend changes no pixel. The executor therefore samples an L8 texture from a
BGRA8888 copy in SRAM, reduced by a power of two until it fits **64 KB**
(256x256 becomes 128x128). Other textures of 16 to 64 KB are copied as they
are. `POCKETJS_EPIC_SRAM_TEXTURES` sets the size of that pool in units of
64 KB; a copy takes 16, 32 or 64 KB of it and replaces the least recently used
ones. When the projected images on screen exceed the pool, every frame copies
again. A 256x256 L8 copy takes **6 ms** on the HCPU at 240 MHz. One pixel of a
projected RGB565 image costs about **43 ns from SRAM, 115 ns from PSRAM2 and
310 ns from flash**.

**Projected images are drawn without the columns that later opaque images
cover.** This applies to images with vertical left and right edges, such as a
row of covers turned around their vertical axes.

**With `POCKETJS_EPIC_QUEUE` a thread starts each command when the previous
one completes**, so the guest and the renderer run while EPIC draws. It is on
by default for 57x. `pocket_sifli_epic_after` runs a callback behind the
commands submitted so far.

The frame's last commands stay in flight after `render` returns; the next
render, the coordinator's renderer wait or retirement completes them through
the executor's `end`. A frame that blits a portable registration completes
before `render` returns, because the core's texture storage is borrowed for
that call only. The renderer does not declare zero-copy: the C renderer
adapter waits inside zero-copy calls, which would remove the overlap with the
next guest turn.

## Three.js scenes in TSX

The [Mote program](../../programs/sifli/mote/README.md) compiles Three.js
scenes into binary assets at build time. **One guest drives the TSX page
and its scene clocks.** The program attaches the Mote bindings before boot,
then calls `pocket_mote_draw` between the guest update and presentation.
Each changed scene updates a PocketJS image texture. The component supports
layout, clipping and overlays in the same DrawList as the rest of the page.

## Native textures

**Textures reach hardware through registrations.** If a program provides
an `.epic` table, the first blit of a texture revision computes a source
digest to find a native copy. Without a match, VG Lite can register portable
bytes. On SF32LB57, `POCKETJS_EPIC_BGR565` converts a portable BGR565
texture to a 64-byte aligned RGB565 copy in the PocketJS heap. Each live
copy uses two bytes per pixel. An unsupported layout or allocation failure
leaves the texture on the CPU. The cache keys registrations by handle and
revision and releases old revisions after their last submission completes.

`epic.ts` turns every `ui:img.*` entry of a bundle's pak into one 64-byte aligned
payload in EPIC channel order: **RGB565 with red in the high bits, BGRA8888,
or L8 behind a 1024-byte BGRA palette**. `--opaque RRGGBB` composites `RGBA8`
alpha over one color at bake time and stores opaque RGB565. `--rgb888` stores an
`RGBA8` image without transparency as RGB888: 57x dithers it to the RGB565
framebuffer, and VG Lite does not read it. The source digest
is FNV-1a 64 over the texture's width, height, `TEX_FORMAT` code, `INDEXED8` palette and
decoded pixels, as `native::source_digest` computes it. The core keeps the
portable bytes, so software fallback reads the same texels.

The executor reads registered storage from **64-byte aligned addresses** and
cleans it from the data cache once at registration. The `.epic` table meets
the alignment when linked with `PocketjsEmbed`. Core texture storage carries
no such guarantee: portable registrations of unaligned textures return
`POCKET_STATUS_UNSUPPORTED` and those textures render on the CPU.

## Buffers

- **Framebuffers belong to the program.** It places them in memory EPIC and
  the LCD controller read without cache maintenance and passes the same array
  to `pocket_sifli_epic_create` and `pocket_sifli_display_create`. On SF32LB57 and
  SF32LB58 the program links them into PSRAM2 (`0x62000000..0x62FFFFFF`) and
  enables `POCKETJS_MPU_OVERRIDE`, which marks that window non-cacheable at
  startup and keeps PSRAM1 cached. With the override the display rejects
  framebuffers outside PSRAM2.
- **A8 planes and fallback tiles live in on-chip SRAM** (`L1_NON_RET_BSS`), two
  of each, `POCKETJS_EPIC_MASK_TILE_KB` and `POCKETJS_EPIC_CPU_TILE_KB` each,
  **64 KB by default, 256 KB in all**.
- The `pocket_host_*` hooks allocate in constant time from one heap of
  `POCKETJS_HEAP_KB` (**7 MiB by default**) in cached PSRAM; the QuickJS guest
  allocates from the same heap under its own `heap_limit`.

## Presentation

The display declares device-owned targets, device frame storage, partial
refresh and double buffering; each framebuffer reports its own buffer
identity. A frame takes the most recently presented framebuffer that the
panel neither scans nor is being switched to: **two framebuffers alternate**,
and a third covers a present that timed out.

Flush starts one `draw_rect_async` of the whole framebuffer after the renderer
wait. Display wait returns at its `tx_complete`, which makes that framebuffer
the scanned one; a wait longer than `wait_timeout_ms` fails and keeps the
framebuffer reserved until the present lands. The EPIC executor keeps **one
interrupt-driven transaction in flight**; a command for the other engine
drains the one in use, and begin, fence and end drain both.

**With `epic` set in the display configuration, the transfer starts behind the
frame's rendering on the EPIC thread.** The display then declares
`POCKET_DISPLAY_QUEUED_FLUSH` and display wait returns once the transfer has
started; the display keeps the framebuffer out of the rotation until
`tx_complete`.

**The display and touch drivers raise the SDK's `lcd_task` and `tpread`
threads above the thread that creates them**, which runs the runtime.
`lcd_task` starts each transfer and reports its end. Below the runtime's
priority it waits until that thread sleeps, and a rendered frame can miss the
panel's TE signal.

`panel_memory` describes a panel that shows a copy in its own memory, such as
a CO5300 on QSPI. A framebuffer is free when its transfer completes, so two
framebuffers overlap rendering with the transfer. Such a panel receives **the
rows damaged in the last two frames** instead of the whole framebuffer. A pixel
that alternates between two values on every frame is in neither: the panel
shows one of them until the alternation ends.

## Open on a board

Host regression checks for damage, fallback pixels and triangle coverage:

```sh
cargo test --locked -p pocket-raster -p pocket-render-sifli-epic -p pocketjs-core
cargo clippy --locked -p pocket-raster -p pocket-render-sifli-epic --all-targets --no-deps -- -D warnings
cargo test --locked -p pocket-render-sifli-epic --features cabi
```

The rotation preflight also runs on the host, with address/undefined-behavior
sanitizers and no SDK dependency:

```sh
mkdir -p .pocket-build/validation/rotation/host
cc -std=c11 -Wall -Wextra -Werror -fsanitize=undefined,address \
  -Igfx/sifli/render-epic/include -Icontracts/generated \
  platforms/sifli/epic/rotate.c platforms/sifli/tests/rotation_geometry.c \
  -lm -o .pocket-build/validation/rotation/host/geometry
.pocket-build/validation/rotation/host/geometry
```

For a hardware clipping check, add `tests/clip_selftest.c` to the diagnostic
program and call `pocket_sifli_epic_test_clip(epic, framebuffers[0],
framebuffers[1], width, height)` after creating the executor, before starting
the renderer. It repaints both buffers and compares every pixel of a clipped
scaled alpha blit to a full blit, including supported mirror modes; pixels
outside the clip must retain the background. It returns 0 on success and
prints the first mismatch otherwise. This checks EPIC output without a panel.

Add `tests/rotation_selftest.c` and call `pocket_sifli_epic_test_rotation`
with the same arguments on 52x, using buffers of at least 128x128. It checks
32 combinations of rotation, scale, atlas cropping, global alpha and partial
off-screen placement. It compares clipped/full hardware output pixel for
pixel, checks colored landmarks, and compares every pixel at 0/90/180/270
degrees and unit scale against an independent expected image. Both tests
repaint the buffers and must run before the renderer starts.

A link result is not a device run. Open:

- that `tx_complete` of a RAM-less DPI panel follows the switch of the scanned
  framebuffer, which the two-framebuffer rotation depends on;
- VG Lite channel order for tints, `VG_LITE_BLEND_SRC_OVER` over straight-alpha
  sources, projective sampling phase and its alignment requirement for
  registered portable textures;
- per-transaction cost behind `POCKETJS_EPIC_MIN_PIXELS` and the engine switch
  cost;
- runner pacing on the RT-Thread tick and the guest stack limit on the runner
  thread.

Keep UART logs, maps and receipts in ignored
`.pocket-build/validation/<task>/<run>/` or an artifact store.
