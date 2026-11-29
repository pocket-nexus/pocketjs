# PlayStation 3 runtime (`ps3-runtime`)

The PlayStation 3 program composes `pocket-native-program` (`software-only`, `host-hooks`) with QuickJS, `platforms/ps3/` drivers (RSX double-buffered XRGB output, DualShock 3 `ioPad`, host hooks, and TCP debug shell), and a file/memory `PackageSource`.

## Host contract and layout

- **Host contract:** `hosts/ps3-runtime/pocket.host.json` (`640x360` primary logical viewport, `60 Hz`, `input.buttons`, `input.analog.left`, `input.analog.right`, `input.cursor`, `text.glyphs.baked`, `ui.physics`).
- **Display scaling:** `platforms/ps3/display.c` reads the TV resolution via `videoGetState` / `videoGetResolution`, converts `pocket-raster` BGRA pixels with `__builtin_bswap32` (`lwbrx`), and writes integer-scaled rows (`3x` on `1920x1080`, `2x` on `1280x720`) into RSX VRAM.
- **Main thread stack:** `SYS_PROCESS_PARAM(1001, 0x100000)` reserves PS3 LV2's maximum 1 MiB main thread stack; QuickJS stack limit is set to 256 KiB.

## Building

Prerequisites: `rustup` with the pinned build-std nightly (`tools/build/toolchains/rust.ts`) and `rust-src`, plus Docker with `hldtux/ps3dev:latest` (native `linux/arm64` and `linux/amd64`).

```sh
# Build the generic PS3 runtime (EBOOT.BIN + pocketjs-ps3.pkg)
bun tools/pocket.ts build --target ps3 --out .pocket-build/ps3-runtime

# Compile a PocketJS application bundle for ps3-runtime
bun tools/pocket.ts compile --config apps/pocketui/pocket.host.config.ts \
  --target ps3-runtime --output .pocket-build/pocketui-ps3.pkb
```

## Closed-loop hot-reload debug shell

`platforms/ps3/devshell.c` listens on **TCP port 8623** with non-blocking per-frame polling (`netPoll` timeout 0). Install `pocketjs-ps3.pkg` once on the console, launch **PocketJS** from the XMB, and drive the live session from macOS/Linux via `tools/ps3-dev.ts` (direct LAN with `--direct` or over an SSH jump host with `--ssh=<host>`):

```sh
# Deploy an updated runtime EBOOT.BIN over webMAN MOD FTP and relaunch
bun tools/ps3-dev.ts deploy-eboot .pocket-build/ps3-runtime/runtime/EBOOT.BIN

# Compile and hot-reload an application in-place (< 200 ms on device, no XMB exit)
bun tools/ps3-dev.ts push apps/pocketui

# Watch source files and hot-reload on every save
bun tools/ps3-dev.ts watch apps/pocketui

# Inspect live state, inject DualShock 3 inputs, and capture a PNG screenshot
bun tools/ps3-dev.ts status
bun tools/ps3-dev.ts input down --frames=3
bun tools/ps3-dev.ts shot .pocket-build/validation/ps3/frame.png
bun tools/ps3-dev.ts log
bun tools/ps3-dev.ts exit
```
