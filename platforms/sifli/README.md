# SiFli SF32LB5x platform

**A SiFli program links one Rust archive, the drivers in this directory and its
own composition.** The archive (`programs/sifli/archive`) contains the canonical
runtime and the EPIC renderer's C factory. The program calls
`pocket_sifli_heap_init`, creates a runtime from its exported host contract,
registers the generated QuickJS guest, a package source, the renderer, the
framebuffer display and input sources, and starts the runner thread. It owns
board files, the partition table, `proj.conf`, framebuffer storage and any
switching between applications.

| Unit | Source | Kconfig |
| --- | --- | --- |
| DrawList renderer and its C factory | [`gfx/sifli/render-epic/`](../../gfx/sifli/render-epic) (Rust, `pocket-render-sifli-epic`) | linked through the archive |
| EPIC executor behind `pocket_epic_ops`, VG Lite on SF32LB58 | `epic/` | `POCKETJS_EPIC`, `POCKETJS_EPIC_VGLITE` |
| Register access to EPIC on 52x, 56x, 57x and 58x, in the style of the SDK's `drivers/ll` headers | `ll/ll_epic.h` | |
| Register access to the decoder of EZIP, SiFli's lossless compressed image format, on the same chips | `ll/ll_ezip.h` | |
| `pocket_host_*` heap, panic and log hooks; memory package source | `hooks/hooks.c`, `hooks/package.c` | `POCKETJS` |
| SF32LB57x and SF32LB58x MPU tables | `hooks/mpu.c` | `POCKETJS_MPU_OVERRIDE` |
| Framebuffer ring over the RT-Thread `lcd` device | `display/display.c` | `POCKETJS_DISPLAY` |
| Board keys, touch contacts | `input/keys.c`, `input/touch.c` | `POCKETJS_INPUT_KEYS`, `POCKETJS_INPUT_TOUCH` |
| Generated QuickJS guest with heap and stack limits | `guest/guest.c` | `POCKETJS_GUEST_QUICKJS` |
| Runner thread | `runner/runner.c` | `POCKETJS_RUNNER` |
| Native texture baker and its EZIP encoder | `tools/build/sifli/epic.ts`, `tools/build/sifli/ezip.ts` | |

