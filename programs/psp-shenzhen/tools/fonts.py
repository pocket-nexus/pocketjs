"""Collect dynamic HUD strings and rasterize the GE's map-label atlas."""

import argparse
from pathlib import Path
import struct

from fontTools import subset
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont
from layout import swizzle


def hud(source, dest, cjk):
    city = (source / "city.bin").read_bytes()
    spans = [struct.unpack_from("<II", city, i) for i in range(16, 88, 8)]

    def name(index):
        offset = struct.unpack_from("<I", city, spans[7][0] + index * 4)[0] + spans[8][0]
        return city[offset:city.index(0, offset)].decode()

    road, count = spans[0]
    names = set()
    for n in range(count):
        record = road + 20 * n
        names.add(name(struct.unpack_from("<H", city, record + 8)[0]))
        names.add(name(city[record + 12]))
    for start, count in spans[1:3]:
        names.update(name(struct.unpack_from("<H", city, start + 8*i + 4)[0]) for i in range(count))
    charset = "".join(sorted(set("".join(names))))
    (dest / "street-names.txt").write_text(charset)
    # The host compiler bakes coverage into the guest. Keep the intermediate
    # face small and separate from the map labels (over a thousand glyphs).
    app = Path(__file__).resolve().parents[1] / "app"
    strings = charset + "".join(p.read_text() for p in app.glob("*.ts*"))
    font = TTFont(cjk, fontNumber=2, recalcTimestamp=False)
    codepoints = {ord(ch) for ch in strings if ord(ch) > 127}
    missing = sorted(cp for cp in codepoints if cp >= 0x4E00 and cp not in font.getBestCmap())
    assert not missing, missing
    options = subset.Options()
    options.layout_features = []
    sub = subset.Subsetter(options=options)
    sub.populate(unicodes=codepoints)
    sub.subset(font)
    font.save(dest / "hud.otf")
    print(f"HUD: {len(names)} names, {len(charset)} dynamic glyphs")


def labels(source, dest, cjk, latin):
    chars = sorted(set((source / "names.txt").read_text().replace("\n", "")))
    size = 14
    assert len(chars) <= (512 // size)**2
    page = Image.new("L", (512, 512))
    draw = ImageDraw.Draw(page)
    chinese = ImageFont.truetype(cjk, 10, index=2)
    western = ImageFont.truetype(latin, 10)
    western.set_variation_by_axes([14, 520])
    with (dest / "glyphs.h").open("w") as header:
        header.write("static const struct { uint32_t code; uint8_t x_adv, pad[3]; } glyphs[] = {\n")
        for i, ch in enumerate(chars):
            font = chinese if ord(ch) > 0x3000 else western
            width = round(font.getlength(ch))
            x = (i % (512 // size)) * size
            y = (i // (512 // size)) * size
            draw.text((x+1, y+10), ch, fill=255, font=font, anchor="ls")
            header.write(f"    {{0x{ord(ch):x}, {width}, {{0}}}},\n")
        header.write("};\n")
    (dest / "glyphs.bin").write_bytes(swizzle(page.tobytes(), page.height))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("dest", type=Path)
    parser.add_argument("cjk")
    parser.add_argument("latin")
    args = parser.parse_args()
    hud(args.source, args.dest, args.cjk)
    labels(args.source, args.dest, args.cjk, args.latin)
