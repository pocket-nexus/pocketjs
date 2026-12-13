"""Build an uninterrupted, directed circuit from the local OSM extract."""

from collections import defaultdict, namedtuple
from dataclasses import dataclass
import gzip
from heapq import heappush, heappop
import json
import math
import re

import numpy as np
import shapely as geo
from shapely.affinity import affine_transform

from extract import LON, LAT, SCALE_X, SCALE_Y, STREETS, project

# Scenic stops select a directed edge, not a line to be drawn on the map.
# Bearings are clockwise from north. Coordinates are in the OSM datum.
STOPS = [
    ("深圳湾公园", 113.9838, 22.5231, 74, "滨海大道"),
    ("车公庙", 114.0268, 22.5354, 80, "深南大道"),
    ("市民中心", 114.0555, 22.5430, 90, "深南大道"),
    ("华强北", 114.0840, 22.5459, 90, "振华路"),
    ("大剧院", 114.1081, 22.5457, 83, "深南东路"),
    ("罗湖体育馆", 114.1442, 22.5553, 84, "罗沙公路"),
    ("沙头角", 114.2332, 22.5579, 88, "深盐路"),
    ("大梅沙", 114.3088, 22.5944, 64, "盐梅路"),
    ("葵涌", 114.4205, 22.6325, 277, "延安路"),
    ("大鹏半岛", 114.4751, 22.5931, 175, "迎宾南路"),
    ("坪山中心", 114.3430, 22.7000, 206, "坪山大道"),
    ("龙岗中心城", 114.2420, 22.7200, 255, "龙翔大道"),
    ("大运中心", 114.2130, 22.6960, 218, "龙翔大道"),
    ("观澜", 114.0502, 22.7110, 284, "环观中路"),
    ("深圳北站", 114.0270, 22.6100, 290, "玉龙路"),
    ("光明中心", 113.9340, 22.7700, 278, "光明大街"),
    ("松岗", 113.8247, 22.7730, 164, "宝安大道"),
    ("宝安机场", 113.8190, 22.6370, 155, "宝安大道"),
    ("宝安中心", 113.8800, 22.5520, 130, "海秀路"),
    ("前海", 113.8970, 22.5240, 175, "梦海大道"),
    ("海上世界", 113.9140, 22.4840, 95, "望海路"),
    ("深圳湾体育中心", 113.9440, 22.5160, 355, "沙河西路"),
]

Road = namedtuple("Road", "id name kind oneway speed lanes allowed bridge tunnel nodes")


def records(source):
    with gzip.open(source, "rt", encoding="utf8") as f:
        for kind, *fields in map(json.loads, f):
            yield kind, fields


def local_shape(wkb):
    shape = geo.from_wkb(bytes.fromhex(wkb))
    return affine_transform(shape, [SCALE_X, 0, 0, -SCALE_Y, -LON * SCALE_X, LAT * SCALE_Y])


def road_rank(road):
    return STREETS[road.kind.removesuffix("_link")]


def number(value, default):
    return int(value) if value and value.isdecimal() else default


def speed_limit(road):
    if road.kind.endswith("_link"):
        default = 40
    else:
        default = (30, 40, 50, 60, 80, 100)[road_rank(road)]
    value = number(road.speed, default)
    return value if 10 <= value <= 120 else default


@dataclass(slots=True, eq=False)
class Edge:
    start: int
    end: int
    road: Road
    length: float
    dx: float
    dy: float
    cost: float


