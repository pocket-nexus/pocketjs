"""Make a local, reproducible subset of a city OSM PBF for the demo."""

import argparse
import gzip
import json
import os
from collections import Counter
from pathlib import Path

import osmium as osm

from profile_city import CITY, DISTRICTS, EAST, LAT, LON, NORTH, SCALE_X, SCALE_Y, SOUTH, WEST

# Local metric grid, north at the top. A 2 m grid fits in unsigned 16 bits.
STREETS = {
    "motorway": 5,
    "trunk": 4,
    "primary": 3,
    "secondary": 2,
    "tertiary": 1,
    "residential": 0,
    "living_street": 0,
    "unclassified": 0,
    "service": 0,
}


def project(lon, lat):
    return round((lon - LON) * SCALE_X), round((LAT - lat) * SCALE_Y)


def in_region(location):
    return location.valid() and WEST < location.lon < EAST and SOUTH < location.lat < NORTH


class Names:
    def __init__(self):
        self.translations = {}

    def __call__(self, tags):
        local = ((tags.get("name:zh-Hans") if CITY["language"] == "zh" else None)
                 or tags.get("name:" + CITY["language"]) or tags.get("name", ""))
        if local and (tags.get("name:en") or tags.get("name:ja_rm") or tags.get("name:ja-Hira")):
            self.translations.setdefault(local, [tags.get("name:en") or tags.get("name:ja_rm"),
                                                  tags.get("name:ja-Hira")])
        return local

    def write(self, output):
        output.with_suffix(".names.json").write_text(
            json.dumps(self.translations, ensure_ascii=False), "utf-8")


def extract(pbf, output):
    name = Names()
    stats = Counter()
    fields = {
        "natural": ["wood", "water", "coastline", "grassland", "scrub"],
        "landuse": ["forest", "grass", "reservoir", "recreation_ground", "meadow"],
        "leisure": ["park", "nature_reserve", "golf_course", "garden", "pitch"],
        "waterway": ["riverbank", "river", "canal"],
        "boundary": ["administrative"],
    }
    areas = osm.filter.TagFilter(*[(k, v) for k, values in fields.items() for v in values])
    factory = osm.geom.WKBFactory()
    source = (
        osm.FileProcessor(str(pbf))
        .with_areas(areas)
        .with_filter(osm.filter.KeyFilter("highway", "restriction", "place", "railway", *fields))
    )
    tmp = output.with_suffix(".part")
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=2) as f:

        def add(kind, *record):
            stats[kind] += 1
            f.write(json.dumps((kind, *record), ensure_ascii=False, separators=(",", ":")) + "\n")

        for obj in source:
            tags = obj.tags
            if obj.is_node():
                if not in_region(obj.location):
                    continue
                if tags.get("highway") == "traffic_signals":
                    add("light", obj.id)
                if name(tags) and (
                    tags.get("place") in ("town", "suburb", "quarter", "neighbourhood", "village")
                    or tags.get("railway") == "station"
                ):
                    add(
                        "label",
                        name(tags),
                        *project(obj.location.lon, obj.location.lat),
                        tags.get("place", "station"),
                    )
            elif obj.is_relation():
                restriction = tags.get("restriction", "")
                if not restriction.startswith(("no_", "only_")):
                    continue
                members = {
                    m.role: m.ref
                    for m in obj.members
                    if (m.role == "via" and m.type == "n") or m.role in ("from", "to")
                }
                if members.keys() >= {"via", "from", "to"}:
                    add(
                        "turn",
                        members["via"],
                        members["from"],
                        members["to"],
                        restriction.startswith("only_"),
                    )
            elif obj.is_way():
                if len(obj.nodes) < 2 or not in_region(obj.nodes[0].location):
                    continue
                if tags.get("natural") == "coastline" or tags.get("waterway") in ("river", "canal"):
                    if all(n.location.valid() for n in obj.nodes):
                        add(
                            "coast" if tags.get("natural") == "coastline" else "river",
                            [project(n.lon, n.lat) for n in obj.nodes],
                        )
                h = tags.get("highway", "")
                road = h.removesuffix("_link")
                if road not in STREETS or tags.get("area") == "yes":
                    continue
                if tags.get("service") in ("parking_aisle", "driveway", "drive-through"):
                    continue
                if any(not n.location.valid() for n in obj.nodes):
                    continue
                nodes = [[n.ref, *project(n.lon, n.lat)] for n in obj.nodes]
                default = (
                    "yes" if road == "motorway" or tags.get("junction") == "roundabout" else "no"
                )
                oneway = tags.get("oneway", default)
                if oneway == "-1":
                    nodes.reverse()
                allowed = tags.get(
                    "motorcar", tags.get("motor_vehicle", tags.get("vehicle", tags.get("access")))
                )
                add(
                    "road",
                    obj.id,
                    name(tags),
                    h,
                    oneway in ("yes", "true", "1", "-1"),
                    tags.get("maxspeed"),
                    tags.get("lanes"),
                    allowed not in ("private", "no", "customers", "destination")
                    and not tags.get("construction")
                    and h != "service",
                    tags.get("bridge") == "yes",
                    tags.get("tunnel") == "yes",
                    nodes,
                )
            elif obj.is_area():
                label = name(tags)
                if tags.get("boundary") == "administrative" and label in DISTRICTS and any(
                    label == CITY["boundary"] or any(in_region(n.location) for n in ring)
                    for ring in obj.outer_rings()
                ):
                    add("border", label, factory.create_multipolygon(obj))
                    continue
                if (
                    tags.get("natural") == "water"
                    or tags.get("landuse") == "reservoir"
                    or tags.get("waterway") == "riverbank"
                ):
                    kind = "water"
                elif (
                    tags.get("landuse") in fields["landuse"]
                    or tags.get("leisure") in fields["leisure"]
                    or tags.get("natural") in ("wood", "grassland", "scrub")
                ):
                    kind = "green"
                else:
                    continue
                if any(in_region(ring[0].location) for ring in obj.outer_rings()):
                    add(kind, label, factory.create_multipolygon(obj))
    if stats["road"] < 1000 or not stats["border"]:
        raise ValueError(f"Incomplete city extract {stats}")
    name.write(output)
    os.replace(tmp, output)
    print(dict(stats))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    extract(args.pbf, args.output)
