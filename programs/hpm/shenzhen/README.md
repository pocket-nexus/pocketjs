# Shenzhen Cruise for HPM6880

This native HPM SDK dashboard runs on the **HPM6800EVK with a 1024 × 600 parallel RGB panel**. The firmware starts a continuous trip at 深圳湾公园. The projected road, map, turn instructions, speed and arrival estimates share one simulated position. The demo has no vehicle control, positioning or network interface.

| Board input | Short press | Hold for 0.8 s |
| --- | --- | --- |
| KEY1 (PF06) | Cycle 1×, 4× and 12× | Switch day and night |
| KEY2 (PF07) | Jump to the next stop | Switch between navigation and the city overview |

The speed display shows simulated vehicle speed at every playback rate. Traffic, signal phases, battery level and time of day belong to the simulation. Each lap starts with the same initial charge and clock. The loop runs without button input.

## Street data and rendering

The [Shenzhen profile](../../cruise/cities/shenzhen.json), street compiler and icon masks are shared with [City Cruise on PSP](../../psp-shenzhen/). The HPM firmware uses its own C playback, dashboard and VG-Lite renderer.

**Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)**, under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The build extracts a modified database in `generated/city.bin` and a route export in `generated/route.geojson`. Retain the attribution and license with copies of the data.

- [extract.py](../../cruise/tools/extract.py) and [details.py](../../cruise/tools/details.py) read the [Guangdong extract](https://download.openstreetmap.fr/extracts/asia/china/guangdong-latest.osm.pbf). The tested 2026-12-09 snapshot has SHA-256 `ddaf85ef9ffd0dc435298beee7c3158fc72c90db4ae98466755c9f3d15bdcc78`. The download changes over time. Keep a copy of the input for repeat builds.
- [route.py](../../cruise/tools/route.py) uses directed road edges, access tags, one-way streets and via-node turn restrictions. It joins 22 stops including the final edge back to the first stop, rounds corners and samples the circuit about every 6 m. Curvature, posted or class-based speed limits, acceleration, braking and signal waits determine the playback timeline. The extract covers the nine Shenzhen districts and Dapeng New District. The detached Shenshan cooperation zone lies outside the circuit. This data is for display simulation.
- [city.py](../../cruise/tools/city.py) clips street, building, park, water and coastline geometry into 1,024 m squares. [overview.py](../../cruise/tools/overview.py) draws the city base. `tools/car.py` models and renders three vehicles with Blender. `tools/art.py` packs their views, interface symbols and a glyph atlas from Adwaita Sans and Noto Sans CJK SC (SIL OFL 1.1).
- **GC555 via VG-Lite** rasterizes vector tiles into a 20-slot cache of 528 × 528 tiled RGB565 textures. The eight-pixel gutters overlap for bilinear rotation. The GPU also draws the route, projected lanes, traffic, car, text and instruments. The vehicle views are pre-rendered textures. The CPU advances the route and generates draw commands.
- **PDMA** copies a 1,024 × 64 dock into the next target while the GPU renders the upper region. A separate PDMA transfer freezes a frame for a JTAG capture on request. **LCDC0** uses three framebuffers and shadow loads at vertical blank. Framebuffers and textures use non-cacheable DDR. No SD card is required.
- The panel uses a 49.5 MHz pixel clock, HSYNC 20/140/160 and VSYNC 3/20/12 (pulse/back/front). This gives about 58 refreshes per second. Check the panel interface and timing before adapting this build to a different EVK.

## Build from the repository root

Use GNU Make 4.3+, a host C compiler, pkg-config, Cairo development files, FFmpeg, [HPM SDK v1.13.0](https://github.com/hpmicro/hpm_sdk/tree/v1.13.0), and [xPack RISC-V GCC 14.2.0-3](https://github.com/xpack-dev-tools/riscv-none-elf-gcc-xpack/releases/tag/v14.2.0-3). The SDK and toolchain directories below are the tested locations. Adjust the exports for other installations.

```sh
APP=programs/hpm/shenzhen
OUT="$PWD/.pocket-build/hpm6880-cruise"
RUN="$PWD/.pocket-build/validation/hpm6880-cruise/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT/data" "$RUN"
export HPM_SDK_BASE="$OUT/tools/hpm_sdk-1.13.0"
export GNURISCV_TOOLCHAIN_PATH="$OUT/tools/xpack-riscv-none-elf-gcc-14.2.0-3"
export PATH="$OUT/venv/bin:$GNURISCV_TOOLCHAIN_PATH/bin:$PATH"
test -x "$OUT/venv/bin/python" || uv venv --python 3.12 "$OUT/venv"
uv pip install --python "$OUT/venv/bin/python" -r "$APP/tools/requirements.txt"
test -x "$OUT/blender/bin/python" || uv venv --python 3.11 "$OUT/blender"
uv pip install --python "$OUT/blender/bin/python" 'bpy==4.5.3' 'numpy<2'
test -s "$OUT/data/guangdong.osm.pbf" || curl --fail --location --output "$OUT/data/guangdong.osm.pbf" \
    https://download.openstreetmap.fr/extracts/asia/china/guangdong-latest.osm.pbf
make -C "$APP" check ram flash
```

The Makefile accepts `CJK=/path/to/NotoSansCJK-Medium.ttc`, `LATIN=/path/to/AdwaitaSans-Regular.ttf`, `PBF=/path/to/extract.osm.pbf` and `BLENDER_PYTHON=/path/to/python`. The Latin font must contain the optical size and weight axes. The CJK collection uses the SC face at index 2.

**The build has no USB side effects.** `ram/output/demo.bin` runs from DDR with OpenOCD's DDR initialization. `flash/output/demo.bin` contains the XPI boot configuration and SDK startup that initializes DDR on boot. The two images have different entry points.

## Preview and test

`make check` replays a lap at 60 updates per simulated second, checks each stop, signal wait, button mode and loop seam, checks the data layout and texture memory budget, and tests the NOR transaction against simulated storage. A host test feeds the route **24 hours of timestamps at each playback rate**, including 20 wraps of the microsecond timer per run. It checks the simulation against a 64-bit clock with a 0.5 s error limit. `make sweep` renders each location with AddressSanitizer and UndefinedBehaviorSanitizer enabled. The host uses Cairo as a reference for the same scene and assets.

```sh
make -C "$APP" sweep
"$OUT/preview" "$RUN/start.png" 0
"$OUT/preview" "$RUN/overview.png" 9100 1 1 30 1 1
"$OUT/preview" - 0 0 300 30 4 0 | ffmpeg -f rawvideo -pixel_format rgb565le \
    -video_size 1024x600 -framerate 30 -i - -pix_fmt yuv420p -c:v libx264 "$RUN/preview.mp4"
```

Preview arguments are the PNG path (or `-` for raw frames), starting sample, night flag, frame count, frame rate, playback multiplier and overview flag.

## Run on the board

Use an OpenOCD build with `board/hpmicro/hpm6800evk.cfg`, the FT2232H adapter and the `hpm_xpi` driver. The tested build is `v0.12.0-esp32-20260831`. Select the physical USB port from `lsusb -t`. Replace the example port below and pass `--openocd` and `--scripts` before the action if needed. Run with read/write access to the selected USB device.

```sh
board() { python3 "$APP/tools/device.py" --usb 3-6.4 "$@"; }
board backup "$RUN/stock-flash.bin"
board ram "$OUT/ram/output/demo.bin"
board status --seconds 30
board capture "$RUN/ram.png"
```

The backup reads all 16 MiB twice, compares the two reads and writes a SHA-256 sidecar. Keep the backup, checksum and installed image together. Check that the panel shows the trip, the frame and distance counters advance, and the error, missed flip and underrun counts stay at zero. A red light holds the position for up to 11 simulated seconds.

`board status` reads one frame report. With `--seconds N`, it samples once per second and reports **LCDC buffer changes divided by elapsed device time**. This also reports the GPU and pixel clocks and the peak sampled draw counts. To check a complete loop, select 12× with KEY1 and run `board status --seconds 1340`. For the tested extract, expect 22 legs, a lap increment, about 58 displayed frames per second, zero underflows and zero missed flips.

**The install command changes NOR.** The script checks the part, probes the bank and verifies the current contents against the backup before erase. It preserves the first 1,024 bytes and the tail of the last affected sector. It reads the entire device back and compares it with the expected bank before a reset and startup check. The SDK binary starts at `0x80000400`, the boot header at `0x80001000` and execution at `0x80003000`. RAM, install and restore commands check the firmware against its `.sha256` sidecar when present.

```sh
cp "$OUT/flash/output/demo.bin" "$RUN/cruise.bin"
(cd "$RUN" && sha256sum cruise.bin > cruise.bin.sha256)
board install "$RUN/cruise.bin" "$RUN/stock-flash.bin"
board status
board capture "$RUN/installed.png"
```

To return to the original firmware, use `board restore "$RUN/cruise.bin" "$RUN/stock-flash.bin"`. Restore checks that the current bank matches the installed image and backup before writing the original sectors. Keep power connected through erase, write, verification and reset.
