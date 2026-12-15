"""Measure LCD throughput on the running Ocean Atlas page and save one framebuffer."""
import argparse
from datetime import datetime
import os
from pathlib import Path
import re
from statistics import median
import sys

root = Path(__file__).resolve().parents[3]
mote = Path(os.environ.get("POCKET_MOTE_ROOT", root.parent / "pocket-mote"))
sys.path.insert(0, str(mote / "tools"))
from probe import command, decode, png


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port")
    parser.add_argument("--runs", type=int, default=3)
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    out = root / ".pocket-build/validation/mote-board" / datetime.now().strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True)
    print(out, flush=True)
    rates = []
    for index in range(args.runs):
        log = command(args.port, "bench", rb"worst=\d+\r?\n", prefix="mote")
        (out / f"bench-{index + 1}.log").write_text(log)
        print(log, flush=True)
        fields = {k: int(v) for k, v in re.findall(r"(\w+)=(\d+)", log)}
        if not fields["lcd"] == fields["draws"] == fields["frames"] or fields["rejected"]:
            raise RuntimeError("Incomplete animation run. Check playback and the EPIC counters.")
        rates.append(1000 * fields["lcd"] / fields["ms"])
    print(f"Median {median(rates):.2f} FPS", flush=True)
    log = command(args.port, "snap", rb"END [0-9a-f]{8}", prefix="mote")
    (out / "snap.log").write_text(log)
    width, pixels = decode(log)
    if width != 480:
        raise RuntimeError("Unexpected panel size")
    (out / "page.png").write_bytes(png(width, pixels))


if __name__ == "__main__":
    main()
