# City Cruise for PSP

The PSP starts an offline drive in **Shenzhen** and repeats the route on each lap. Press **→** to switch to **Kyoto**. Press **↑** to switch map names between the local language and English. The instruments and controls stay in English. This is a display simulation.

| Button | Action |
| --- | --- |
| ← / → | Previous or next bundled city |
| ↑ | Chinese / English in Shenzhen, Japanese / English in Kyoto |
| ↓ | Chase, rear quarter, orbit |
| × | Playback at 1×, 4× or 12× |
| □ | Street map or route overview |
| ○ | Cycle three zoom levels or return from the overview |
| △ | Day or night |
| L / R | Previous or next stop |
| START | Pause or resume |
| SELECT | Open or close help. The trip stops while help is open. |

## Build

Use Bun, Rust, GNU Make, uv, Cairo development headers, pkg-config, Noto Sans CJK Medium and Adwaita Sans. The [PocketJS PSP toolchain](../psp/) uses LLVM with the MIPS backend. Set `POCKETJS_LLVM_BIN` to the directory containing `clang` and `llvm-ar`. Run the following from the repository root.

```sh
bun install --frozen-lockfile
bun tools/pocket.ts target add psp
export POCKETJS_LLVM_BIN=/usr/bin
OUT="$PWD/.pocket-build/cruise"
mkdir -p "$OUT/data"
uv venv --python 3.12 "$OUT/venv"
export PYTHON="$OUT/venv/bin/python"
uv pip install --python "$PYTHON" -r programs/cruise/tools/requirements.txt
BASE=https://download.openstreetmap.fr/extracts/asia
curl -fL --retry 3 "$BASE/china/guangdong-latest.osm.pbf" -o "$OUT/data/guangdong.osm.pbf"
curl -fL --retry 3 "$BASE/japan/kansai-latest.osm.pbf" -o "$OUT/data/kansai.osm.pbf"
make -C programs/psp-shenzhen all
```

Override `CJK` and `LATIN` for other font paths. The CJK collection uses faces 0 (JP) and 2 (SC). The Latin font has optical size and weight axes. Set `DATA` to reuse a directory of extracts, including an existing `.pocket-build/hpm6880-cruise/data`. The PSP build needs neither the HPM SDK nor Blender.

The default build includes both maps. Download one extract and run `make -C programs/psp-shenzhen all CITIES=shenzhen` or `CITIES=kyoto` for a smaller package. See [Remix a city](../cruise/#remix-a-city) to add a route or change the startup order.

Back up any existing application in `ms0:/PSP/GAME/SZCRUISE/`. Copy **`programs/psp-shenzhen/target/mipsel-sony-psp/release/EBOOT.PBP`** there and launch **City Cruise** from **Game → Memory Stick** on a homebrew-capable PSP. The standalone build contains its maps, fonts, UI and models.

## Frame rendering

The [PocketJS guest](../cruise/ui/main.tsx) reads the [Rust session](../cruise/src/session.rs) through `pocket.overlay`. The [PSP host](src/host.rs) plays the Pocket3D title and requests a depth buffer before GU initialization. Its native underlay runs after the clear and before the PocketJS draw in **one GU list**.

The [build script](build.rs) converts [Pocket3D meshes](../cruise/models/vehicles.rs) to aligned indexed streams. The [GE renderer](src/ge.rs) sends projection, view and model matrices to the PSP. The [scene](src/road.rs) rotates the wheels, steers the front axle, applies body pitch and roll, and selects the brake lights. The [map](src/map.rs) has a 20-slot T8 tile cache keyed by city and tile. A palette change switches the map theme. The active language selects glyph runs and the matching overview. Wide 1:1 PocketJS textures draw in 32-pixel strips.

## Validation

Run `make -C programs/psp-shenzhen check` with the same environment and `CITIES` as the build. The tests cover the UI formatters and the Rust playback. The host feeds the PSP geometry producer every route sample at three zooms and the overview in both languages. It checks texture bounds, finite geometry, depth state, mesh indices and the limits of **24,576 vertices and 512 native batches** per frame.

For a PSPLINK run, map a new directory under `.pocket-build/validation/shenzhen-psp/` as `host0:`. With the shell connected, run the commands below. Set `RUN` to that directory. The example uses the default PSPLINK port.

```sh
make -C programs/psp-shenzhen verify
cp programs/psp-shenzhen/target/mipsel-sony-psp/release/pocketjs-shenzhen.prx "$RUN/cruise.prx"
pspsh -e 'ldstart host0:/cruise.prx'
"$PYTHON" programs/psp-shenzhen/tools/report.py "$RUN/cruise.bin" --partial
```

The verification build exercises the buttons for 600 frames and writes 512-stride RGBA captures. In each of the first two cities it seeks to the first left and right maneuvers with a signed angle of 78° to 100° in magnitude, if present. Files named `turn-<city>-<left|right>-<step>.raw` use zero-based indices. Steps 0 through 4 show route samples −3, −1, 0, +1 and +5 relative to the maneuver. Compare the lane edges, vehicle heading and camera recovery at the same locations across builds.

The timed run starts after the control sequence and drives one lap of each selected city at 12×. Leave the controller untouched during the timed laps. The report includes frame intervals across the periodic USB writes and the first red-light capture. Pass `--cities` in build order for a custom set.

```sh
"$PYTHON" programs/psp-shenzhen/tools/report.py "$RUN/cruise.bin" --min-fps 50
ffmpeg -f rawvideo -pixel_format rgba -video_size 512x272 -i "$RUN/day.raw" \
  -vf 'crop=480:272:0:0,format=rgb24' -frames:v 1 "$RUN/day.png"
make -C programs/psp-shenzhen all
```

**Build `all` after `verify` before copying the EBOOT.** Both targets write into the same release directory. The verification program needs PSPLINK for its controls, captures and measurements. The production program uses the physical controller, disables the DevTools mailbox and loads the dashboard from its embedded bundle.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See [source snapshots and font credits](../cruise/#data-and-fonts).
