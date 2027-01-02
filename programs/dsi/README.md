# Nintendo DSi program (`nintendo-dsi`)

**This program composes through the QuickJS facade
(`programs/native/quickjs/pocket_qjs_program.h`) over the native program built
with `software-only,host-hooks`.** The native program keeps its own CPU raster,
which is the pixel source. `platforms/dsi/hooks.c` supplies the six
`pocket_host_*` hooks on the newlib heap. The facade's `compose` callback
registers the DSi's display outputs (256×192 primary and 256×192 auxiliary) and
the DSi input source. The guest is the generated C QuickJS guest, attached to the
JavaScript context `main.c` creates.

The ROM is DSi-only (unit code `0x03`). Its runtime and bundle need the DSi's
second load region and more memory than DS mode has, and in DS mode the boot fails.

| File | Role |
| --- | --- |
| `main.c` | The ARM9 host: the stack, the displays, input, boot, the frame loop and the top-screen copy |
| `package_source.c` | The memory package source: the bundle's bytes, bounds-checked |
| `Makefile` | The ARM9 ROM: the runtime, the facade, the host, and ndstool's DSi header |
| `pocket.host.config.ts` | The program's recipe for `tools/pocket.ts`, against `hosts/nintendo-dsi/pocket.host.json` |
| `../../platforms/dsi/` | The platform: `bundle.c` (the slot), `present.c` (the copy), `display.c`, `input.c`, `input_source.c`, `hooks.c`, `atomics.c`, `profile.c` |

## The bundle slot

The application bundle does not link into the runtime. The generic ROM has an
empty 512 KiB slot in its ARM9 image (`platforms/dsi/bundle.c`), and
`bun tools/pocket.ts pack` writes the bundle into it (`tools/repack/dsi.ts`). The
slot is 16 bytes of header (the magic `PKBUNDL1`, the capacity and the length,
little-endian u32) and then the bundle. The repack changes only those bytes, and
the ROM's other bytes stay the same. One runtime ROM therefore serves every
application without a relink.

The slot is `volatile`. A `const` slot's initializer would be folded into the
code, and the device would read a length of zero whatever the repack wrote.
`tests/dsi-minimal.test.ts` guards this: it patches a compiled `bundle.c` and
checks the bytes the code returns.

## Displays and input

The runtime's CPU output is copied to the top screen after each tick, for the
rectangle the runtime reports as changed (`pocket_qjs_program_damage_bounds`, read
after the tick and before the render). The copy is `platforms/dsi/present.c`, which
converts two pixels per word and runs from ITCM.

The bottom screen is the auxiliary display the profile declares. The app does not
draw to it yet, so it stays blank.

| DSi | Key | DSi | Key |
| --- | --- | --- | --- |
| Up / Down / Left / Right | D-pad | A (CIRCLE) | A |
| B (CROSS) | B | X (TRIANGLE) | X |
| Y (SQUARE) | Y | L / R | L / R |
| Start / Select | START / SELECT | | |

`platforms/dsi/input_source.c` holds that mapping, so the host tests check it
without libnds. The touch panel is read as one contact; the app does not use it.

## Build

The ROM is built in the devkitARM container the 3DS builds use (it carries libnds,
calico and ndstool). With Docker and the pinned Rust nightly installed:

```sh
bun tools/pocket.ts build --target dsi --generic --out .pocket-build/dsi
```

That builds the ARMv5TE runtime archive (build-std, `opt-level = 3`), QuickJS for
the ARM9 (ARM mode, `-O2`), and the ROM, then writes `.pocket-build/dsi/runtime/`:
`runtime.nds`, `runtime.json` and the host contract. `make` in this directory builds
the same ROM by hand, given the archives (see the variables at the top of the
Makefile).

The speed build is the one measured below: the host at `-O3` in ARM mode, the
runtime at `opt-level = 3`, and QuickJS at `-O2` in ARM mode. `PROFILE=1` builds
`nintendo-dsi-profile.nds`, which shows each frame's phases on the bottom screen.

An application's ROM is the generic one plus its bundle:

```sh
bun tools/pocket.ts pack --config programs/dsi/pocket.host.config.ts \
  --target nintendo-dsi --runtime .pocket-build/dsi/runtime \
  --bundle app.pkb --id <app id> --title "<title>" --author "<author>" \
  --version <version> --out app.nds
```

`--target` takes the host's id (`nintendo-dsi`), as the 3DS pack takes
`3ds-runtime`. The pack refuses a plan whose screens are not 256×192 at density 1.

## Run

Run the ROM in melonDS 1.1 in DSi mode, with the four DSi dumps configured. Under
`[DSi]` in `melonDS.toml`: `BIOS7Path`, `BIOS9Path`, `FirmwarePath` and `NANDPath`.
Under `[Emu]`: `ExternalBIOSEnable = true` and `ConsoleType = 1`.