`include/pocket/sifli.h` declares the drivers;
`gfx/sifli/render-epic/include/pocket/render_sifli_epic.h` declares the renderer
factory and the executor table. Only the runner and `POCKETJS_EPIC_QUEUE` create
threads. Only `epic/` includes EPIC and VG Lite headers, and it owns
`EPIC_IRQHandler` and, with `POCKETJS_EPIC_EZIP`, `EZIP_IRQHandler`: keep
`BSP_USING_EPIC` (the SDK's `drv_epic`) and LVGL out of the build. With
`POCKETJS_EPIC_EZIP` nothing else in the program may use the SDK's EZIP HAL.
**The executor writes EPIC's registers and calls no `HAL_EPIC_*` function.**

## Build

The project's `SConscript` includes the SDK, then this directory, then its own
sources; `Kconfig.proj` sources the menu, and `proj.conf` sets
`CONFIG_POCKETJS=y`:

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
table with it. **Pass `--raw` to `epic.ts` for a program that opens VG Lite or
sets `POCKETJS_EPIC_EZIP=n`**: both leave EZIP images to the CPU.

The embedded file is a dependency of its assembly **object**, so replacing
bundle or texture bytes rebuilds the `.incbin` object. A program link also
depends on the Rust archive even though it is passed through `LINKFLAGS_POST`.

With `POCKETJS_RUST_FROM_SOURCE=y` the SConscript runs `cargo build --release
--locked --no-default-features --target thumbv8m.main-none-eabihf` on
`programs/sifli/archive` from the checkout root, so rustup selects the
toolchain in `rust-toolchain.toml`; the target must be installed.
`POCKETJS_FAST_RASTER=y` adds `--features fast-raster`, the software
rasterizer's kernels for `pocket_runtime_config.raster_quality =
POCKET_RASTER_FAST`. Without `POCKETJS_RUST_FROM_SOURCE`,
`POCKET_RUNTIME_ARCHIVE` names a prebuilt `libpocket_sifli_runtime.a`. **Every
SF32LB5x HCPU is a Cortex-M33 with FPU; one target serves 52x through 58x.**

## Options

| Option | Default | Effect and memory |
| --- | --- | --- |
| `POCKETJS` | n | The component itself; every other option depends on it |
| `POCKETJS_HEAP_KB` | 7168 | Heap of Rust and QuickJS in cached PSRAM |
| `POCKETJS_MPU_OVERRIDE` | n | 57x and 58x: PSRAM2 non-cacheable, see [Buffers](#buffers) |
| `POCKETJS_RUST_FROM_SOURCE` | n | Builds the archive with cargo |
| `POCKETJS_FAST_RASTER` | n | Adds the kernels of `POCKET_RASTER_FAST` |
| `POCKETJS_SRAM_CODE` | n, not offered on 58x and on 56x with standby | Code of the core, the damage tracker and the runtime in SRAM, 55 KB |
| `POCKETJS_DISPLAY`, `POCKETJS_INPUT_KEYS`, `POCKETJS_INPUT_TOUCH` | y where the SDK enables the device | LCD, key and touch drivers |
| `POCKETJS_GUEST_QUICKJS` | y with `PKG_USING_QUICKJS` or `POCKETJS_QUICKJS_EXTERNAL`, else not offered | QuickJS guest |
| `POCKETJS_QUICKJS_EXTERNAL` | n, not offered with `PKG_USING_QUICKJS` | The project supplies QuickJS |
| `POCKETJS_QUICKJS_BELLARD` | y | Signatures of Bellard's engine; n for QuickJS-NG |
| `POCKETJS_RUNNER` | y | Runner thread |
| `POCKETJS_EPIC` | y | Executor; its queue of prepared drawings (the ring, see [Executor](#executor)) takes 6 KB of SRAM |
| `POCKETJS_EPIC_QUEUE` | y on 57x, else n | Thread for `pocket_sifli_epic_after`, 5 KB of stack |
| `POCKETJS_EPIC_SRAM_CODE` | y on 52x and 57x, n on 56x, not offered on 58x and on 56x with standby | Renderer and executor code in SRAM, 79 KB |
| `POCKETJS_EPIC_MASK_TILE_KB` | 16 | Size of each of the two SRAM planes in which the CPU composes coverage and small images (scratch planes) |
| `POCKETJS_EPIC_CPU_TILE_KB` | 16 | Size of each of two tiles for CPU drawing in SRAM |
| `POCKETJS_EPIC_SRAM_TEXTURES` | 2 on 57x, 1 on 52x, not offered on 56x and 58x | Copies of turned and projected images, 64 KB of SRAM per unit; 0 on 52x leaves them out |
| `POCKETJS_EPIC_EZIP` | y | EZIP images through the chip's decoder |
| `POCKETJS_EPIC_BGR565` | n, 57x only | RGB565 copies of dynamic textures, two bytes per pixel of the PocketJS heap |
| `POCKETJS_EPIC_MAX_TEXTURES` | 32 | Textures that all renderers of the executor keep registered |
| `POCKETJS_EPIC_MIN_PIXELS` | 64 | Physical pixels below which an operation joins a CPU batch next to it |
| `POCKETJS_EPIC_VGLITE` | y with `USING_VGLITE` | VG Lite on 58x |
| `POCKETJS_EPIC_VGLITE_POOL_KB` | 320 | VG Lite's pool in SRAM |
| `POCKETJS_EPIC_VGLITE_CMD_KB` | 64 | Each of two command buffers, taken from that pool |

**With these defaults the EPIC and VG Lite options of this table take 213 KB of
SRAM on 52x, 282 KB on 57x, 70 KB on 56x and, with VG Lite, 390 KB on 58x**;
`POCKETJS_SRAM_CODE` adds 55 KB. The SDK's heap is the SRAM that the program
leaves free, and the stacks of the main thread and of the runner come out of it.
On `sf32lb57-lcd_n16r8_qspi`, which gives the HCPU 447 KB, a program with
QuickJS, display, touch, keys and runner leaves 101 KB with these defaults. The
renderer also takes up to 45,056 bytes of the PocketJS heap for glyphs and 16 KB
for the alpha of small coverage textures.

**The program sets the size of the renderer's texture cache in
`pocket_epic_config.max_textures`**: 1 through `POCKETJS_EPIC_MAX_TEXTURES`. The
cache registers a new texture before it releases the one it evicts, so the
executor's registry has one entry more than the option says. Renderers that
share the executor's ops share its registry, so their `max_textures` must add up
to at most that option; the CPU draws the images that find no entry. With 0 the
CPU draws every image except coverage-only textures.

**`POCKETJS_EPIC_SRAM_CODE` and `POCKETJS_SRAM_CODE` place functions that run
for every operation or node of a frame in SRAM.** The first covers the renderer
and the executor. Over 12 recorded scenes of 480x272 pixels a full frame takes
**1.48 times as long from flash on 52x and 1.66 times on 57x**. The second covers
the code that builds the DrawList and finds its damage. A gallery of 480x480
pixels on 57x, with its JavaScript, takes **6.0 ms per frame with it and 7.0 ms
without**; its effect on 52x is not measured.

The SConscript lists the Rust functions by path. It copies the archive with them
in `.l1_ret_text_pocketjs` sections and prints the paths that it does not find
in the archive; the executor marks its own functions with `EPIC_FRAME_CODE`. The
SDK's linker script collects these sections in `.retm_data`, which the startup
code copies from flash. 58x has neither option: its linker script places the
sections in `RET_RAM`, a retention memory of 64 KB, which does not hold them.
56x keeps the first 128 KB of its SRAM in standby. The sections stand in front
of the SDK's wake-up code and would push it out of them, so 56x has neither
option with `PM_STANDBY_ENABLE`.

## Renderer

**The target is a device-owned RGB565 framebuffer; the renderer is Deferred.**
A display hands out device handle N for `framebuffers[N - 1]`, and the
executor binds the same array. The presentation coordinator supplies the
damage rectangles of the framebuffer it acquired, so damage history follows
each framebuffer's retained pixels.

**A renderer serves one runtime.** Its texture and glyph caches are keyed by that
runtime's handles and revisions, which every runtime counts from the same start.
A program that switches between runtimes creates a renderer for each; they can
share the executor's ops.

Per frame the renderer decodes the DrawList once with `pocket-render`, recovers
the rectangles and quads the core flattened into triangle pairs, and groups
consecutive coverage-only texture quads and neighbouring small rectangles. For
each damage rectangle it starts at the last item that covers the whole rectangle
with opaque pixels, or clears the rectangle to black, and replays the items from
there clipped to it. An item goes to hardware when the executor's capabilities
include it, whatever its size, unless it joins a CPU batch.

In the table, a registration is the executor's handle for a texture that
hardware can read, and strips are the parts of a sprite sheet stacked in one
EZIP stream; see [Native textures](#native-textures).

| DrawList operation | Hardware command | CPU path |
| --- | --- | --- |
| RECT, opaque | `Fill` | none |
| RECT, translucent | `Fill` over a known color, else `FillAlpha` | none |
| consecutive RECTs of up to 192 pixels each | one `BlendImage` that the CPU composes in a scratch plane, when that costs less than a fill each | none |
| GRAD_RECT | `Gradient`, clipped and translucent ones included; at render scale 1 one `Fill` per color band when that costs less | unknown direction |
| GLYPH_RUN | coverage in a scratch plane, `BlendA8` for the rows that hold any | none |
| TEX_QUAD, coverage-only texture | consecutive quads in scratch planes, `BlendA8` | none |
| TEX_QUAD, other textures | `Blit` of a registered texture | fractional texel edges, no registration, source across two strips, RGB tint without VG Lite, vertical mirror of an EZIP image or on 56x and 58x without VG Lite |
| TEX_TRI pair or mesh | `Blit` when upright; `BlitQuad` on 57x and with VG Lite; `BlitRotate` on 52x when `can_blit_rotate` accepts the vertices | unpaired, no registration, source across two strips, RGB tint without VG Lite, unsupported transform |
| TRI pair, flat color | as RECT when upright; else a solid `BlitQuad` with VG Lite, or antialiased coverage and `BlendA8` | unpaired, Gouraud colors |
| SCISSOR, TEXT_RUN | none | none |

**A small operation next to a pending CPU batch joins that batch.** An operation
of fewer than `POCKETJS_EPIC_MIN_PIXELS` physical pixels joins if the batch's
bounding box grows by fewer than 125 pixels: a command costs about 1,000 cycles
and a pixel of the batch 8. Without a pending batch the operation goes to
hardware.

**Damage clips writes without changing a scaled texture's sampling map.** A quad
keeps its original source and destination rectangles and passes damage/scissor
bounds as `Blit.clip`; its destination may reach past the target and measure up
to 32,767 pixels per axis. Fractional UVs introduced by damage do not force CPU
rendering. A larger quad needs an integral source crop; source UVs are never
rounded to make a hardware operation fit.

**Pixels that later items hide are left out.** Fills and gradients of 600
physical pixels or more are cut along opaque rectangles and gradients of at
least 600 logical pixels that come later, where the pixels saved cost more than
the added commands. A fill or gradient of fewer than 8,000 physical pixels is
cut along the next 12 of these areas at most, a larger one along all of them.

**Drawing over a known color does not read the framebuffer.** The renderer
keeps a list of up to **48 areas** of a damage rectangle with the color that
each of them holds. The command for a blend, gradient or image that lies on one
color carries that color, and EPIC blends with it instead of reading the target.
The resulting pixels are the same. A coverage blend into PSRAM takes **2.4
instead of 5.7 cycles per pixel**. A translucent fill over one known color
becomes an opaque fill. One of at least 1,500 pixels over several known colors
is cut along them into at most 8 parts, when the engine saves more than 3,000
cycles for each added command.

**Coverage and small images are composed in two scratch planes.** The renderer
hands out windows of one plane from front to back, then turns to the other plane
and waits for the last command that reads it. A run larger than a plane is split
into row bands. The rows of a window without coverage are left out when that
saves more than another command costs.

**Glyphs are composed from a cache in RAM**, because a font atlas can lie in
flash. The cache holds the box around the coverage of each glyph, keyed by font
revision, font slot and glyph id, in a pool of **32 KB with a table of 512
entries**. The first glyph allocates both from the PocketJS heap; if that fails,
all glyphs come from the atlas. So do glyphs whose box exceeds 4 KB, fonts
without a revision and atlases whose density differs from the render scale. The
cache is full at 256 glyphs or when the pool has no room. Further glyphs are
drawn from the atlas, and after 1,024 of these draws the renderer empties the
cache and fills it again.

**The CPU never writes a framebuffer.** A CPU batch renders with `engine/raster`
into one of two SRAM tiles, and `TileIn` copies the tile to the target. The tile
starts with the known color of its area; without one, `TileOut` copies the
target into it and the CPU waits for that copy. A command that touches the
pixels of a pending batch comes after the batch. Two operations share a batch
when one bounding box costs no more than two batches.

Fills, gradients, upright blits and row bands are split where a side exceeds
`EPIC_COORD_MAX` (**1010 pixels on 56x/58x, 505 on 52x/57x**). A turned or
projected image is not split: the CPU draws it when the part of its bounding box
inside the damage and scissors exceeds `EPIC_COORD_MAX` on a side.

CPU texture and triangle fallbacks bound their copied tiles to their geometry,
intersected with damage and scissors. Triangle fallback traverses the exact
covered interval of each row and steps integer edge weights, preserving the
rasterizer's pixel-center coverage and UV interpolation.

**Projected images are drawn without the columns that later opaque images
cover.** This applies to images with vertical left and right edges, such as a
row of album pictures turned around their vertical axes.

The frame's last commands stay in flight after `render` returns; the next
render, the coordinator's renderer wait or retirement completes them through
the executor's `end`. A frame that blits a portable registration completes
before `render` returns, because the core's texture storage is borrowed for
that call only. The renderer does not declare zero-copy: the C renderer
adapter waits inside zero-copy calls, which would remove the overlap with the
next guest turn.

## Executor

**EPIC's interrupt starts each drawing when the previous one completes.**
Submitting a command checks it and prepares its drawings in a ring of **32 jobs
in 6,144 bytes of on-chip SRAM**, so the guest and the renderer run while EPIC
draws. The module clock runs while the ring holds jobs. A thread that waits
polls for 10,000 cycles and then sleeps on a semaphore. A submit into a full
ring polls for one free job and sleeps until 8 are free. A drawing that does not
end within 100 ms, plus 1 ms per 128 pixels, makes the executor reset the
engine, drop the ring and return `POCKET_STATUS_FAILED` until the frame's `end`.

The renderer waits through `pocket_epic_ops.wait`, which returns when the first
n commands of the frame have completed and leaves later ones in flight. When the
ops table has no `wait`, the renderer calls `fence`, which waits for all
submitted commands. On 58x a command for the other engine drains the one in use,
and begin, fence and end drain both.

**`pocket_sifli_epic_after` runs a callback behind the commands submitted so
far**, on the thread that `POCKETJS_EPIC_QUEUE` adds. It holds 8 callbacks and
blocks when they are all pending. Without the option it returns
`POCKET_STATUS_UNSUPPORTED`. **Later commands do not wait for the callback**: they
run before, during or after it. The callback must not program the engines, and
the code that hands out a render target which the callback frees has to wait for
the callback, as the display does.

**A picture longer than 505 pixels (1010 on 56x/58x) is drawn in spans.** EPIC
finds the source position of a pixel by adding a step with 16 fraction bits once
per pixel, so the rounding error of the step grows along the row. Each span of a
gradient or a scaled image starts at its exact position, which resets the error.
Spans begin at fixed pixels of the picture, so a clipped drawing shows the same
pixels as the full one.

**A magnified, horizontally mirrored image can take extra drawings.** EPIC draws
a mirrored row one pixel too far right when the position behind its last pixel
needs no further source column. This occurs when a span begins between two
source columns, at the left edge of a clip or behind an earlier span. The
executor then draws the target columns up to the next source column one by one,
**at most 16 extra drawings per span**. When that source column is more than 16
target pixels away, the executor starts the row one step earlier instead, with
at most one extra drawing; some pixels of the left column can then show a wrong
mix of two texels.

**52x rotates native texture rectangles through EPIC.** `BlitRotate` keeps
the source rectangle and four destination vertices, with a separate clip.
The executor's read-only `can_blit_rotate` callback fits rotation and uniform
scale to the rounded vertices before the renderer submits a command. The
angle is quantized to 0.1 degree and inverse scale to units of 1/1024.
After quantization, every vertex must remain within **one physical pixel per
axis** of its supplied position. The source width plus height and destination
extents must each fit the coordinate limit. Reflections, nonuniform scales,
shear and perspective outside that tolerance, RGB tint and missing native
registrations retain CPU rendering. 56x turns no image, and 58x turns images
through VG Lite.

The engine rotates texel centers; the executor offsets the edge-based DrawList
mapping by half a texel/pixel to preserve placement. EPIC's sampling and edge
coverage need not match the software rasterizer at arbitrary angles. Damage
and scissors clip the hardware result without changing its mapping. The
rotation capability is separate from `blit_quad`; 52x does not enable VG
Lite. Older executor ops tables omit the optional tail callback and keep
the CPU path.

**57x draws a projected image with one 3x3 matrix.** The core emits a 2.5D image
as up to 64 cells of two triangles, and a clipped one as a fan. The renderer
fits one projective map to all of them and submits one `BlitQuad` when every
vertex lands within **1.5 logical pixels** of its position; other images keep
CPU rendering. The executor inverts the map and draws the part of the clip that
the quad's bounding box covers. The matrix applies to EPIC's layer 2, which
**reads no L8 texture on 57x**: the registers accept the format and the blend
changes no pixel. The executor therefore samples an L8 texture from a BGRA8888
copy in SRAM, reduced by a power of two until it fits **64 KB** (256x256 becomes
128x128). A 256x256 L8 copy takes **6 ms** on the HCPU at 240 MHz.

**Turned and projected images are read from copies in SRAM.** EPIC spends about
**13 cycles on a turned pixel from SRAM, 71 to 110 from PSRAM and 260 to 283
from flash**. The engine copies a texture of up to 64 KB as a job of the ring,
ahead of the drawing that reads it, when the drawing covers at least one pixel
per 32 bytes of the texture. A larger texture is read in place, except L8
textures and EZIP images on 57x, which are reduced.
`POCKETJS_EPIC_SRAM_TEXTURES` sets the size of the pool; a copy takes 16, 32 or
64 KB of it and replaces the least recently used ones. When the turned and
projected images on screen need more than the pool, the engine copies their
textures again in every frame.

## Native textures

**Textures reach hardware through registrations.** If a program provides an
`.epic` table, the first blit of a texture revision computes a digest of the
portable texture and looks up its native copy. Without a match, portable
`RGB565` textures register as `EPIC_RGB565` without channel conversion when
64-byte aligned, and VG Lite can register all portable layouts. On SF32LB57,
`POCKETJS_EPIC_BGR565` converts a portable `BGR565` texture (or copies an
unaligned portable `RGB565` texture) to a 64-byte aligned RGB565 copy in the
PocketJS heap. Each live copy uses two bytes per pixel. An unsupported layout or
allocation failure leaves the texture on the CPU. The cache keys registrations
by handle and revision and releases old revisions after their last submission
completes.

**EZIP streams are drawn through the chip's decoder** (`POCKETJS_EPIC_EZIP`). An
upright image is decoded into the layer that draws it, and the decoder stops at
the last row the drawing samples. A 130x90 RGB888 image takes **155,000 cycles
from a stream of 18,715 bytes in flash and 385,000 as BGRA8888 pixels in flash**
on 52x. A turned or projected image is decoded into the SRAM pool first. 57x
halves the sides of a stream until its copy fits 64 KB; 52x draws a turned
stream above 64 KB on the CPU. Registration returns `POCKET_STATUS_UNSUPPORTED`
for a stream with a side above 1024 pixels, with a compression window above 2048
bytes on 57x or 8192 bytes on the other chips, or with VG Lite open. A stream
one pixel wide or high is drawn from a copy and is refused without an SRAM pool:
on 56x and 58x, and on 52x with `POCKETJS_EPIC_SRAM_TEXTURES=0`. `Blit` of a
stream rejects a vertical mirror. A decoder error fails the frame with
`POCKET_STATUS_FAILED`, and the executor resets the decoder. **The decoder does
not check the stream's Adler-32**: a stream with corrupted bytes that the
decoder accepts shows wrong pixels and reports no error.

`epic.ts` bakes every `ui:img.*` and `ui:sprite.*` entry of a pak, which it
takes from a bundle (`--bundle <app.pkb>`) or reads from a file
(`--pak <assets.pak>`), into a 64-byte aligned payload in EPIC channel order:
**RGB565 with red in the high bits, BGRA8888, or L8 behind a 1024-byte BGRA
palette**.
`--opaque RRGGBB` composites `RGBA8` alpha over one color at bake time and
stores opaque RGB565. `--rgb888` stores an `RGBA8` image without transparency as
RGB888: 57x dithers it to the RGB565 framebuffer, and VG Lite does not read it.

**The table stores an EZIP stream in place of a payload when the stream takes
less space.** `tools/build/sifli/ezip.ts` encodes it; the build runs no vendor
program. The stream holds the pixels of the raw payload without loss: ARGB8888
for an image with transparency, RGB565 when that keeps every bit, else RGB888.
Its window is 2048 bytes, which every chip decodes. Images one pixel wide or
high stay raw, RGB888 payloads stay raw for the dithering, and `--raw` keeps
every payload raw. `epic.ts` compares the two sizes and not the drawing costs.
Drawing a narrow part of a wide image takes the engine longer from a stream than
from raw pixels; `--raw` avoids this.

**Sprite sheets are stored as strips.** The decoder decodes whole rows, from the
start of the 32-row block that holds the first row of a drawing, so drawing one
sprite of a sheet takes the decoding time of the sheet's full width. `epic.ts`
cuts the stream of a sheet between its columns into strips that lie one below
the other, as many as the 1024 rows of a stream hold. For the gallery's 25
sheets, strips take **3.4 % more flash than whole sheets**. A blit whose source
rectangle spans two strips goes to the CPU.

The table has version 2: a 16-byte header, then one 32-byte entry per distinct
texture, sorted by digest.

| Offset | Type | Field of an entry |
| --- | --- | --- |
| 0 | u64 | source digest |
| 8, 12 | u32 | offset and length of the payload |
| 16, 18 | u16 | width and height of the payload, with its strips stacked |
| 20 | u8 | format: 0 RGB565, 1 BGRA8888, 2 L8, 3 RGB888, 4 EZIP |
| 21 | u8 | flags; bit 0: every texel of the portable texture is opaque |
| 22 | u16 | strips, 1 for images and raw payloads |
| 24 | | 8 reserved bytes |

The source digest is FNV-1a 64 with a little-endian 32-bit word in place of each
byte: width and height in one word, the `TEX_FORMAT` code, the `INDEXED8`
palette and the decoded pixels, padded with zeros to a whole word, as
`native::source_digest` computes it. **The renderer rejects a table of another
version**, so bake the table with the `epic.ts` of the same checkout. The core
keeps the portable bytes, so software fallback reads the same texels.

The executor reads registered storage from **64-byte aligned addresses** and
cleans it from the data cache once at registration. The `.epic` table meets
the alignment when linked with `PocketjsEmbed`. Core texture storage carries
no such guarantee: portable registrations of unaligned textures return
`POCKET_STATUS_UNSUPPORTED` and those textures render on the CPU.

## Buffers

- **Framebuffers belong to the program.** It places them in memory EPIC and the
  LCD controller read without cache maintenance and passes the same array to
  `pocket_sifli_epic_create` and `pocket_sifli_display_create`. The display
  takes **2 to 4 framebuffers, each 64-byte aligned and of the LCD device's
  size**, and a `wait_timeout_ms` above 0; otherwise its create call returns
  NULL. The executor takes 1 to 4 with the same alignment and returns
  `POCKET_STATUS_INVALID` otherwise. On SF32LB57 and SF32LB58 the program links
  them into PSRAM2 (`0x62000000..0x62FFFFFF`) and enables
  `POCKETJS_MPU_OVERRIDE`, which marks that window non-cacheable at startup and
  keeps PSRAM1 cached. With the override the display rejects framebuffers
  outside PSRAM2.
- **Scratch planes and CPU tiles live in on-chip SRAM** (`L1_NON_RET_BSS`), two
  of each, `POCKETJS_EPIC_MASK_TILE_KB` and `POCKETJS_EPIC_CPU_TILE_KB` each,
  **16 KB by default, 64 KB in all**. The executor's ring and the copies of
  turned and projected images are in on-chip SRAM too.
- The `pocket_host_*` hooks allocate in constant time from one heap of
  `POCKETJS_HEAP_KB` (**7 MiB by default**) in cached PSRAM; the QuickJS guest
  allocates from the same heap under its own `heap_limit`. The program calls
  `pocket_sifli_heap_init` before it creates a runtime. The call returns
  `POCKET_STATUS_FAILED` when the heap does not lie inside the PSRAM data
  partition of the board's partition table.

## Presentation

The display declares device-owned targets, device frame storage, partial
refresh and double buffering; each framebuffer reports its own buffer
identity. A frame takes the most recently presented framebuffer that the
panel neither scans nor is being switched to: **two framebuffers alternate**,
and a third covers a present that timed out.

Flush starts one `draw_rect_async` after the renderer wait, of the whole
framebuffer unless `panel_memory` is set. Display wait returns at its
`tx_complete`, which makes that framebuffer the scanned one; a wait longer than
`wait_timeout_ms` fails and keeps the framebuffer reserved until the present
lands.

**With `epic` set in the display configuration, the transfer starts behind the
frame's rendering on the EPIC thread**, which needs `POCKETJS_EPIC_QUEUE`. The
display then declares `POCKET_DISPLAY_QUEUED_FLUSH` and display wait returns
once the transfer has started; the display keeps the framebuffer out of the
rotation until `tx_complete`.

**The display and touch drivers raise the SDK's `lcd_task` and `tpread`
threads above the thread that creates the drivers.** `lcd_task` starts each
transfer and reports its end. Below the priority of the thread that runs the
runtime it waits until that thread sleeps, and a rendered frame can miss the
panel's TE signal. The runner has a thread of its own, with
`pocket_sifli_runner_config.priority`: create display and touch on a thread
whose priority is **at least the runner's**.

`panel_memory` describes a panel that shows a copy in its own memory, such as
a CO5300 on QSPI. A framebuffer is free when its transfer completes, so two
framebuffers overlap rendering with the transfer. Such a panel receives **one
span of full rows, from the first to the last row damaged in the last two
frames**, widened to the panel's draw alignment. Damage at the top and at the
bottom of the screen sends the whole framebuffer. A pixel that alternates
between two values on every frame is in the damage of neither frame: the panel
shows one of them until the alternation ends.

## Open on a board

Host regression checks for damage, fallback pixels and triangle coverage:

```sh
cargo test --locked -p pocket-raster -p pocket-render-sifli-epic -p pocketjs-core
cargo clippy --locked -p pocket-render-sifli-epic --all-targets --no-deps -- -D warnings
cargo test --locked -p pocket-render-sifli-epic --features cabi
```

The vertex fit behind `can_blit_rotate` also runs on the host, with
address/undefined-behavior sanitizers and no SDK dependency:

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
outside the clip must retain the background. It returns 0 on success. On a wrong
pixel it prints the first mismatch and returns -1; when a registration or a
command fails it returns -1 without a message. This checks EPIC output without a
panel.

Add `tests/rotation_selftest.c` and call `pocket_sifli_epic_test_rotation`
with the same arguments on 52x, using buffers of at least 128x128. It checks
32 combinations of rotation, scale, atlas cropping, global alpha and partial
off-screen placement. It compares clipped/full hardware output pixel for
pixel, checks colored landmarks, and compares every pixel at 0/90/180/270
degrees and unit scale against an independent expected image.

Both tests repaint the buffers and must run before the renderer starts. They
fill the whole target with one command, so **`width` and `height` must not
exceed `EPIC_COORD_MAX`**; on a larger target they return -1.

The renderer, the ring, the SRAM copies and EZIP images are verified on
SF32LB525 and SF32LB57 boards. **They are unverified on SF32LB56x and
SF32LB58x.** These points are unverified on hardware:

- that `tx_complete` of a RAM-less DPI panel follows the switch of the scanned
  framebuffer, which the two-framebuffer rotation depends on;
- VG Lite channel order for tints, `VG_LITE_BLEND_SRC_OVER` over straight-alpha
  sources, projective sampling phase and its alignment requirement for
  registered portable textures;
- the cost of a switch between EPIC and VG Lite;
- runner pacing on the RT-Thread tick and the guest stack limit on the runner
  thread.

Keep UART logs, maps and receipts in ignored
`.pocket-build/validation/<task>/<run>/` or an artifact store.
