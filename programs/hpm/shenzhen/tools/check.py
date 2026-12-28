"""Check the packed city and graphics before building an EVK image."""

import argparse
from pathlib import Path
import struct

import numpy as np


def check_city(path):
    data = path.read_bytes()
    magic, size, step, duration = struct.unpack_from("<4sIff", data)
    assert magic == b"SZC1" and size == len(data) <= 5 << 20
    assert 5 <= step <= 7 and 0 < duration < 86400
    stride = [20, 8, 8, 8, 8, 1, 8, 4, 1]
    sections = []
    end = 88
    for k, s in enumerate(stride):
        start, count = struct.unpack_from("<II", data, 16 + 8 * k)
        assert start % 4 == 0 and start >= end and count
        end = start + s * count
        assert end <= size
        sections.append(memoryview(data)[start:end])
    route, legs, turns, signals, tiles, shapes, labels, offsets, strings = sections
    names = []
    raw = bytes(strings)
    for (offset,) in struct.iter_unpack("<I", offsets):
        names.append(raw[offset : raw.index(b"\0", offset)].decode())
    assert all(names)
    road = np.frombuffer(route, dtype="<f4,<f4,<u2,u1,u1,u1,u1,<u2,<f4")
    assert np.all(np.isfinite(road["f8"])) and np.all(np.diff(road["f8"]) > 0)
    assert road["f8"][0] == 0 and road["f8"][-1] < duration
    assert max(road["f2"]) < len(names)
    assert set(road["f5"]) == set(range(10))
    for events in (legs, turns, signals):
        prev = -1
        for i, value, angle in struct.iter_unpack("<IHh", events):
            assert prev < i < len(road)
            assert -180 <= angle <= 180
            if events is not signals:
                assert value < len(names)
            elif value:
                assert road["f7"][i - 1] == 0
            prev = i
    directory = np.frombuffer(tiles, "<u4").reshape(-1, 2).astype(int)
    assert len(directory) == 128 * 64 + 1 and np.all(np.diff(directory, axis=0) >= 0)
    assert tuple(directory[-1]) == (len(shapes), len(labels) // 8)
    assert all(n < len(names) for x, y, n, a, k in struct.iter_unpack("<HHHbB", labels))
    # Every path fits one tile reader, including the texture gutters.
    for begin, end in zip(directory[:-1, 0], directory[1:, 0]):
        ptr = begin
        while ptr < end:
            kind, count = struct.unpack_from("<HH", shapes, ptr)
            assert kind < 10 and 2 <= count <= 1000
            ptr += 4 * (count + 1)
        assert ptr == end
    cells = (road["f1"] // 1024).astype(int) * 128 + (road["f0"] // 1024).astype(int)
    assert np.all(directory[cells + 1, 0] > directory[cells, 0])
    assert len(road) // 73 + 2 <= 1024
    print(f"{len(road)} samples, {len(turns) // 8} signs, {len(labels) // 8} labels")
    return set("".join(names))


def check_art(path, chars):
    data = path.read_bytes()
    magic, size, count, glyph_count = struct.unpack_from("<4sIII", data)
    assert magic == b"ART1" and size == len(data) and glyph_count <= 8192
    glyph_start = 16 + 16 * count
    ptr = glyph_start + 20 * glyph_count
    # Triple buffers, one stable capture and the bounded GPU tile cache.
    used = 4 * 1024 * 600 * 2 + 20 * 528 * 528 * 2
    for i in range(count):
        width, height, fmt, offset = struct.unpack_from("<IIII", data, 16 + 16 * i)
        assert width % 16 == 0 and height % 4 == 0 and fmt < 3 and offset == ptr
        if i == 0:
            w, h = width, height
            assert fmt == 2
        pixels = width * height * [2, 4, 1][fmt]
        ptr += pixels
        used += (pixels + 63) & ~63
    assert ptr == size and used <= 31 << 20
    glyphs = set()
    last = -1
    for i in range(glyph_count):
        key, x, y, width, height = struct.unpack_from("<IHHHH", data, glyph_start + 20 * i)
        assert key > last and x + width <= w and y + height <= h
        glyphs.add(key)
        last = key
    for c in chars:
        for font in (1, 2, 3):
            assert (font << 21 | ord(c)) in glyphs, (c, font)
    print(f"{count} textures, {len(glyphs)} glyphs, at most {used:,} bytes of shared surfaces")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    names = check_city(args.directory / "city.bin")
    check_art(args.directory / "art.bin", names)
