"""Compile a city with one coordinate system across the data and artwork tools."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

TOOLS = Path(__file__).resolve().parent


def stale(outputs, inputs):
    return (not all(p.is_file() for p in outputs) or
            min(p.stat().st_mtime_ns for p in outputs) < max(p.stat().st_mtime_ns for p in inputs))


def prepare(profile, pbf, out):
    env = dict(os.environ, CRUISE_CITY_FILE=str(profile.resolve()), PYTHONDONTWRITEBYTECODE="1")
    settings = json.loads(profile.read_text("utf-8"))
    out.mkdir(exist_ok=True, parents=True)

    def run(tool, args, outputs, inputs, keys, imports=()):
        # Editing a stop should reuse both large OSM extractions. A change
        # to the English dictionary should only rebuild the name table.
        tools = [TOOLS / (name + ".py") for name in [tool, *imports, "profile_city"]]
        descriptor = {k: settings.get(k) for k in keys}
        if tool == "city":
            descriptor["stops"] = [stop[:5] for stop in settings["stops"]]
        descriptor["files"] = [str(p.resolve()) for p in inputs]
        signature = json.dumps(descriptor, ensure_ascii=False, sort_keys=True)
        receipt = out / f".{tool}.inputs"
        if (not receipt.exists() or receipt.read_text("utf-8") != signature or
                stale([out / file for file in outputs], [*inputs, *tools])):
            subprocess.run([sys.executable, tools[0], *args], check=True, env=env)
            receipt.write_text(signature, "utf-8")

    roads, detail = out / "city.jsonl.gz", out / "details.jsonl.gz"
    coordinates = ["source", "language", "boundary", "districts", "bounds", "origin"]
    for tool, target in [("extract", roads), ("details", detail)]:
        run(tool, [pbf, target], [target.name, target.with_suffix(".names.json").name],
            [pbf], coordinates, ["extract"] if tool == "details" else [])
    coast = ["sea_box", "sea_seeds"]
    run("city", [roads, detail, out], ["city.bin", "names.txt", "route.geojson"],
        [roads, detail], coast, ["extract", "route", "overview"])
    run("overview", [roads, out], ["overview-0.rgb565", "overview-1.rgb565"],
        [roads], [*coast, "labels", "atlas"], ["extract", "route"])
    run("translate", [out], ["english.bin", "english.txt"],
        [out / "city.bin", roads.with_suffix(".names.json"), detail.with_suffix(".names.json")],
        ["language", "stops", "districts", "labels", "names"], ["route"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    prepare(args.profile, args.pbf, args.out)