```sh
flatpak install --user flathub net.kuribo64.melonDS
flatpak run net.kuribo64.melonDS app.nds
```

A ROM with no bundle shows a yellow top screen until START. A failed boot does the
same; `main.c` writes the reason to `stderr`, which a harness can capture.

## Tests

The host tests run on the build machine with the same sources the ARM9 build uses:

```sh
bun test tests/dsi-minimal.test.ts tests/repack-dsi.test.ts
```

- **Units** (`tests/fixtures/dsi-minimal/units.c`): `pocket_dsi_present` against a
  per-pixel reference, over random frames and rectangles, aligned and unaligned
  sources, odd widths, clamped, empty and off-frame rectangles; the key and touch
  mapping through the input source's poll; the memory source's bounds; and the
  empty slot.
- **Composition** (`tests/fixtures/dsi-minimal/runtime.c`): the real native program
  with its CPU raster, the DSi displays and input, the memory source and the
  generated guest. It boots a valid bundle and runs two frames, checks that the
  guest receives the held buttons, rejects a bundle with a different raster density
  and a truncated one before any guest code runs, tears the program down, and
  returns to zero live allocations.
- **Slot** (`tests/dsi-minimal.test.ts`): the real `bundle.c`, patched the way repack
  patches a ROM, must return the bytes that were written.
- **Repack** (`tests/repack-dsi.test.ts`): the slot writer's layout, replacement,
  capacity and refusal cases, the agreement between `bundle.h` and the TypeScript
  constants, and `repackDsi` against a runtime directory.
- **ELF** (`tools/check-dsi-symbols.ts`): the linked program defines the facade, the
  runtime entry points, the slot and the present copy.

`.github/workflows/dsi-runtime.yml` runs the host tests, builds the generic ROM in
the container and checks its ELF's symbols.

Not covered by tests: the emulator. The boot in melonDS, the screens, and the
buttons were checked by hand with melonDS's own window and synthetic keys. melonDS
has no headless screenshot, so there is no automated emulator test yet.

## Performance

`PROFILE=1` builds report the frame's phases, averaged over 30 frames, on the bottom
screen. Frames lock to vblanks, so a 67 ms frame is four vblanks (15 fps). The timer
is the ARM9 bus-clock cpu timer; melonDS emulates the cycle counts.

| Build | Frame | FPS | Tick | Render | Present |
| --- | --- | --- | --- | --- | --- |
| Start: thumb, `-Os` runtime, per-pixel present | 67.1 ms | 14.8 | 38.4 | 14.1 | 13.2 |
| Host and QuickJS in ARM mode at `-O2`; runtime in DSi region | 67.1 ms | 14.8 | 34.7 | 14.4 | 14.3 |
| Runtime at `opt-level = 3` | 66.0 ms | 15.1 | 30.1 | 11.5 | 14.3 |
| Present: ITCM, two pixels per word (current) | 50.5 ms | 19.7 | 30.0 | 11.6 | 7.7 |

- **The canvas is most of the tick.** Without it, the tick is 14 ms and the present
  0.1 ms, which gives 30 fps. A canvas whose native paint is a no-op costs the same
  30 ms tick, so the cost is the per-frame texture upload, not `paint_canvas`. Each
  upload creates a texture and frees the last one, which changes the runtime's
  resource revision. That forces a full repaint each frame (the present copies all
  49,152 pixels) and about 15 ms of tick work.
- **The framework fix is an in-place texture update.** The runtime ABI has
  `pocket_runtime_update_texture`, but it is not allowed during a guest callback, and
  the canvas paints from one.
- **Textures are power-of-two only.** The runtime's `uploadTexture` takes pow2
  sizes; a 96×40 canvas stayed solid, while 64×32 and 128×64 paint.

## Status

- The generic ROM boots in melonDS 1.1 in DSi mode with a packed application. The
  top screen shows the count, the canvas, the item list, the native lines and the
  button. Buttons work (B raises the count; Down then A adds an item).
- The generic ROM has no application natives, so the native line reads
  `native: not installed`. Natives link into an application-specific ROM, which the
  pipeline does not build yet.
- The layout fits 256×192. The item list overflows the width after about four
  items; the layout has no wrapping yet.
- Not verified: sound, real DSi hardware, the SD card path, and the wireless
  transport. The app does not use touch.

## Open questions

- The canvas texture upload, above, and whether the runtime's render (about 11 ms
  even with little damage) has a fixed per-frame cost worth removing.
- How an application's natives reach its ROM in the pack flow, parallel to the 3DS
  `build-native` recipe.
- Whether the runtime and bundle fit the DSi's 16 MB as applications grow. The
  generic ROM is about 3.8 MB; the DSi-only region holds about 2.5 MB of code.
