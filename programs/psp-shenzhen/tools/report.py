"""Check the PSPLINK input sequence and full laps against the selected city packs."""
import argparse
from pathlib import Path
import struct

import numpy as np

GENERATED = Path(__file__).resolve().parents[1] / "target/generated"
# Row order in src/verify.rs. All values are little-endian, 32-bit integers.
FIELDS = (
    "index us vcount guest encode gpu present heap capacity vertices batches tiles labels "
    "metres leg lap rate flags speed wait triangles cars city sample road map "
    "terrain terrain_upload tile_pass path path_upload names"
).split()
DTYPE = [(key, "<u4") for key in FIELDS]


def check(condition, reason):
    if not condition:
        raise ValueError(reason)


def controls(rows, count):
    # language, camera, night, overview, second city, zoom, help, pause,
    # next and previous stop. Probe after each button's release.
    other = int(count > 1)
    for frame, rate, flags, city in [
        (60, 1, 0, 0), (100, 1, 16, 0), (126, 1, 48, 0), (148, 1, 49, 0),
        (176, 12, 81, 0), (191, 12, 80, 0), (270, 1, 2, 0),
        (310, 1, 0, other), (349, 1, 16, other), (372, 1, 18, other),
        (446, 1, 16, 0), (485, 1, 8, 0), (525, 1, 256, 0),
        (563, 1, 128, 0), (590, 1, 0, 0), (599, 12, 0, 0),
    ]:
        r = rows[frame]
        check((r["rate"], r["flags"], r["city"]) == (rate, flags, city),
              f"Unexpected controls on frame {frame}")
    check(set(rows["rate"]) == {1, 4, 12}, "Playback rate missing")
    for first, end in [(505, 535), (544, 550), (553, 570), (573, 587)]:
        check(np.ptp(rows["metres"][first:end]) == 0, f"Travelled while paused at {first}")
    check(rows["leg"][563] == 1 and rows["leg"][575] == 0, "Stop buttons")


def lap(rows, name, partial, minimum):
    archive = (GENERATED / name / "city.bin").read_bytes()
    _, _, step, duration, _, samples, _, stops, _, _, offset, lights = struct.unpack_from(
        "<4sIff8I", archive)
    red = {at for at, hold, _ in struct.iter_unpack("<IHH", archive[offset:offset+lights*8]) if hold}
    waiting = rows["wait"] > 0
    seen = set(rows["sample"][waiting] + 1)
    check(seen <= red and np.all(rows["speed"][waiting] == 0), f"{name} signal timeline")
    check(np.all(rows["rate"] == 12) and np.all(rows["flags"] == 0), "Pad interrupted the timed lap")
    check(np.all(rows["sample"] < samples), "Sample outside the route")
    check(np.all(rows["leg"] < stops), "Unknown leg")
    check(np.all(np.diff(rows["metres"][rows["lap"] == 1].astype(np.int32)) >= 0),
          "Trip ran backwards")
    complete = rows["lap"][-1] == 2
    if not partial or complete:
        check(complete and np.all(rows["lap"][:-1] == 1), f"{name} missing lap seam")
        check(set(rows["leg"]) == set(range(stops)), f"{name} missing stops")
        check(seen == red, f"{name} missed {len(red-seen)} red lights")
        check(rows["metres"].max() >= step*samples-12, f"{name} stopped before the finish")
    if len(rows) < 2:
        return
    # Subtract in u32 to retain deltas over the low clock word's wrap.
    # Include the once-per-window host0 write and any signal capture.
    dt = np.diff(rows["us"]) * 0.001
    check(np.all(dt > 0), "Empty frame interval")
    hz = 1000 / dt.mean()
    if complete:
        check(hz >= minimum, f"{name} fell below {minimum} fps")
    p50, p95, p99 = np.percentile(dt, [50, 95, 99])
    print(f"{name}  {'complete' if complete else 'in progress'}  "
          f"{rows['metres'].max()/1000:.3f}/{samples*step/1000:.3f} km  "
          f"{len(set(rows['leg']))}/{stops} legs  {len(seen)}/{len(red)} red lights")
    print(f"  {len(dt)} intervals in {dt.sum()/1000:.3f} s at 12x  "
          f"{hz:.2f} fps  p50/95/99 {p50:.2f}/{p95:.2f}/{p99:.2f} ms  "
          f"max {dt.max():.2f} ms  route {duration/3600:.3f} h")
    print("  medians in us  " + "  ".join(
        f"{key}={np.median(rows[key]):.0f}" for key in ("guest", "encode", "road", "map", "gpu", "present")))


def report(path, cities, partial, minimum):
    data = path.read_bytes()
    size = np.dtype(DTYPE).itemsize
    check(partial or len(data) % size == 0, "Truncated row")
    rows = np.frombuffer(data, dtype=DTYPE, count=len(data)//size)
    check(len(rows) >= 600, "No control sequence")
    check(np.all(rows["index"] == np.arange(len(rows))), "Dropped or repeated rows")
    check(np.all(rows["heap"] <= rows["capacity"]), "Arena exhausted")
    for key, limit in [("vertices", 24576), ("batches", 512), ("labels", 8), ("cars", 6)]:
        check(rows[key].max() <= limit, f"{key} exceeded {limit}")
    check(rows["triangles"].min() and rows["cars"].min(), "No 3D geometry")
    controls(rows[:600], len(cities))
    print(f"Controls passed. Peaks over {len(rows)} frames")
    print("  " + "  ".join(f"{k}={rows[k].max()}" for k in (
        "vertices", "triangles", "batches", "labels", "cars", "heap")))
    timed = rows[600:]
    check(np.all(timed["city"] < len(cities)), "Unexpected city")
    check(np.all(np.diff(timed["city"].astype(np.int32)) >= 0), "Unexpected city change")
    for i, name in enumerate(cities):
        city = timed[timed["city"] == i]
        if partial and not len(city):
            continue
        check(len(city) > 0, f"No measurements for {name}")
        lap(city, name, partial, minimum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--cities", nargs="+", default=["shenzhen", "kyoto"])
    parser.add_argument("--partial", action="store_true")
    parser.add_argument("--min-fps", type=float, default=0)
    args = parser.parse_args()
    report(args.log, args.cities, args.partial, args.min_fps)
