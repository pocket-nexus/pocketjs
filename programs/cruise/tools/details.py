"""Extract building footprints and named landmarks for the street view."""

import argparse
from collections import Counter
import gzip
import json
import os
from pathlib import Path

import osmium as osm
from extract import in_region, project, Names


def details(pbf, output):
    name = Names()
    stats = Counter()
    keys = (
        "building",
        "amenity",
        "tourism",
        "leisure",
        "shop",
        "historic",
        "railway",
        "natural",
        "place",
    )
    source = osm.FileProcessor(str(pbf)).with_locations().with_filter(osm.filter.KeyFilter(*keys))
    tmp = output.with_suffix(".part")
    with gzip.open(tmp, "wt", encoding="utf8", compresslevel=2) as f:

        def add(kind, *rec):
            f.write(json.dumps([kind, *rec], ensure_ascii=False, separators=(",", ":")) + "\n")
            stats[kind] += 1

        for obj in source:
            if obj.is_node():
                if not in_region(obj.location):
                    continue
                x, y = project(obj.location.lon, obj.location.lat)
            elif obj.is_way():
                if (
                    len(obj.nodes) < 4
                    or not in_region(obj.nodes[0].location)
                    or not obj.is_closed()
                ):
                    continue
                if any(not n.location.valid() for n in obj.nodes):
                    continue
                coords = [project(n.lon, n.lat) for n in obj.nodes]
                xs, ys = zip(*coords)
                x, y = (max(xs) + min(xs)) // 2, (max(ys) + min(ys)) // 2
                if obj.tags.get("building") and (max(xs) - min(xs)) * (max(ys) - min(ys)) >= 400:
                    add("building", coords)
            else:
                continue
            tags = obj.tags
            label = name(tags)
            if not 2 <= len(label) <= 14:
                continue
            if (
                tags.get("tourism") in ("museum", "attraction", "aquarium", "theme_park")
                or tags.get("place") in ("bay", "island", "islet")
                or tags.get("natural") in ("bay", "beach", "peak")
                or tags.get("amenity")
                in (
                    "arts_centre",
                    "university",
                    "college",
                    "theatre",
                    "library",
                    "hospital",
                    "townhall",
                    "school",
                    "bus_station",
                )
                or tags.get("shop") == "mall"
                or tags.get("leisure") in ("park", "stadium")
                or tags.get("railway") == "station"
                or tags.get("historic")
            ):
                kind = (
                    "bay"
                    if tags.get("natural") == "bay"
                    else "park"
                    if tags.get("leisure") == "park"
                    else "poi"
                )
                add(kind, label, x, y)
    name.write(output)
    os.replace(tmp, output)
    print(dict(stats))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    details(args.pbf, args.output)
