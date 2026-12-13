"""Small north-up atlas for the whole circuit, generated from the same OSM data."""

from pathlib import Path

import cairo
import numpy as np
import shapely as geo

from extract import project
from route import local_shape, records

WIDTH, HEIGHT = 608, 536
ORIGIN_X, ORIGIN_Y, SCALE = 8200, -2500, 0.00697
# Label anchors avoid the route and are expressed in map pixels.
TITLES = [
    ("光明", 158, 132),
    ("宝安", 132, 249),
    ("南山", 185, 332),
    ("福田", 239, 326),
    ("罗湖", 305, 310),
    ("盐田", 382, 278),
    ("龙华", 201, 237),
    ("龙岗", 347, 201),
    ("坪山", 476, 199),
    ("大鹏", 538, 325),
]


def water_areas(coasts):
    # The extract cuts some coastlines. Close them on a rectangle outside
    # the motion envelope, seeding each bay with an offshore point.
    region = geo.box(*project(113.67, 22.89), *project(114.70, 22.38))
    faces = geo.polygonize(geo.get_parts(geo.union_all([region.boundary, *coasts])))
    ocean = set()
    for point in [(113.98, 22.494), (114.37, 22.54), (113.769, 22.594)]:
        seed = geo.Point(project(*point))
        face = next(p for p in faces.geoms if p.contains(seed))
        if not 12e6 < face.area < 2400e6:
            raise ValueError(f"Check coastline at {point}")
        ocean.add(face)
    return sorted(ocean, key=lambda p: p.area)


def collect(source):
    districts, terrain, roads, coasts = {}, [], [], []
    for kind, r in records(source):
        if kind == "border":
            districts[r[0]] = local_shape(r[1])
        elif kind == "coast":
            coasts.append(geo.LineString(r[0]))
        elif kind in ("water", "green"):
            shape = local_shape(r[1])
            if shape.area > 380000:
                terrain.append((kind, shape.simplify(80)))
        elif kind == "road" and r[2] in ("motorway", "trunk", "primary"):
            line = geo.LineString([n[1:] for n in r[-1]])
            roads.append(line.simplify(65))
    sea = geo.union_all(water_areas(coasts)).simplify(45)
    city = districts.pop("深圳市")
    return city, districts, terrain, roads, sea


def background(source, theme):
    city, districts, terrain, roads, sea = source
    # Surroundings, land, park, water, avenue, district line, boundary.
    colors = (
        [0x1B232E, 0x2F3B4A, 0x263F3D, 0x142E47, 0x455361, 0x536474, 0x5A6D7C]
        if theme
        else [0xEEF1F4, 0xDCE3EA, 0xC6DFCE, 0x9FCEEB, 0xF4F7F9, 0xB8C8D6, 0xADBECE]
    )
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, WIDTH, HEIGHT)
    ctx = cairo.Context(surface)

    def shade(i):
        c = colors[i]
        ctx.set_source_rgb((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255)

    def path(g):
        if g.is_empty:
            return
        if g.geom_type == "Polygon":
            path(g.exterior)
            for ring in g.interiors:
                path(ring)
        elif g.geom_type in ("LineString", "LinearRing"):
            for i, (x, y) in enumerate(g.coords):
                (ctx.line_to if i else ctx.move_to)(x, y)
        elif hasattr(g, "geoms"):
            for part in g.geoms:
                path(part)

    shade(0)
    ctx.paint()
    ctx.save()
    ctx.scale(SCALE, SCALE)
    ctx.translate(-ORIGIN_X, -ORIGIN_Y)
    ctx.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
    ctx.set_line_width(180)
    path(city.simplify(55))
    shade(1)
    ctx.fill_preserve()
    shade(6)
    ctx.stroke_preserve()
    ctx.clip()
    for kind, g in terrain:
        path(g)
        shade(2 if kind == "green" else 3)
        ctx.fill()
    shade(4)
    ctx.set_line_width(104)
    for road in roads:
        path(road)
    ctx.stroke()
    shade(5)
    ctx.set_dash([450, 310])
    ctx.set_line_width(134)
    for district in districts.values():
        path(district.simplify(115))
    ctx.stroke()
    ctx.restore()
    ctx.save()
    ctx.scale(SCALE, SCALE)
    ctx.translate(-ORIGIN_X, -ORIGIN_Y)
    path(sea)
    shade(3)
    ctx.fill()
    ctx.restore()
    # The coastline rectangle ends below the plotted route.
    shade(0)
    ctx.rectangle(0, 465, WIDTH, HEIGHT - 465)
    ctx.fill()
    surface.flush()
    bgra = np.frombuffer(surface.get_data(), np.uint8).reshape(HEIGHT, WIDTH, 4)
    rgb = bgra[:, :, 2::-1].astype(float)
    fade = np.interp(np.arange(HEIGHT), [0, 88, 135, 400, 465, 536], [1, 1, 0, 0, 1, 1])
    rgb = rgb * (1 - fade[:, None, None]) + rgb[0, 0] * fade[:, None, None]
    r, g, b = np.uint16(np.rint(rgb * [31 / 255, 63 / 255, 31 / 255])).transpose(2, 0, 1)
    return (r << 11) | (g << 5) | b


def write(source, out):
    data = collect(source)
    for night in [0, 1]:
        background(data, night).astype("<u2").tofile(out / f"overview-{night}.rgb565")
    names = "".join(label for label, x, y in TITLES)
    (out / "overview.txt").write_text(names)
    (out / "overview.h").write_text(
        f"#define OVERVIEW_SCALE {SCALE}f\n#define OVERVIEW_X ({ORIGIN_X})\n"
        f"#define OVERVIEW_Y ({ORIGIN_Y})\n"
        "static const struct { const char *name; int x,y; } overview_titles[]={\n"
        + "".join(f'    {{"{label}",{x},{y}}},\n' for label, x, y in TITLES)
        + "};\n"
    )


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    write(args.source, args.output)
