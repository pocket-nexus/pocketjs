"""Pack the original renders and icons for the PSP's 512-texel GE limit."""

import argparse
from pathlib import Path
from layout import swizzle
import struct
import sys

import numpy as np
from shapely import LineString
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "hpm/shenzhen/tools"))
import art
import overview

SPLIT, DOCK = 194, 242
MAP = 480 - SPLIT
BLUE = "#0a71ff"
RESAMPLE = Image.Resampling.LANCZOS


def unpack565(data):
    p = np.asarray(data, dtype=np.uint32)
    return Image.fromarray(np.dstack([(p >> 11) * 255 // 31, (p >> 5 & 63) * 255 // 63,
                                      (p & 31) * 255 // 31]).astype(np.uint8))


def tint(alpha, color="white"):
    im = Image.new("RGBA", alpha.size, color)
    im.putalpha(alpha)
    return im


class Artwork:
    def __init__(self, source, dest, cjk, latin):
        self.source, self.dest = source, dest
        self.cjk, self.latin = cjk, latin
        self.sprites = {}
        self.images = {}
        self.header = []
        self.data = bytearray()
        self.icons = Image.new("RGBA", (512, 512))
        self.rects = {}
        original = art.Assets(source, cjk, latin)
        original.cars()
        original.controls()
        for name, (w, h, fmt, data) in original.sprites.items():
            if fmt == art.ALPHA8:
                image = tint(Image.frombytes("L", (w, h), data))
            elif fmt == art.ARGB32:
                image = Image.frombytes("RGBa", (w, h), data, "raw", "BGRa").convert("RGBA")
            else:
                image = unpack565(np.frombuffer(data, "<u2").reshape(h, w)).convert("RGBA")
            self.sprites[name] = image

    def font(self, px, weight=525):
        font = ImageFont.truetype(self.latin, px)
        font.set_variation_by_axes([min(32, max(14, px)), weight])
        return font

    def add(self, name, image, kind="RGBA"):
        assert name not in self.images
        w, h = image.size
        assert (w & (w-1)) == (h & (h-1)) == 0 and w <= 512 and h <= 512
        self.data.extend(bytes(-len(self.data) % 64))
        self.images[name] = len(self.data)
        if kind == "565":
            r, g, b = np.array(image.convert("RGB"), np.uint16).transpose(2, 0, 1)
            data = ((r >> 3) | ((g >> 2) << 5) | ((b >> 3) << 11)).astype("<u2").tobytes()
        else:
            data = image.convert(kind).tobytes()
        self.data.extend(swizzle(data, h))

    def grade(self, night):
        # Keep the skyline low contrast. The GE projects the moving road
        # into this background and PocketJS owns the dynamic instruments.
        back = self.sprites["NIGHT" if night else "DAY"].copy()
        paint = ImageDraw.Draw(back)
        ink = "#f4f6fc" if night else "#111822"
        seed = 777
        colors = ("#27313f", "#303a47") if night else ("#eef2f5", "#e7edf2")
        for layer, color in enumerate(colors):
            x = 0
            while x < back.width:
                seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
                w = 6 + (seed >> 28)
                h = (6 + (seed >> 22) % 23) // (1 + layer)
                paint.rectangle((x, 219 - h, x+w, 219), color)
                x += w + 3
        paint.polygon([(76, 219), (80, 181), (85, 158), (90, 181), (94, 219)], colors[1])
        paint.polygon([(345, 219), (346, 182), (357, 170), (358, 219)], colors[1])
        paint.rectangle((0, 219, 415, 224), colors[1])
        back = back.resize((SPLIT, DOCK), RESAMPLE)
        draw = ImageDraw.Draw(back)
        for i, ch in enumerate("PRND"):
            draw.text((13+12*i, 16), ch, fill=ink if i == 3 else "#939eae",
                      font=self.font(10, 650), anchor="ms")
        draw.line((58, 23, 135, 23), fill="#495664" if night else "#d7dee5")
        draw.line((97, 22, 97, 24), fill="#8996a4")
        draw.rectangle((164, 8, 180, 16), outline="#84919e")
        draw.rectangle((181, 10, 181, 14), fill="#84919e")
        draw.text((97, 75), "km/h", font=self.font(10), anchor="ms",
                  fill="#a5b5c9" if night else "#57697b")
        for sz, color in ((32, "#f23b46"), (27, "white")):
            disc = tint(self.sprites["DISC"].getchannel("A"), color).resize((sz, sz), RESAMPLE)
            back.alpha_composite(disc, (31 - sz//2, 50 - sz//2))
        wheel = tint(self.sprites["WHEEL"].getchannel("A"), "#56a5ff" if night else BLUE)
        back.alpha_composite(wheel.resize((21, 21), RESAMPLE), (151, 37))
        return back

    def panels(self):
        for name, ink in [("day", "#101720"), ("night", "#f5f8ff")]:
            strip = Image.new("RGBA", (256, 64))
            draw = ImageDraw.Draw(strip)
            font = self.font(43, 495)
            for digit in range(10):
                draw.text((digit*25+12, 36), str(digit), font=font, anchor="ms", fill=ink)
            strip.save(self.dest / f"digits-{name}.png")

        left = Image.new("RGBA", (512, 256))
        for mode in (0, 1):
            left.paste(self.grade(mode), (mode * 256, 0))
        self.add("LEFT", left)
        # Icons and cards share a straight-alpha texture. Leave a texel
        # gutter between neighbours so linear filtering can sample both edges.
        sizes = {
            "CONTACT": (92, 54), "GLOW": (32, 20), "FOG": (12, 32),
            "HALO": (48, 48), "DISC": (26, 26), "CURSOR": (34, 34),
            "COMPASS": (44, 44), "COMPASS_SHADOW": (44, 44),
            "GUIDE": (158, 65), "GUIDE_SHADOW": (158, 65),
            "ARRIVAL": (145, 57), "ARRIVAL_SHADOW": (145, 57),
            "EV": (24, 24), "PIN": (15, 15), "LOOP": (20, 20),
            "AHEAD": (27, 27), "EXIT": (27, 27), "TURN": (27, 27), "BACK": (27, 27)
        }
        for key in self.sprites:
            if key.startswith("CAR_"):
                sizes[key] = (92, 92)
            elif key.startswith(("VAN_", "CROSSOVER_")):
                sizes[key] = (64, 64)
        images = {name: self.sprites[name].resize(size, RESAMPLE) for name, size in sizes.items()}
        for night in (0, 1):
            credit = Image.new("RGBA", (130, 13), "#1e2836e5" if night else "#ffffffdc")
            ImageDraw.Draw(credit).text((65, 10), "© OpenStreetMap contributors", anchor="ms",
                                        fill="#dae2ed" if night else "#354354", font=self.font(9))
            images[f"CREDIT_{night}"] = credit
        x = y = row = 1
        for name, bitmap in sorted(images.items(), key=lambda pair: -pair[1].height):
            w, h = bitmap.size
            if x + w >= self.icons.width:
                x, y, row = 1, y + row + 2, 0
            assert y + h < self.icons.height
            self.icons.paste(bitmap, (x, y))
            self.rects[name] = (x, y, w, h)
            x += w + 2
            row = max(row, h)
        self.add("ICONS", self.icons)

    def route(self):
        data = (self.source / "city.bin").read_bytes()
        pos, count, stops, n = struct.unpack_from("<IIII", data, 16)
        self.road = [struct.unpack_from("<ff", data, pos + 20*i) for i in range(count)]
        self.stops = [struct.unpack_from("<I", data, stops + 8*i)[0] for i in range(n)]
        self.points = [((x-overview.ORIGIN_X)*overview.SCALE, (y-overview.ORIGIN_Y)*overview.SCALE)
                       for x, y in self.road]
        # The optional progress line should coincide with the full-detail
        # baked route. A 44 m deviation is below 0.15 px in the overview.
        path = LineString(self.road).simplify(44, preserve_topology=False)
        at, indices = 0, []
        for p in path.coords:
            at = self.road.index(p, at)
            indices.append(at)
            at += 1
        assert len(indices) < 400 and len(self.road) < 65536
        self.header.append("static const uint16_t city_samples[] = {")
        for i in range(0, len(indices), 12):
            self.header.append("    " + ", ".join(map(str, indices[i:i+12])) + ",")
        self.header.append("};")
        for night in (0, 1):
            scale = 2
            image = self.sprites[f"ATLAS_{night}"].resize((608*scale, 536*scale), RESAMPLE)
            draw = ImageDraw.Draw(image)
            path = [(round(x*scale), round(y*scale)) for x, y in self.points[::5]]
            path.append(path[0])
            for width, color in ((9, "#172536" if night else "white"), (5, BLUE)):
                draw.line(path, fill=color, width=width*scale, joint="curve")
            for stop in self.stops:
                x, y = self.points[stop]
                for radius, fill in ((5, BLUE), (3, "white")):
                    draw.ellipse(tuple(round(v*scale) for v in (x-radius, y-radius, x+radius, y+radius)),
                                 fill=fill)
            # Label size stays in screen pixels. Align to the baseline rather
            # than scaling the lettering of the original 1024-wide screen.
            image = image.resize((MAP, DOCK), RESAMPLE)
            draw = ImageDraw.Draw(image)
            font = ImageFont.truetype(self.cjk, 10, index=2)
            for text, x, y in overview.TITLES:
                point = (round(x * MAP / 608), round(y * DOCK / 536))
                draw.text(point, text, anchor="ms", font=font, stroke_width=1,
                          fill="#ecf4ff" if night else "#263f50",
                          stroke_fill="#162536" if night else "#f2f5fa")
            output = Image.new("RGBA", (512, 256))
            output.paste(image, (0, 0))
            self.add(f"CITY_{night}", output, "565")

    def xmb(self):
        # XMB reads these lossless launch assets from the PBP.
        picture = self.sprites["ATLAS_1"].convert("RGB").resize((640, 564), RESAMPLE)
        draw = ImageDraw.Draw(picture)
        path = [(int(x * 640 / 608), int(y * 564 / 536)) for x, y in self.points[::12]]
        draw.line(path + [path[0]], fill="#127aff", width=5, joint="curve")
        picture = picture.crop((10, 110, 490, 382))
        fade = np.uint8(np.clip(240 - np.arange(480) * .48, 53, 213))
        shade = Image.fromarray(np.tile(fade, (272, 1)))
        picture.paste((7, 15, 28), (0, 0, 480, 272), shade)
        car = self.sprites["CAR_4"].resize((188, 188), RESAMPLE)
        picture.paste(car, (291, 5), car)
        draw = ImageDraw.Draw(picture)
        title = ImageFont.truetype(self.cjk, 22, index=2)
        draw.text((386, 191), "深圳全城巡航", font=title, fill="white", anchor="ms")
        draw.text((386, 211), "SHENZHEN   /   237 KM", font=self.font(11, 620), fill="#a4cfff", anchor="ms")
        picture.save(self.dest / "pic1.png")
        icon = self.sprites["ATLAS_1"].crop((84, 100, 524, 342)).resize((144, 80), RESAMPLE)
        car = self.sprites["CAR_3"].resize((115, 115), RESAMPLE)
        icon.alpha_composite(car, (14, -21))
        icon.save(self.dest / "icon0.png")
        (self.dest / "Psp.toml").write_text('title = "Shenzhen Cruise  |  深圳全城巡航"\n'
            'xmb_icon_png = "icon0.png"\nxmb_background_png = "pic1.png"\n')

    def write(self):
        # Keep enum values identical to road.c without making the GE use
        # the larger MCU's memory layout.
        ids = (self.source / "art_ids.h").read_text()
        (self.dest / "art_ids.h").write_text(ids)
        (self.dest / "overview.h").write_text(
            (self.source / "overview.h").read_text().split("static const")[0]
            + "\n".join(self.header) + "\n")
        self.header = [f"#define OFFSET_{name} {offset}" for name, offset in self.images.items()]
        self.header.append("static const Rect sprites[SPRITES + 2] = {")
        for key, rect in self.rects.items():
            index = "S_" + key
            if key.startswith("CREDIT_"):
                index = f"SPRITES + {key[-1]}"
            self.header.append(f"    [{index}] = {{{', '.join(map(str, rect))}}},")
        self.header.append("};")
        (self.dest / "sprites.h").write_text("\n".join(self.header) + "\n")
        (self.dest / "art.bin").write_bytes(self.data)
        print(f"GE: {len(self.rects)} sprites, {len(self.data):,} bytes of art")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("dest", type=Path)
    parser.add_argument("cjk")
    parser.add_argument("latin")
    artwork = Artwork(**vars(parser.parse_args()))
    artwork.panels()
    artwork.route()
    artwork.xmb()
    artwork.write()
