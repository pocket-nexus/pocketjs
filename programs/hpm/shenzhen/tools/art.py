"""Build texture and glyph atlases for the dashboard and navigation UI."""

import argparse
from pathlib import Path
import struct

import cairo
import numpy as np
from PIL import ImageFont

RGB565, ARGB32, ALPHA8 = 0, 1, 2
TEXT = (
    " 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    "℃°%:./-×·∞© 约米公里分钟小时后到达自动驾驶巡航全城深圳模拟"
    "正在驶入前往沿行驶路口向左右转匝道掉头出口信号灯等待通行"
    "立交桥隧道沿海车道导航目的地第圈白天夜间次日"
)
NUMERIC = " 0123456789%×.:/°- kmh"
FULL = "0123456789"


def context(w, h, alpha=True):
    s = cairo.ImageSurface(cairo.FORMAT_A8 if alpha else cairo.FORMAT_ARGB32, w, h)
    c = cairo.Context(s)
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.set_line_join(cairo.LINE_JOIN_ROUND)
    c.set_source_rgba(1, 1, 1, 1)
    return c


def pixels(c):
    s = c.get_target()
    s.flush()
    return np.frombuffer(s.get_data(), np.uint8).reshape(s.get_height(), s.get_stride()).copy()


def grid(w, h):
    return np.meshgrid(np.arange(w) - w * 0.5 + 0.5, np.arange(h) - h * 0.5 + 0.5)


def mask(a):
    return np.uint8(np.clip(255 * a + 0.5, 0, 255))


def card(w, h, r, shade=False):
    x, y = grid(w, h)
    a = np.abs(x) - w / 2 + 14 + r
    b = np.abs(y - (2 if shade else 0)) - h / 2 + 14 + r
    dist = np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - r
    if shade:
        return mask(
            0.21 * np.exp(-0.155 * np.maximum(0, dist)) + 0.07 * np.exp(-0.5 * np.maximum(0, dist))
        )
    return mask(0.5 - dist)


