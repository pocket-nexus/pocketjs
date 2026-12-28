# City Cruise

City Cruise replays an offline route built from OpenStreetMap. The [PSP program](../psp-shenzhen/) hosts the English dashboard, Rust playback and a native 3D scene. The [HPM6880 program](../hpm/shenzhen/) uses the same Shenzhen data compiler and icon masks with its C, FreeRTOS and VG-Lite implementation.

| City profile | Circuit | Map labels |
| --- | --- | --- |
| [Shenzhen](cities/shenzhen.json) | 236.976 km, 22 stops | Chinese and English |
| [Kyoto](cities/kyoto.json) | 23.295 km, 8 stops | Japanese and English |

The circuit lengths describe the extracts below. Map updates can change the route. Speed, traffic, signal phases, times and battery readings are simulated. The program has no vehicle control or positioning interface.

## What a host supplies

- **[PocketJS UI](ui/main.tsx)** owns the instruments, turn and arrival cards, trip progress, mode controls and help. The current layout uses a 480 × 272 logical viewport. The [host config](ui/pocket.host.config.ts) selects PSP. The buttons and help labels reflect its pad.
- **[Rust playback](src/session.rs)** takes elapsed microseconds and commands. A session exposes the current city, an interpolated position and the next maneuver, signal and stop. A lap wraps at the time stored in the city header. The [road model](src/world.rs) derives road sections, lane bounds, vehicle poses, wheel angles and brake state in local metres and radians. The crate uses `no_std` and `alloc`.
- **[Overlay messages](src/overlay.rs)** cross the host's `pocket.overlay` connection. The guest sends a JSON string such as `"language"`. Polling yields a state message when a reading changes. The [TypeScript contract](ui/cruise.ts) names the thirteen scalar values in `t`. Street and stop names refresh when their IDs, the language or the city changes. A newly opened connection gets a full state.
- **[Vehicle assets](models/vehicles.rs)** construct Pocket3D rigid meshes with the nose along negative Z and the road at Y = 0. A build script can lower these meshes to the target GPU's vertex format. The PSP renderer draws the fastback body, lights and four wheels with separate transforms. The crossover and van use lower detail.
- **Platform rendering** supplies the projection, depth buffer, mesh materials, texture format and presentation. The [PSP example](../psp-shenzhen/src/host.rs) samples one session for the overlay and the native underlay. Another host can consume the same `Frame` and use its own GPU commands and tile cache. No PSP handle enters the playback crate.

**`Frame::section(metres)` measures distance along the route.** A cubic B-spline supplies the road centre and tangent. The local axes point right and forward relative to the heading 18 m behind the car. At a 90° turn the exit runs across the view, with lane offsets perpendicular to that exit. The car follows its current tangent. Its front wheels steer with the change in heading across 6 m and the 2.87 m wheelbase. The map and trip clock use the original route samples.

Run `cargo test --locked -p pocket-cruise` from the repository root to test the binary reader, controls, signal holds, 24-hour clock and overlay. Square circuits in both directions check vehicle heading, front-wheel steering, lane offsets and turns across the lap boundary. The tests need no regional download.

## Remix a city

Build with `CITIES="shenzhen kyoto"` to include both maps and start in Shenzhen. Use `CITIES=kyoto` for a single map, or reverse the order for a different starting city. **Left and right select a bundled city** and restart its first leg. The theme, view, playback rate and choice of local or English labels carry over.

For a new circuit, copy a profile in [cities](cities/) to a key such as `kyoto-east.json`. Use lowercase letters, digits and dashes. The [PSP build](../psp-shenzhen/#build) also accepts `PROFILES=/path/to/profiles`. Point it at a directory containing all the selected JSON files.

| Field | Meaning |
| --- | --- |
| `title`, `local`, `language` | English display name, local name and local map language (`zh` or `ja`). Keep the English title short enough for the footer. |
| `source` | Regional path under the OpenStreetMap France extracts directory, without the `-latest.osm.pbf` suffix. The build reads the last path component plus `.osm.pbf` under `DATA`. |
| `boundary`, `districts` | Exact OSM administrative names for the city and its districts. Every route sample must fall inside a district. |
| `bounds`, `origin` | Extraction bounds in west, south, east, north order. The local projection uses origin longitude, latitude, metres per degree east and metres per degree south. Place the route and its visible surroundings within a 128 × 64 grid of 1,024 m tiles. |
| `stops` | Each row gives the local name, longitude, latitude, heading clockwise from north in degrees, road name and English name. An empty road name allows the nearest eligible road in that direction. The last stop reconnects to the first. |
| `atlas`, `labels` | Top-left X and Y in local metres, then pixels per metre. Labels give the local name, English name and baseline X and Y on a 608 × 536 overview. |
| `names` | English overrides keyed by local OSM name. Stops, overview labels and overrides take priority over OSM English names. Missing names use pinyin or Japanese romanization. Review these readings when adding a city. |
| `sea_box`, `sea_seeds` | Optional coastal clipping rectangle and sea points in longitude and latitude. See Shenzhen for a coastal example. |

The [route compiler](tools/route.py) uses directed roads, access tags and via-node turn restrictions. It samples the circuit about every 6 m, computes a speed profile and inserts deterministic signal waits. The [city compiler](tools/city.py) emits an aligned little-endian SZC1 directory with samples, events, tile offsets, geometry, labels and UTF-8 strings. English names keep the same IDs in a second table. Hosts may replace the tile payload. The PSP packer uses compressed swizzled textures.

The [preparation tool](tools/prepare.py) caches each step under its city key. Changes to stops reuse the OSM extracts. Changes to English overrides reuse the route. Inspect `route.geojson`, `names.txt` and `english.txt` in `.pocket-build/cruise/<key>/` before packaging a remix. Use `make check` in the PSP directory to exercise the selected maps.

## Data and fonts

**Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)** under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Keep the attribution and license with the derived databases and route exports. The build uses Noto Sans CJK and Adwaita Sans under SIL OFL 1.1.

| Input snapshot | SHA-256 |
| --- | --- |
| [Guangdong](https://download.openstreetmap.fr/extracts/asia/china/guangdong-latest.osm.pbf), 2026-12-09 | `ddaf85ef9ffd0dc435298beee7c3158fc72c90db4ae98466755c9f3d15bdcc78` |
| [Kansai](https://download.openstreetmap.fr/extracts/asia/japan/kansai-latest.osm.pbf), 2026-12-13 | `2b79c5f7125f3df858a42e3436e7eb6ca67ac7d55d189a7ea09dbf25d8eb3948` |

The download links change with each region update. Save the input files to reproduce a build.
