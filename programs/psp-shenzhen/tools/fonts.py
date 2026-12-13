"""Bake map labels into glyph runs in a city-specific swizzled GE atlas."""
import struct
from PIL import Image, ImageDraw, ImageFont
from layout import swizzle


def labels(source, dest, cjk, latin, language):
    names = [(source / file).read_text("utf-8").splitlines() for file in ("names.txt", "english.txt")]
    assert len(names[0]) == len(names[1])
    chars = sorted(set("".join(names[0] + names[1])))
    cols = 36
    size = 14
    pages = [Image.new("L", (512, 512)) for _ in range((len(chars)+cols*cols-1)//(cols*cols))]
    native = ImageFont.truetype(cjk, 10, index=0 if language == "ja" else 2)
    western = ImageFont.truetype(latin, 10)
    western.set_variation_by_axes([14, 530])
    glyphs = {}
    for i, ch in enumerate(chars):
        font = native if ord(ch) >= 0x3000 else western
        width = round(font.getlength(ch))
        x, y = i % cols, i // cols % cols
        page = i // (cols*cols)
        ImageDraw.Draw(pages[page]).text((x*size+1, y*size+10), ch, fill=255, font=font, anchor="ls")
        glyphs[ch] = bytes([x, y, width, page])
    (dest / "glyphs.bin").write_bytes(b"".join(swizzle(p.tobytes(), 512) for p in pages))
    offsets, runs = bytearray(), bytearray()
    for strings in zip(*names):
        for text in strings:
            offsets += struct.pack("<I", 8*len(names[0])+len(runs))
            width = sum(glyphs[c][2] for c in text)
            runs += struct.pack("<HH", width, len(text))
            runs += b"".join(glyphs[c] for c in text)
    (dest / "runs.bin").write_bytes(offsets+runs)
    print(f"Map: {len(chars)} glyphs, {len(pages)} pages")