class Streets:
    def __init__(self, source):
        roads = []
        self.xy = {}
        self.signals = set()
        self.districts = {}
        self.out = defaultdict(list)
        self.restrictions = defaultdict(list)
        for kind, rec in records(source):
            if kind == "border":
                self.districts[rec[0]] = local_shape(rec[1])
            if kind == "light":
                self.signals.add(rec[0])
            if kind == "turn":
                via, fr, to, only = rec
                if fr != to:  # Immediate reversal is already excluded.
                    self.restrictions[via, fr].append((to, only))
            if kind == "road":
                road = Road(*rec)
                if road.allowed and road_rank(road) >= 1:
                    roads.append(road)

        city = self.districts.pop("深圳市")
        geo.prepare(city)
        coords = {n: (x, y) for road in roads for n, x, y in road.nodes}
        mask = geo.contains_xy(city, np.array(list(coords.values())))
        self.xy = {n: xy for (n, xy), keep in zip(coords.items(), mask) if keep}
        for road in roads:
            # Prefer avenues, avoiding service alleys and excessive ramps.
            cost = (2.6, 1.9, 1.35, 1.10, 1, 1.12)[road_rank(road)]
            cost += 0.26 * road.kind.endswith("_link") + 0.13 * road.tunnel
            for (a, x1, y1), (b, x2, y2) in zip(road.nodes, road.nodes[1:]):
                if a not in self.xy or b not in self.xy or a == b:
                    continue
                dx, dy = x2 - x1, y2 - y1
                length = math.hypot(dx, dy)
                scale = max(1, length)
                self.out[a].append(Edge(a, b, road, length, dx / scale, dy / scale, cost * scale))
                if not road.oneway:
                    self.out[b].append(
                        Edge(b, a, road, length, -dx / scale, -dy / scale, cost * scale)
                    )

    def snap(self, stop):
        label, lon, lat, bearing, name = stop
        x, y = project(lon, lat)
        dx, dy = math.sin(math.radians(bearing)), -math.cos(math.radians(bearing))
        best, edge = float("inf"), None
        for n, options in self.out.items():
            px, py = self.xy[n]
            if abs(px - x) + abs(py - y) > 1800:
                continue
            for e in options:
                if e.road.name != name or e.road.kind.endswith("_link") or not e.length:
                    continue
                score = math.hypot(px - x, py - y) + (1 - e.dx * dx - e.dy * dy) * 600
                if score < best:
                    best, edge = score, e
        if best > 1400:
            raise ValueError(f"Cannot snap {label} to {name} ({best:.1f})")
        return edge

    def turn(self, prev, edge):
        if prev.start == edge.end:
            return None
        turns = self.restrictions.get((prev.end, prev.road.id))
        if turns:
            if (edge.road.id, False) in turns:
                return None
            if any(only for _, only in turns) and (edge.road.id, True) not in turns:
                return None
        dot = prev.dx * edge.dx + prev.dy * edge.dy
        if dot < -0.78:
            return None
        return 90 * (1 - dot) ** 2 + (22 if prev.end in self.signals else 0)

    def connect(self, start, finish):
        # A* states include the incoming edge so restrictions and costs
        # also apply when crossing a leg boundary and wrapping the lap.
        gx, gy = self.xy[finish.end]
        queue = [(0, 0, 0, start)]
        cost = {start: 0}
        parent = {}
        order = 0
        while queue:
            _, _, distance, current = heappop(queue)
            if current is finish:
                result = []
                while current is not start:
                    result.append(current)
                    current = parent[current]
                return result[::-1]
            if distance > cost[current]:
                continue
            for edge in self.out.get(current.end, ()):
                turn = self.turn(current, edge)
                if turn is None:
                    continue
                total = distance + edge.cost + turn
                if total >= cost.get(edge, float("inf")):
                    continue
                cost[edge] = total
                parent[edge] = current
                x, y = self.xy[edge.end]
                order += 1
                heappush(queue, (total + math.hypot(x - gx, y - gy), order, total, edge))
        raise ValueError(f"No connection from {start.road.name} to {finish.road.name}")

    def circuit(self):
        stops = [self.snap(s) for s in STOPS]
        path, legs = [], []
        for i, start in enumerate(stops):
            segment = [start] + self.connect(start, stops[(i + 1) % len(stops)])[:-1]
            length = sum(e.length for e in segment)
            print(f"{STOPS[i][0]} → {STOPS[(i + 1) % len(STOPS)][0]}  {length / 1000:.2f} km")
            legs.append((len(path), STOPS[i][0]))
            path.extend(segment)
        for a, b in zip(path, path[1:] + [path[0]]):
            assert a.end == b.start and self.turn(a, b) is not None
        return path, legs


def clean(name):
    # Strip bilingual suffixes on road signs, avoiding dozens of variants of
    # the same label. Keep route numbers, punctuation and Chinese names.
    return re.split(r"[（(/;]|\s+(?=[A-Za-z]{2})", name.replace("\u200e", ""))[0].strip()[:16]


def road_name(road):
    return clean(road.name) or ("匝道" if road.kind.endswith("_link") else "连接路")


