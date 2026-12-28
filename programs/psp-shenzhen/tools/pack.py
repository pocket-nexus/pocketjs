"""Lower each requested city to GE tiles and one PocketJS name repertoire."""
from pathlib import Path
import argparse
import json
import re
import shutil
import sys

from artwork import overview
from fonts import labels
from tiles import repack

PORT = Path(__file__).resolve().parents[1]
COMMON = PORT.parent / "cruise"
GEN = PORT / "target/generated"
sys.path.insert(0, str(COMMON / "tools"))
from prepare import prepare, stale
import interface


def compile_cities(args):
    GEN.mkdir(parents=True, exist_ok=True)
    if len(set(args.cities)) != len(args.cities):
        raise ValueError("Duplicate city keys in CITIES")
    sources = []
    generated = ["static PACKS:&[Pack]=&["]
    for key in args.cities:
        if not re.fullmatch("[a-z0-9-]+", key):
            raise ValueError(f"Invalid city key {key!r}")
        file = args.profiles / f"{key}.json"
        profile = json.loads(file.read_text("utf-8"))
        if not profile["title"].isascii() or not profile["title"].isprintable():
            raise ValueError(f"Set an English title for {file}")
        source = args.packs / key
        data = args.data / (profile["source"].rsplit("/", 1)[-1]+".osm.pbf")
        if not data.is_file():
            raise FileNotFoundError(f"Download https://download.openstreetmap.fr/extracts/{profile['source']}-latest.osm.pbf to {data}")
        prepare(file, data, source)
        sources.append(source)
        dest = GEN / key
        dest.mkdir(parents=True, exist_ok=True)
        tools = PORT / "tools"
        if stale([dest / "city.bin", dest / "palettes.bin"],
                 [source / "city.bin", tools / "tiles.py", tools / "layout.py"]):
            repack(source, dest)
        if stale([dest / "runs.bin", dest / "glyphs.bin", dest / "overview.bin", dest / "english.bin"],
                 [source / "english.bin", source / "overview-0.rgb565", source / "overview-1.rgb565",
                  file, args.cjk, args.latin, tools / "artwork.py", tools / "fonts.py", tools / "layout.py"]):
            labels(source, dest, args.cjk, args.latin, profile["language"])
            overview(source, dest, profile, args.cjk, args.latin)
            shutil.copyfile(source / "english.bin", dest / "english.bin")
        fields = [f'{field}:asset!("{key}/{field}.bin")' for field in
                  ("city", "english", "palettes", "glyphs", "runs", "overview")]
        fields += [f'title:{json.dumps(profile["title"], ensure_ascii=False)}',
                   f'language:{json.dumps(profile["language"])}',
                   f'atlas:{list(map(float,profile["atlas"]))}']
        generated.append("Pack{"+",".join(fields)+"},")
    generated.append("];\n")
    text = "\n".join(generated)
    catalog = GEN / "assets.rs"
    if not catalog.exists() or catalog.read_text() != text:
        catalog.write_text(text)
    interface.build(sources, args.cjk, args.latin)
    (GEN / "Psp.toml").write_text('title = "City Cruise"\nxmb_icon_png = "icon0.png"\n')
    shutil.copyfile(PORT.parents[1] / "engine/pocket3d/icon/psp/ICON0.PNG", GEN / "icon0.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ["data", "packs", "cjk", "latin"]:
        parser.add_argument("--"+arg, type=Path, required=True)
    parser.add_argument("--profiles", type=Path, default=COMMON / "cities")
    parser.add_argument("cities", nargs="+")
    compile_cities(parser.parse_args())
