"""Compile PocketJS readout graphics and the dynamic name repertoire."""
from pathlib import Path
import struct

from fontTools import subset
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
from cruise_icons import controls


def hud(sources, dest, cjk):
    names = set()
    for source in sources:
        data = (source / "city.bin").read_bytes()
        road, count, stops, n, turns, m = struct.unpack_from("<6I", data, 16)
        ids = {data[road+20*i+12] for i in range(count)}
        for start, length, stride, offset in [(road, count, 20, 8), (stops, n, 8, 4), (turns, m, 8, 4)]:
            ids.update(struct.unpack_from("<H", data, start+stride*i+offset)[0] for i in range(length))
        for file in ("names.txt", "english.txt"):
            values = (source / file).read_text("utf-8").splitlines()
            names.update(values[i] for i in ids)
    chars = "".join(sorted(set("".join(names))))
    (dest / "street-names.txt").write_text(chars, "utf-8")
    strings = chars + "".join(p.read_text("utf-8") for p in (ROOT / "ui").glob("*.ts*"))
    font = TTFont(cjk, fontNumber=2, recalcTimestamp=False)
    codepoints = {ord(ch) for ch in strings if ord(ch) > 127}
    missing = sorted(cp for cp in codepoints if cp >= 0x3000 and cp not in font.getBestCmap())
    if missing:
        raise ValueError(f"Missing city glyphs {missing}")
    options = subset.Options()
    options.layout_features = []
    sub = subset.Subsetter(options=options)
    sub.populate(unicodes=codepoints)
    sub.subset(font)
    font.save(dest / "hud.otf")


def build(sources, cjk, latin):
    dest = ROOT / "target/generated"
    dest.mkdir(parents=True, exist_ok=True)
    hud(sources, dest, cjk)
    icons = dict(controls())
    panel_assets(icons, dest, latin)
    for name in ("AHEAD", "EXIT", "TURN", "BACK", "PIN", "LOOP", "EV"):
        h, w = icons[name].shape
        raw = icons[name].tobytes()
        image = Image.new("RGBA", (w, h), "#187bff" if name != "EV" else "#f6f8ff")
        image.putalpha(Image.frombytes("L", (w, h), raw))
        size = 64 if name in ("AHEAD", "EXIT", "TURN", "BACK") else 32
        image = image.resize((size, size), Image.Resampling.LANCZOS)
        image.save(dest / f"{name.lower()}.png")
        if name in ("EXIT", "TURN", "BACK"):
            image.transpose(Image.Transpose.FLIP_LEFT_RIGHT).save(dest / f"{name.lower()}-left.png")
    for name, ink in [("day", "#101720"), ("night", "#f5f8ff")]:
        strip = Image.new("RGBA", (256, 64))
        draw = ImageDraw.Draw(strip)
        font = ImageFont.truetype(latin, 43)
        font.set_variation_by_axes([32, 495])
        for digit in range(10):
            draw.text((digit*25+12, 36), str(digit), font=font, anchor="ms", fill=ink)
        strip.save(dest / f"digits-{name}.png")


def panel_assets(icons, dest, latin):
    from PIL import ImageFilter
    def face(px, weight=520):
        f = ImageFont.truetype(latin, px)
        f.set_variation_by_axes([14, weight])
        return f

    for name, day in [("day", True), ("night", False)]:
        ink = "#101720" if day else "#f5f8ff"
        muted = "#52677c" if day else "#b7c6d9"
        glass = "#ffffff" if day else "#222e3e"
        for card, size, corner in [("guide", (183, 53), 9), ("arrival", (146, 46), 8)]:
            # The alpha falloff and corner arc are constant across frames.
            # The overlay samples one image per card on every host.
            shape = Image.new("L", (1024, 256))
            ImageDraw.Draw(shape).rounded_rectangle((24, 20, size[0]*4+23, size[1]*4+19), corner*4, fill=255)
            base = Image.new("RGBA", shape.size, "#172b45")
            base.putalpha(shape.filter(ImageFilter.GaussianBlur(9)).point(lambda x: x*0.25))
            base.paste(glass, (0, 0, *shape.size), shape)
            base.resize((256,64), Image.Resampling.LANCZOS).save(dest / f"{card}-{name}.png")

        dial = Image.new("RGBA", (256, 128))
        d = ImageDraw.Draw(dial)
        for i, c in enumerate("PRND"):
            d.text((12 + i*12, 15), c, font=face(10,600), anchor="ms", fill=ink if i==3 else "#899aae")
        d.text((97, 74), "km/h", font=face(10), anchor="ms", fill=muted)
        d.line((58,22,135,22), fill="#c8d1dc" if day else "#485971")
        d.line((97,21,97,23), fill="#7d8da1")
        d.rectangle((163,8,179,16), outline="#8a98a9")
        d.rectangle((180,10,181,14), fill="#8a98a9")
        d.text((161,72), "Cruise", anchor="ms", font=face(10), fill="#076ded" if day else "#6eb5ff")
        disc = Image.new("RGBA", (128,128))
        ImageDraw.Draw(disc).ellipse((1,1,126,126), fill="white", width=10, outline="#f23845")
        dial.alpha_composite(disc.resize((32,32), Image.Resampling.LANCZOS), (15,34))
        h, w = icons["WHEEL"].shape
        raw = icons["WHEEL"].tobytes()
        wheel = Image.new("RGBA", (w,h), "#147eff" if day else "#68afff")
        wheel.putalpha(Image.frombytes("L", (w,h), raw))
        dial.alpha_composite(wheel.resize((22,22),Image.Resampling.LANCZOS), (150,36))
        dial.save(dest / f"dial-{name}.png")

        credit = Image.new("RGBA",(128,16),"#ffffffdc" if day else "#142235e6")
        ImageDraw.Draw(credit).text((64,11),"© OpenStreetMap contributors",anchor="ms",font=face(9),
                                    fill="#34475c" if day else "#d4ddea")
        credit.save(dest / f"credit-{name}.png")