def smooth(xy, weights):
    weights = np.array(weights)
    return (
        sum(w * np.roll(xy, i - len(weights) // 2, axis=0) for i, w in enumerate(weights))
        / weights.sum()
    )


def regular_path(xy, length, dist):
    return np.stack([np.interp(dist, length, axis) for axis in xy.T], axis=1)


def sample_path(streets, edges, stops):
    # Round the corners at lane junctions over a few metres, then uniformly
    # sample the closed curve by arc length. No special seam interpolation.
    length = np.cumsum([0] + [e.length for e in edges])
    xy = np.array([streets.xy[e.start] for e in edges + [edges[0]]])
    grid = np.linspace(0, length[-1], round(length[-1] / 2), endpoint=False)
    rounded = smooth(regular_path(xy, length, grid), [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1])
    arc = np.cumsum(np.r_[0, np.linalg.norm(np.roll(rounded, -1, axis=0) - rounded, axis=1)])
    count = round(arc[-1] / 6)
    points = np.linspace(0, arc[-1], count, endpoint=False)
    center = regular_path(np.vstack([rounded, rounded[0]]), arc, points)
    edge_lengths = np.interp(length[:-1], np.r_[grid, length[-1]], arc)
    indices = np.searchsorted(edge_lengths, points, side="right") - 1
    roads = [edges[i].road for i in indices]
    step = arc[-1] / count
    legs = [(round(edge_lengths[i] / step), name) for i, name in stops]
    lights = []
    for i, e in enumerate(edges):
        if e.start not in streets.signals:
            continue
        p = round(edge_lengths[i] / step) % count
        if lights and (p - lights[-1][0]) * step < 85:
            continue
        # Fixed phases let playback, estimated times and test replays agree.
        wait = 5 + (e.start % 7) if e.start % 3 == 0 else 0
        lights.append((p, wait))
    assert lights[0][0] > 5 and lights[-1][0] < count - 5
    districts = np.full(count, "", dtype=object)
    for name in sorted(streets.districts, key=lambda n: n == "大鹏新区"):
        shape = streets.districts[name]
        geo.prepare(shape)
        districts[geo.contains_xy(shape, center)] = name
    if "" in districts or set(districts) != streets.districts.keys():
        raise ValueError(f"Check district coverage {set(districts)}")
    return center, step, roads, districts, legs, lights


def delta_angles(points, radius):
    incoming = points - np.roll(points, radius, axis=0)
    outgoing = np.roll(incoming, -radius, axis=0)

    def angle(p):
        return np.arctan2(p[:, 1], p[:, 0])

    return (angle(outgoing) - angle(incoming) + math.pi) % (2 * math.pi) - math.pi


def instructions(xy, roads):
    # Extend short bridge/underpass names on either side of an avenue. Keep
    # short connectors in the geometry, with the first named exit as target.
    names = [road_name(r) for r in roads]
    count = len(names)

    def upcoming(i):
        for j in range(i, i + 200):
            name = names[j % count]
            if name not in ("匝道", "连接路") and not name.endswith(("桥", "隧道")):
                return name
        return names[i % count]

    angles = np.degrees(delta_angles(xy, 5))
    events = []
    for i, (name, angle) in enumerate(zip(names, angles)):
        if i < 8 or i >= count - 8:
            continue
        peak = abs(angle) >= 46 and abs(angle) == max(abs(angles[i - 6 : i + 7]))
        change = name != names[i - 1] and not name.endswith(("桥", "隧道"))
        if not (peak or change):
            continue
        target = upcoming(i + 4)
        if not peak and target == names[i - 1] and not roads[i].kind.endswith("_link"):
            continue
        if not peak:
            angle = max(angles[i - 5 : i + 6], key=abs)
        if events:
            last, previous, old = events[-1]
            if i - last < 16:
                if abs(angle) > abs(old):
                    events[-1] = (i, target, round(angle))
                continue
            if previous == target and not peak:
                continue
        events.append((i, target, round(angle)))
    return events


def speed_profile(xy, step, roads, lights):
    # Lateral acceleration, speed limits, braking and acceleration are in SI
    # units. Integrating v^2 along distance also handles a full stop.
    n = len(xy)
    bend = np.abs(delta_angles(xy, 2)) / (step * 2)
    limits = np.array([speed_limit(r) for r in roads])
    distance = np.arange(n) * step
    wish = (
        limits
        / 3.6
        * (
            0.908
            + 0.031 * np.cos(distance * 2 * math.pi / (step * n) * 253)
            + 0.021 * np.sin(distance * 2 * math.pi / (step * n) * 485)
        )
    )
    v2 = np.minimum(wish**2, 2.35 / np.maximum(bend, 0.0001))
    wait_at = np.zeros(n)
    for i, wait in lights:
        if wait:
            v2[i - 1] = 0
            wait_at[i - 1] = wait
    for _ in range(2):
        for i in reversed(range(n)):
            v2[i] = min(v2[i], v2[(i + 1) % n] + 2 * 2.65 * step)
        for i in range(n):
            v2[i] = min(v2[i], v2[i - 1] + 2 * 1.85 * step)
    speed = np.round(np.sqrt(v2) * 100) / 100
    duration = 2 * step / (speed + np.roll(speed, -1)) + wait_at
    duration = np.cumsum(np.r_[0, duration])
    return limits, speed, duration


def build_route(source):
    streets = Streets(source)
    edges, stops = streets.circuit()
    xy, step, roads, districts, legs, lights = sample_path(streets, edges, stops)
    turns = instructions(xy, roads)
    limits, speed, times = speed_profile(xy, step, roads, lights)
    print(
        f"{len(xy)} samples × {step:.5f} m, {len(xy) * step / 1000:.3f} km, "
        f"{times[-1] / 3600:.3f} h, {len(turns)} signs, {len(lights)} signals, "
        f"{sum(w > 0 for _, w in lights)} red"
    )
    print(" ".join(sorted(set(districts))))
    return xy, step, roads, districts, legs, lights, turns, limits, speed, times
