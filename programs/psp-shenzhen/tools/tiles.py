"""Bake the two Shenzhen styles into a shared, indexed GE tile set."""

import itertools
import struct
import zlib

import cairo
import numpy as np
from layout import swizzle


SIZE = 256
PAD = 4
SCALE = (SIZE - 2 * PAD) / 1024
# 0..9 follow city.py. The last two indices are the base and arterial casing.
BASE, CASING = 10, 11
DAY = (0xCCD6E0, 0xC0E1CC, 0x95CEEF, 0xA0D6F1, 0xF7FAFF, 0xFFFFFF,
       0xFFFFFF, 0xFFFFFF, 0xFFFEF8, 0xFFF5DD, 0xDFE6ED, 0xC5CFDA)
NIGHT = (0x2A3646, 0x1E403C, 0x103352, 0x153F5C, 0x344354, 0x435365,
         0x4D5F72, 0x657383, 0x778594, 0x938879, 0x212C3B, 0x172230)
WIDTHS = (0, 0, 0, 7, 4.5, 6.8, 9.2, 12.4, 14.4, 16)


def coverage():
    # The four subpixel samples normally contain one or two materials.
    # Quantize a three-way junction to the two most represented materials.
    # 12 solid and 3*66 mixed entries fit in one GE T8 palette.
    lut = np.zeros(1 << 16, dtype=np.uint8)
    palettes = np.zeros((2, 256, 4), dtype=np.uint8)
    palettes[:, :, 3] = 255
    patterns = {}
    colors = np.array([[[c >> 16, c >> 8 & 255, c & 255] for c in row]
                       for row in [DAY, NIGHT]])
    for pixel in itertools.product(range(len(DAY)), repeat=4):
        distinct = sorted(set(pixel), key=lambda a: (-pixel.count(a), a))
        a, b = distinct[0], distinct[min(1, len(distinct) - 1)]
        weight = max(2, pixel.count(a))
        if weight == 2 and a > b:
            a, b = b, a
        key = a, b, weight
        if key not in patterns:
            n = len(patterns)
            patterns[key] = n
            palettes[:, n, :3] = (colors[:, a] * key[2] + colors[:, b] * (4 - key[2]) + 2) // 4
        lut[sum(x << (4*i) for i, x in enumerate(pixel))] = patterns[key]
    return lut, palettes


def tile(data, lut):
    side = SIZE * 2
    buf = np.full((side, side), BASE, np.uint8)
    surface = cairo.ImageSurface.create_for_data(buf, cairo.FORMAT_A8, side, side)
    c = cairo.Context(surface)
    c.set_operator(cairo.OPERATOR_SOURCE)
    c.set_antialias(cairo.ANTIALIAS_NONE)
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.set_line_join(cairo.LINE_JOIN_ROUND)
    c.translate(2 * PAD, 2 * PAD)
    c.scale(2 * SCALE, 2 * SCALE)
    shapes = []
    at = 0
    while at < len(data):
        kind, count = struct.unpack_from("<HH", data, at)
        assert kind <= 9 and count >= 2
        shapes.append((kind, list(struct.iter_unpack("<hh", data[at+4:at+4+count*4]))))
        at += 4 + 4 * count
    assert at == len(data)
    for foreground in (False, True):
        for kind, coords in shapes:
            if foreground and kind < 6:
                continue
            c.move_to(*coords[0])
            for x, y in coords[1:]:
                c.line_to(x, y)
            casing = kind >= 6 and not foreground
            c.set_source_rgba(1, 1, 1, (CASING if casing else kind) / 255)
            if kind < 3:
                c.fill()
            else:
                c.set_line_width(WIDTHS[kind] + (4 if casing else 0))
                c.stroke()
    surface.flush()
    pixels = buf.astype(np.uint16)
    keys = (pixels[::2, ::2] | (pixels[::2, 1::2] << 4)
            | (pixels[1::2, ::2] << 8) | (pixels[1::2, 1::2] << 12))
    return swizzle(lut[keys], SIZE)


def repack(source, dest):
    city = bytearray((source / "city.bin").read_bytes())
    magic, size = struct.unpack_from("<II", city)
    assert magic == 0x31435A53 and size == len(city)
    lookup, palette = coverage()
    (dest / "palettes.bin").write_bytes(palette.tobytes())
    tiles, count, shapes, length = struct.unpack_from("<IIII", city, 48)
    assert count == 8193
    compressed = bytearray()
    n, maximum = 0, 0
    for index in range(count - 1):
        start = struct.unpack_from("<I", city, tiles + 8 * index)[0]
        end = struct.unpack_from("<I", city, tiles + 8 * (index + 1))[0]
        struct.pack_into("<I", city, tiles + 8 * index, len(compressed))
        if start != end:
            bitmap = tile(memoryview(city)[shapes+start:shapes+end], lookup)
            chunk = zlib.compress(bitmap, 9)
            assert zlib.decompress(chunk) == bitmap
            maximum = max(maximum, len(chunk))
            compressed.extend(chunk)
            n += 1
    struct.pack_into("<I", city, tiles + 8 * (count-1), len(compressed))
    struct.pack_into("<I", city, 60, len(compressed))
    # Preserve all route samples, UTF-8 strings, labels and events verbatim.
    after = (shapes + length + 3) & ~3
    compressed.extend(bytes(-len(compressed) % 4))
    delta = shapes + len(compressed) - after
    for offset in (64, 72, 80):
        old = struct.unpack_from("<I", city, offset)[0]
        struct.pack_into("<I", city, offset, old + delta)
    city[shapes:after] = compressed
    struct.pack_into("<I", city, 4, len(city))
    (dest / "city.bin").write_bytes(city)
    print(f"GE T8: {n} tiles, {len(compressed):,} bytes, largest {maximum:,}, city {len(city):,}")


if __name__ == "__main__":
    import sys
    from pathlib import Path

    repack(*map(Path, sys.argv[1:]))