def gradient(w, stops):
    y = np.arange(stops[-1][0])
    colors = np.array([(c >> 16, (c >> 8) & 255, c & 255) for _, c in stops])
    knots = [py for py, _ in stops]
    rgb = np.stack([np.interp(y, knots, c) for c in colors.T], axis=1)
    # Dither smooth gradients before RGB565 quantization.
    d = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]])
    d = (np.tile(d, (len(y) // 4, w // 4)) + 0.5) / 16
    r, g, b = [
        np.floor(channel[:, None] * maximum / 255 + d).astype("<u2")
        for channel, maximum in zip(rgb.T, (31, 63, 31))
    ]
    return (r << 11) | (g << 5) | b


class Assets:
    def __init__(self, output, cjk, latin):
        self.out = output
        self.cjk = cjk
        self.latin = latin
        self.sprites = {}
        self.glyphs = []
        self.fonts = []

    def image(self, name, data, fmt=ALPHA8):
        width = data.shape[1] // (4 if fmt == ARGB32 else 1)
        height = data.shape[0]
        assert width % 16 == 0 and height % 4 == 0 and name not in self.sprites
        self.sprites[name] = (width, height, fmt, data.tobytes())

    def typefaces(self):
        chars = set((self.out / "names.txt").read_text(encoding="utf8") + TEXT)
        chars.update((self.out / "overview.txt").read_text() + "站行程总览已用时分剩余")
        chars.discard("\n")
        atlas = np.zeros((4096, 1024), np.uint8)
        x = y = 2
        row = 0
        specs = [
            ("CREDIT", 12, 500, set("© OpenStreetMap contributors100 25m")),
            ("MAP", 14, 560, chars),
            ("UI", 17, 530, chars),
            ("ROAD", 21, 605, chars),
            ("LIMIT", 22, 590, set(NUMERIC)),
            ("DISTANCE", 34, 570, set(NUMERIC)),
            ("SPEED", 94, 480, set(FULL)),
        ]
        for idx, (style, px, weight, values) in enumerate(specs):
            self.fonts.append(style)
            cjk = ImageFont.truetype(str(self.cjk), px, index=2)
            latin = ImageFont.truetype(str(self.latin), px)
            latin.set_variation_by_axes([min(32, max(14, px)), weight])
            for char in sorted(values):
                font = cjk if ord(char) > 0x3000 else latin
                bitmap, (dx, dy) = font.getmask2(char, "L", anchor="ls")
                w, h = bitmap.size
                w, h = max(w, 1), max(h, 1)
                if x + w + 3 > 1024:
                    x, y, row = 2, y + row + 4, 0
                if len(bitmap):
                    atlas[y : y + h, x : x + w] = np.array(bitmap).reshape(h, w)
                code = (idx << 21) | ord(char)
                self.glyphs.append((code, x, y, w, h, dx, dy, round(font.getlength(char) * 16)))
                row = max(row, h)
                x += w + 4
        self.image("TEXT", atlas[: (y + row + 5) // 4 * 4])

    def cars(self):
        poses = [(f"CAR_{i}", f"car-{i * 2}", 224) for i in range(8)]
        for model in ("crossover", "van"):
            poses.extend((f"{model.upper()}_{i}", f"{model}-{i * 7}", 144) for i in range(3))
        for name, filename, side in poses:
            # Resample Blender's supersampled source directly into native
            # premultiplied BGRA textures.
            source = cairo.ImageSurface.create_from_png(str(self.out / f"{filename}.png"))
            c = context(side, side, False)
            c.scale(side / 384, side / 384)
            c.set_source_surface(source)
            c.get_source().set_filter(cairo.FILTER_BEST)
            c.paint()
            self.image(name, pixels(c), ARGB32)
        x, y = grid(192, 112)
        self.image(
            "CONTACT",
            mask(
                0.55 * np.exp(-((x / 66) ** 4 + (y / 28) ** 4))
                + 0.34 * np.exp(-((x / 78) ** 6 + (y / 39) ** 4))
            ),
        )
        x, y = grid(48, 32)
        self.image("GLOW", mask(np.exp(-0.5 * ((x / 9) ** 2 + (y / 5) ** 2))))

    def controls(self):
        for name, w, h, r in [
            ("GUIDE", 304, 124, 16),
            ("ARRIVAL", 272, 112, 16),
            ("COMPASS", 96, 96, 34),
            ("SIGNAL", 144, 64, 18),
            ("PLATE", 192, 52, 10),
        ]:
            self.image(name, card(w, h, r))
            self.image(name + "_SHADOW", card(w, h, r, True))
        self.image("FOG", mask(np.tile(0.84 * np.exp(-np.arange(60)[:, None] / 15), (1, 416))))
        self.image(
            "DAY",
            gradient(
                416,
                [(0, 0xFAFBFC), (140, 0xFFFFFF), (225, 0xF8FAFC), (340, 0xE3E8ED), (536, 0xCED5DD)],
            ),
            RGB565,
        )
        self.image(
            "NIGHT",
            gradient(
                416,
                [(0, 0x171B22), (145, 0x171C25), (225, 0x202937), (360, 0x303A48), (536, 0x3B4450)],
            ),
            RGB565,
        )
        self.image("DOCK", gradient(1024, [(0, 0x171B20), (64, 0x0D1015)]), RGB565)
        for theme in [0, 1]:
            data = np.fromfile(self.out / f"overview-{theme}.rgb565", dtype="<u2")
            self.image(f"ATLAS_{theme}", data.reshape(536, 608), RGB565)
        x, y = grid(96, 96)
        radius = np.hypot(x, y)
        self.image("HALO", mask(np.clip((40 - radius) / 18, 0, 1) * 0.17))
        self.image("DISC", mask(np.clip(40.45 - radius, 0, 1)))
        # Map cursor. Layered contours keep the active arrow distinct over
        # motorways, parks, water, backtracking and dense intersections.
        c = context(64, 64, False)
        for weight, color in [(10, (0, 0, 0.15, 0.10)), (7, (1, 1, 1, 1)), (1, (0.03, 0.37, 1, 1))]:
            c.set_line_width(weight)
            c.set_source_rgba(*color)
            c.move_to(32, 10)
            c.line_to(49, 49)
            c.line_to(32, 42)
            c.line_to(15, 49)
            c.close_path()
            c.fill_preserve()
            c.stroke()
        c.set_source_rgba(0, 0.19, 0.83, 0.65)
        c.move_to(32, 10)
        c.line_to(32, 42)
        c.line_to(49, 49)
        c.fill()
        self.image("CURSOR", pixels(c), ARGB32)
        c = context(80, 80)
        c.set_line_width(6)
        c.arc(40, 40, 34, 0, 2 * np.pi)
        c.stroke()
        c.move_to(7, 32)
        c.curve_to(23, 24, 57, 24, 73, 32)
        c.line_to(72, 37)
        c.curve_to(53, 35, 48, 47, 46, 73)
        c.line_to(34, 73)
        c.curve_to(32, 47, 27, 35, 8, 37)
        c.close_path()
        c.fill()
        self.image("WHEEL", pixels(c))
        c = context(64, 64)
        c.set_line_width(4)
        c.move_to(8, 45)
        c.curve_to(5, 41, 7, 32, 9, 29)
        c.line_to(15, 16)
        c.curve_to(19, 11, 45, 11, 49, 16)
        c.line_to(55, 29)
        c.curve_to(57, 32, 59, 41, 56, 45)
        c.close_path()
        c.stroke()
        for s in (0, 1):
            c.save()
            if s:
                c.translate(64, 0)
                c.scale(-1, 1)
            c.move_to(13, 35)
            c.line_to(20, 36)
            c.stroke()
            c.move_to(12, 46)
            c.line_to(12, 51)
            c.line_to(17, 51)
            c.line_to(17, 46)
            c.fill()
            c.move_to(9, 28)
            c.line_to(4, 25)
            c.stroke()
            c.restore()
        c.move_to(11, 27)
        c.curve_to(23, 26, 41, 26, 53, 27)
        c.stroke()
        self.image("EV", pixels(c))
        c = context(48, 48)
        c.arc(24, 19, 15, 0, 2 * np.pi)
        c.new_sub_path()
        c.move_to(11.4, 27.1)
        c.line_to(36.6, 27.1)
        c.line_to(24, 45)
        c.fill()
        c.set_operator(cairo.OPERATOR_CLEAR)
        c.arc(24, 19, 5.8, 0, 2 * np.pi)
        c.fill()
        self.image("PIN", pixels(c))
        c = context(64, 64)
        c.set_line_width(5)
        c.move_to(31, 42)
        c.curve_to(18, 61, 3, 47, 7, 31)
        c.curve_to(11, 15, 22, 19, 32, 32)
        c.curve_to(41, 44, 51, 54, 57, 36)
        c.curve_to(61, 20, 47, 10, 35, 24)
        c.stroke()
        self.image("LOOP", pixels(c))
        for angle, name in [(0, "AHEAD"), (1, "EXIT"), (2, "TURN"), (3, "BACK")]:
            c = context(96, 96)
            c.set_line_width(11)
            if not angle:
                c.move_to(48, 81)
                c.line_to(48, 14)
                c.move_to(24, 38)
                c.line_to(48, 14)
                c.line_to(72, 38)
            elif angle == 1:
                c.move_to(24, 81)
                c.curve_to(24, 50, 24, 53, 37, 41)
                c.line_to(66, 14)
                c.move_to(35, 14)
                c.line_to(66, 14)
                c.line_to(66, 45)
            elif angle == 2:
                c.move_to(22, 81)
                c.line_to(22, 52)
                c.curve_to(22, 39, 27, 34, 40, 34)
                c.line_to(78, 34)
                c.move_to(56, 12)
                c.line_to(78, 34)
                c.line_to(56, 56)
            else:
                c.move_to(19, 81)
                c.line_to(19, 39)
                c.curve_to(19, 6, 68, 6, 68, 39)
                c.line_to(68, 70)
                c.move_to(49, 51)
                c.line_to(68, 70)
                c.line_to(87, 51)
            c.stroke()
            self.image(name, pixels(c))

    def write(self):
        self.typefaces()
        self.cars()
        self.controls()
        glyphs = b"".join(struct.pack("<IHHHHhhHH", *fields, 0) for fields in self.glyphs)
        header = 16 + 16 * len(self.sprites) + len(glyphs)
        blob = bytearray()
        table = bytearray()
        for w, h, fmt, pixels_ in self.sprites.values():
            table.extend(struct.pack("<IIII", w, h, fmt, header + len(blob)))
            blob.extend(pixels_)
        binary = struct.pack(
            "<4sIII", b"ART1", header + len(blob), len(self.sprites), len(self.glyphs)
        )
        (self.out / "art.bin").write_bytes(binary + table + glyphs + blob)
        (self.out / "art_ids.h").write_text(
            "#pragma once\nenum Sprite {\n    "
            + ",\n    ".join("S_" + s for s in self.sprites)
            + ",\n    SPRITES\n};\nenum Font {\n    "
            + ",\n    ".join("F_" + f for f in self.fonts)
            + "\n};\n"
        )
        print(f"art.bin {header + len(blob):,} bytes, {len(self.glyphs)} glyphs")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path)
    cli.add_argument("--cjk", type=Path, default="/usr/share/fonts/noto-cjk/NotoSansCJK-Medium.ttc")
    cli.add_argument(
        "--latin", type=Path, default="/usr/share/fonts/Adwaita/AdwaitaSans-Regular.ttf"
    )
    args = cli.parse_args()
    Assets(args.output, args.cjk, args.latin).write()
