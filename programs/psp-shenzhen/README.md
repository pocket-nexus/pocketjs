# Shenzhen Cruise for PSP

The PSP dashboard simulates a **237 km loop with 22 stops** at 480 × 272.
It starts at 深圳湾公园 and continues through each new lap without input.
The route, traffic and signal timing are simulated. No GPS or network is required.

| Button | Action |
| --- | --- |
| × | Cycle through 1×, 4× and 12× playback |
| □ | Switch between navigation and the city overview |
| △ | Switch between day and night |
| ○ | Leave the overview or cycle through three navigation zoom levels |
| L / R | Jump to the previous or next stop |
| START | Pause or resume |
| SELECT | Open or close help |

## Build and install

Use the [PSP toolchain](../psp/README.md), GNU Make 4.3+, Bun and LLVM
with a MIPS backend. Follow the [shared asset setup](../hpm/shenzhen/README.md#build-from-the-repository-root)
through the Guangdong PBF download. The PSP build needs the Python and Blender
environments, fonts and map extract. You can skip the HPM SDK, RISC-V compiler
and board build. From the repository root run

```sh
bun install --frozen-lockfile
bun tools/pocket.ts target add psp
OUT="$PWD/.pocket-build/hpm6880-cruise"
uv pip install --python "$OUT/venv/bin/python" fonttools==4.69.1
make -C programs/psp-shenzhen all PYTHON="$OUT/venv/bin/python"
```

Copy `programs/psp-shenzhen/target/mipsel-sony-psp/release/EBOOT.PBP` to
`ms0:/PSP/GAME/SZCRUISE/EBOOT.PBP` on a homebrew-capable PSP. Eject the
Memory Stick and launch Shenzhen Cruise from **Game → Memory Stick**.

The `check` target uses a host C compiler and zlib headers to check the
geometry at each route sample. The `verify` target builds a PSPLINK program
that drives the controls and writes frame data and captures to `host0:`.
Both builds use the same output directory. Run `all` again after `verify`
to produce the standalone game.

## Rendering

[The PocketJS guest](app/main.tsx) handles input, the instruments and help.
Each frame it passes a command word to the simulator and reads 16 values
from a **64-byte buffer**. Street names cross the bridge when their IDs change.
The [PSP host](src/main.rs) draws the map, road and traffic in the same GU
list as the guest, after the clear and before the first UI draw. The PSP
shares the route simulation, road projection and vehicle artwork with the
[native HPM dashboard](../hpm/shenzhen/).

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
See the [shared data notes](../hpm/shenzhen/README.md#street-data-and-rendering)
for the extract, derived data and attribution requirements.
