"""Compile north-up maps from real street data. Cars are GE meshes."""
import struct
from PIL import Image, ImageDraw, ImageFont
import numpy as np
from layout import swizzle


def overview(source, dest, profile, cjk, latin):
    data = (source / "city.bin").read_bytes()
    pos, count, stops, n = struct.unpack_from("<IIII", data, 16)
    x0, y0, scale = profile["atlas"]
    points = [((x-x0)*scale, (y-y0)*scale) for x, y in
              struct.iter_unpack("<ff12x", data[pos:pos+20*count])]
    scale_up = 2
    path = [(round(x*scale_up), round(y*scale_up)) for x, y in points]
    local = ImageFont.truetype(cjk, 40, index=0 if profile["language"] == "ja" else 2)
    western = ImageFont.truetype(latin, 39)
    western.set_variation_by_axes([16, 560])
    with (dest / "overview.bin").open("wb") as out:
        for night in (0, 1):
            pixels = np.fromfile(source / f"overview-{night}.rgb565", dtype="<u2").reshape(536,608)
            p = pixels.astype(np.uint32)
            base = Image.fromarray(np.dstack([(p >> 11) * 255 // 31, (p >> 5 & 63) * 255 // 63,
                                             (p & 31) * 255 // 31]).astype(np.uint8))
            base = base.resize((1216, 1072), Image.Resampling.LANCZOS)
            draw = ImageDraw.Draw(base)
            for width, color in [(18, "#172536" if night else "white"), (10, "#1686ff")]:
                draw.line(path+[path[0]], color, width, joint="curve")
            for i in range(n):
                x, y = path[struct.unpack_from("<I", data, stops+8*i)[0]]
                draw.ellipse((x-6,y-6,x+6,y+6),fill="white",outline="#0875fe",width=3)
            for english in (False, True):
                image = base.copy()
                draw = ImageDraw.Draw(image)
                for text, en, x, y in profile["labels"]:
                    draw.text((2*x, 2*y), en if english else text, anchor="ms",
                              font=western if english else local, stroke_width=3,
                              fill="#ecf4ff" if night else "#263f50",
                              stroke_fill="#162536" if night else "#f2f5fa")
                page = Image.new("RGB", (512, 256))
                page.paste(image.resize((286, 242), Image.Resampling.LANCZOS))
                r, g, b = np.array(page, np.uint16).transpose(2, 0, 1)
                raw = ((r >> 3) | ((g >> 2) << 5) | ((b >> 3) << 11)).astype("<u2").tobytes()
                out.write(swizzle(raw, 256))
