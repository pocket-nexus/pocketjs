"""Read one city per compiler process. The HPM build defaults to Shenzhen."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PATH = Path(os.environ.get("CRUISE_CITY_FILE", ROOT / "cities/shenzhen.json"))
CITY = json.loads(PATH.read_text("utf-8"))
if CITY["language"] not in ("zh", "ja") or not 2 <= len(CITY["stops"]) < 256:
    raise ValueError(f"Unsupported language or stop count in {PATH}")
WEST, SOUTH, EAST, NORTH = CITY["bounds"]
LON, LAT, SCALE_X, SCALE_Y = CITY["origin"]
DISTRICTS = {CITY["boundary"], *CITY["districts"]}
for stop in CITY["stops"]:
    if len(stop) != 6 or not stop[0] or not stop[5]:
        raise ValueError(f"Expected local name, lon, lat, heading, road and English name in {stop}")
    if not WEST < stop[1] < EAST or not SOUTH < stop[2] < NORTH:
        raise ValueError(f"Stop {stop[0]} falls outside the extraction bounds in {PATH}")
STOPS = [entry[:5] for entry in CITY["stops"]]
ORIGIN_X, ORIGIN_Y, SCALE = CITY["atlas"]
TITLES = [(local, x, y) for local, _, x, y in CITY["labels"]]
