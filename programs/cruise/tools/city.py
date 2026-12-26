"""Pack an OSM-based cruise, offline vector tiles, labels and maneuvers."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import struct

import numpy as np
import shapely as geo

from extract import LAT, LON, SCALE_X, SCALE_Y
from overview import water_areas
from route import Road, build_route, clean, local_shape, number, records, road_name, road_rank

TILE = 1024
COLS, ROWS = 128, 64
PAD = 16  # metres. Neighboring GPU textures overlap for rotated sampling.
GREEN, WATER, RIVER, STREET = 1, 2, 3, 4
PARK, TOWN, STATION, LAKE = 6, 7, 8, 9


def read_map(source, details):
    objects, labels, coasts = [], [], []
    for kind, r in records(source):
        if kind == "road":
            road = Road(*r)
            rank = road_rank(road)
            if road.kind.endswith("_link"):
                rank = max(0, rank - 1)
            line = geo.LineString([n[1:] for n in road.nodes])
            length = line.length
            if length < (22 if rank == 0 else 3):
                continue
            objects.append((STREET + rank, line.simplify(3)))
            name = clean(road.name)
            if (
                rank
                and 2 <= len(name) <= 9
                and not name.endswith(("桥", "隧道", "辅路"))
                and not road.kind.endswith("_link")
                and length > 60
            ):
                for d in np.linspace(0, length, 2 + int(length / 410))[1:-1]:
                    p = line.interpolate(d)
                    u = line.interpolate(max(0, d - 50))
                    v = line.interpolate(d + 50)
                    angle = round(math.degrees(math.atan2(v.y - u.y, v.x - u.x)))
                    labels.append((name, p.x, p.y, (angle + 90) % 180 - 90, rank))
        elif kind in ("green", "water"):
            shape = local_shape(r[1])
            if shape.area < 900:
                continue
            if not shape.is_valid:
                shape = shape.buffer(0)
            objects.append((GREEN if kind == "green" else WATER, shape.simplify(5)))
            name = clean(r[0])
            if 2 <= len(name) <= 9 and shape.area > 16000:
                p = shape.representative_point()
                labels.append((name, p.x, p.y, 0, PARK if kind == "green" else LAKE))
        elif kind == "coast":
            coasts.append(geo.LineString(r[0]))
        elif kind == "river":
            objects.append((RIVER, geo.LineString(r[0]).simplify(5)))
        elif kind == "label":
            name, x, y, category = r
            name = clean(name)
            if 2 <= len(name) <= 7:
                labels.append((name, x, y, 0, STATION if category == "station" else TOWN))

    for kind, r in records(details):
        if kind == "building":
            poly = geo.Polygon(r[0])
            if poly.area >= 470 and poly.is_valid:
                objects.append((0, poly.simplify(2)))
        else:
            name, x, y = r
            name = clean(name)
            if 2 <= len(name) <= 9 and any("一" <= ch <= "鿿" for ch in name):
                rank = {"park": PARK, "bay": LAKE, "poi": 10}[kind]
                labels.append((name, x, y, 0, rank))

    for shape in water_areas(coasts):
        objects.append((WATER, shape.simplify(4)))
    return objects, labels


def geometry_parts(obj, kind):
    if obj.is_empty:
        return
    if obj.geom_type == "LineString" and kind >= RIVER:
        yield obj.coords
    elif obj.geom_type == "Polygon" and obj.area >= 64:
        yield obj.exterior.coords
        for ring in obj.interiors:
            yield ring.coords
    elif hasattr(obj, "geoms"):
        for part in obj.geoms:
            yield from geometry_parts(part, kind)


def pack_tile(objects, tree, x, y):
    box = geo.box(x - PAD, y - PAD, x + TILE + PAD, y + TILE + PAD)
    result = bytearray()
    for idx in sorted(tree.query(box)):
        kind, shape = objects[idx]
        clipped = geo.intersection(shape, box)
        for coords in geometry_parts(clipped, kind):
            pts = []
            for px, py in coords:
                p = round(px - x), round(py - y)
                if not pts or p != pts[-1]:
                    pts.append(p)
            if kind < RIVER and pts and pts[0] == pts[-1]:
                pts.pop()
            if len(pts) < (3 if kind < RIVER else 2):
                continue
            if len(pts) > 1000:
                raise ValueError(f"Large shape in tile {x},{y}")
            result.extend(struct.pack("<HH", kind, len(pts)))
            result.extend(np.asarray(pts, dtype="<i2").tobytes())
    return result


class Archive:
    def __init__(self):
        self.names = {}
        self.sections = []

    def index(self, name):
        return self.names.setdefault(name, len(self.names))

    def add(self, fmt, items):
        items = list(items)
        self.sections.append(
            (b"".join(struct.pack("<" + fmt, *item) for item in items), len(items))
        )

    def raw(self, data):
        self.sections.append((bytes(data), len(data)))

    def write(self, output, step, duration):
        strings = bytearray()
        indices = []
        for text in self.names:
            indices.append((len(strings),))
            strings.extend(text.encode("utf8") + b"\0")
        assert len(indices) < 65535 and len(self.sections) == 7
        self.add("I", indices)
        self.raw(strings)
        offset = 16 + len(self.sections) * 8
        directory, payload = bytearray(), bytearray()
        for data, n in self.sections:
            directory.extend(struct.pack("<II", offset, n))
            payload.extend(data + b"\0" * (-len(data) % 4))
            offset = len(payload) + 16 + len(self.sections) * 8
        content = struct.pack("<4sIff", b"SZC1", offset, step, duration) + directory + payload
        (output / "city.bin").write_bytes(content)
        (output / "names.txt").write_text("\n".join(self.names), encoding="utf8")
        print(f"city.bin {len(content):,} bytes  {hashlib.sha256(content).hexdigest()}")


def make_city(source, details, output):
    output.mkdir(parents=True, exist_ok=True)
    xy, step, roads, districts, legs, lights, turns, limits, speed, times = build_route(source)
    pack = Archive()
    index = pack.index
    for name in sorted(set(districts)):
        index(name)

    def samples():
        for i, ((x, y), road) in enumerate(zip(xy, roads)):
            ramp = road.kind.endswith("_link")
            lanes = number(road.lanes, 0)
            if lanes and not road.oneway:
                lanes = (lanes + 1) // 2
            if not lanes:
                lanes = 1 if ramp else (1, 1, 2, 3, 4, 4)[road_rank(road)]
            flags = min(lanes, 5) | road.bridge << 3 | road.tunnel << 4 | ramp << 5
            yield (
                x,
                y,
                index(road_name(road)),
                limits[i],
                flags,
                index(districts[i]),
                0,
                round(speed[i] * 100),
                times[i],
            )

    pack.add("ffHBBBBHf", samples())
    pack.add("IHH", [(i, index(name), 0) for i, name in legs])
    pack.add("IHh", [(i, index(name), angle) for i, name, angle in turns])
    pack.add("IHH", [(i, wait, 0) for i, wait in lights])

    # A constant-time spatial index covers every viewport, including the
    # rotation radius. No network or external filesystem is needed at runtime.
    mask = geo.LineString(xy[::8]).simplify(12).buffer(1450)
    geo.prepare(mask)
    objects, labels = read_map(source, details)
    objects.sort(key=lambda item: item[0])
    tree = geo.STRtree([shape for kind, shape in objects])
    places = [[] for _ in range(COLS * ROWS)]
    for name, x, y, angle, kind in labels:
        if 0 <= x < TILE * COLS and 0 <= y < TILE * ROWS:
            places[int(y // TILE) * COLS + int(x // TILE)].append((name, x, y, angle, kind))
    directory, features, points = [], bytearray(), []
    sizes = []
    for tile in range(COLS * ROWS):
        x, y = tile % COLS * TILE, tile // COLS * TILE
        directory.append((len(features), len(points)))
        if not mask.intersects(geo.box(x, y, x + TILE, y + TILE)):
            continue
        data = pack_tile(objects, tree, x, y)
        sizes.append(len(data))
        features.extend(data)
        for name, px, py, angle, kind in places[tile]:
            points.append((round(px / 2), round(py / 2), index(name), angle, kind))
    directory.append((len(features), len(points)))
    print(
        f"{len(sizes)} tiles, max {max(sizes):,} bytes, {len(features):,} bytes, "
        f"{len(points)} labels, {len(pack.names)} unique strings"
    )
    pack.add("II", directory)
    pack.raw(features)
    pack.add("HHHbB", points)
    pack.write(output, step, times[-1])
    # An inspection export is kept out of the firmware.
    lonlat = xy / np.array([SCALE_X, -SCALE_Y]) + [LON, LAT]
    points = np.round(lonlat[::5], 6).tolist()
    (output / "route.geojson").write_text(
        json.dumps(
            {
                "type": "Feature",
                "properties": {"source": "© OpenStreetMap contributors, ODbL"},
                "geometry": {"type": "LineString", "coordinates": points + [points[0]]},
            }
        )
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("details", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    make_city(args.source, args.details, args.output)
