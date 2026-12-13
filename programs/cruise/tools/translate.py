"""Parallel English names for the route, map and navigation instructions."""
import json
from pathlib import Path
import re
import struct
import sys
import unicodedata

from profile_city import CITY
from route import clean


def ascii_label(text):
    text = text.replace("’", "'").replace("–", "-").replace("·", " ")
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return " ".join(text.split())


def abbreviate(text):
    for full, short in (("Boulevard", "Blvd"), ("Avenue", "Ave"), ("Street", "St"),
                        ("Road", "Rd"), ("Expressway", "Expwy"), ("Highway", "Hwy"),
                        ("North", "N"), ("South", "S"), ("East", "E"), ("West", "W")):
        text = re.sub(r"\b" + full + r"\b", short, text, flags=re.I)
    return text


def transliterator(language):
    if language == "zh":
        from pypinyin import lazy_pinyin

        endings = {"大道辅路": " Access Rd", "高速公路": " Expwy", "立交桥": " Interchange",
                   "快速路": " Expwy", "公园": " Park", "广场": " Plaza", "大道": " Blvd",
                   "公路": " Hwy", "大街": " St", "隧道": " Tunnel", "大桥": " Bridge",
                   "东路": " E Rd", "西路": " W Rd", "南路": " S Rd", "北路": " N Rd",
                   "中路": " Central Rd", "支路": " Branch Rd", "辅路": " Access Rd",
                   "路": " Rd", "街": " St", "站": " Station", "桥": " Bridge", "区": ""}

        def pinyin(text, _):
            for suffix, english in endings.items():
                if text.endswith(suffix) and len(text) > len(suffix):
                    return "".join(lazy_pinyin(text[:-len(suffix)])).capitalize() + english
            return "".join(lazy_pinyin(text)).capitalize()
        return pinyin
    from pykakasi import kakasi
    kana = kakasi()

    def romaji(text, reading):
        return "".join(part["hepburn"] for part in kana.convert(reading or text)).capitalize()
    return romaji


def translate(out):
    overrides = {"匝道": "Ramp", "连接路": "Link Rd", "ランプ": "Ramp", "連絡路": "Link Rd"}
    for local, english, *_ in CITY["labels"]:
        overrides[local] = english
        if local + "区" in CITY["districts"]:
            overrides[local + "区"] = english
    overrides.update((stop[0], stop[5]) for stop in CITY["stops"])
    overrides.update(CITY.get("names", {}))
    osm = {}
    for file in ("details", "city"):
        pairs = json.loads((out / (file + ".jsonl.names.json")).read_text("utf-8"))
        osm.update((clean(key), val) for key, val in pairs.items())

    convert = transliterator(CITY["language"])
    lines = []
    for text in (out / "names.txt").read_text("utf-8").splitlines():
        official, reading = osm.get(text, (None, None))
        value = overrides.get(text) or official or (text if text.isascii() else None)
        if not value or not ascii_label(value) or any(ord(c) > 0x3000 for c in value):
            value = convert(text, reading)
        value = abbreviate(ascii_label(value))
        if not value or not value.isprintable():
            raise ValueError(f"Add an English name for {text!r} in the city profile")
        lines.append(value)
    strings, offsets = bytearray(), bytearray()
    for value in lines:
        offsets += struct.pack("<I", 4 * len(lines) + len(strings))
        strings += value.encode("ascii") + b"\0"
    (out / "english.bin").write_bytes(offsets + strings)
    (out / "english.txt").write_text("\n".join(lines), "utf-8")
    print(f"{CITY['title']}: {len(lines)} English names")


if __name__ == "__main__":
    translate(Path(sys.argv[1]))
