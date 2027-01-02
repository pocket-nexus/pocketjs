// A function returns a tuple element, the property of a key, or the field of a union member: the
// result is the object in the argument.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const point = (x: i32, y: i32): Point => ({ x, y });

type Segment = [from: Point, to: Point];

const end = (segment: Segment): Point => segment[1];

export function case_tuple_element(): i32[] {
  const segment: Segment = [point(1, 1), point(2, 2)];
  end(segment).x = 20;
  const to = end(segment);
  to.y = to.x + 1;
  return [segment[0].x, segment[0].y, segment[1].x, segment[1].y];
}

const startOf = (path: Segment[], index: i32): Point => path[index]![0];

export function case_tuple_in_an_array(): i32[] {
  const path: Segment[] = [
    [point(0, 0), point(1, 0)],
    [point(1, 0), point(2, 0)],
  ];
  startOf(path, 1).x = 11;
  const start = startOf(path, 0);
  start.x -= 5;
  return path.flatMap(([from, to]) => [from.x, to.x]);
}

type Entry = [name: string, tags: string[]];

const tagsOf = (entry: Entry): string[] => entry[1];

export function case_array_in_a_tuple(): string {
  const entry: Entry = ["e", []];
  tagsOf(entry).push("a");
  const tags = tagsOf(entry);
  tags.push("b");
  return `${entry[0]} ${entry[1].join("")}`;
}

type Side = "left" | "right";

const sideOf = (corners: Record<Side, Point>, side: Side): Point => corners[side];

export function case_keyed_property(): Record<Side, Point> {
  const corners: Record<Side, Point> = { left: point(1, 1), right: point(2, 2) };
  let side: Side = "right";
  const right = sideOf(corners, side);
  side = "left";
  right.x = 22;
  sideOf(corners, side).y += 10;
  return corners;
}

const groupOf = (groups: Record<"even" | "odd", i32[]>, value: i32): i32[] => groups[value % 2 === 0 ? "even" : "odd"];

export function case_array_of_a_key(): i32[] {
  const groups: Record<"even" | "odd", i32[]> = { even: [], odd: [] };
  for (const value of [1, 2, 3, 4, 5]) groupOf(groups, value).push(value);
  groupOf(groups, 7)[0] = -1;
  return [...groups.even, ...groups.odd];
}

type Shape =
  | { kind: "circle"; center: Point; radius: i32 }
  | { kind: "path"; points: Point[] }
  | { kind: "empty" };

const shapes = (): Shape[] => [
  { kind: "circle", center: point(1, 1), radius: 3 },
  { kind: "path", points: [point(5, 5), point(6, 6)] },
  { kind: "empty" },
];

const text = (shape: Shape): string => {
  if (shape.kind === "circle") return `circle ${shape.center.x}`;
  if (shape.kind === "path") return `path ${shape.points.map(({ x }) => x).join(",")}`;
  return "empty";
};

const centerOf = (shape: Shape): Point | undefined => (shape.kind === "circle" ? shape.center : undefined);

export function case_field_of_a_union_member(): string[] {
  const list = shapes();
  for (const shape of list) {
    const center = centerOf(shape);
    if (center !== undefined) center.x += 40;
  }
  return list.map(text);
}

function lastPoint(shape: Shape): Point | undefined {
  if (shape.kind !== "path") return undefined;
  return shape.points[shape.points.length - 1];
}

export function case_element_in_a_union_member(): string[] {
  const list = shapes();
  for (const shape of list) {
    const last = lastPoint(shape);
    if (last !== undefined) last.x *= 10;
  }
  return list.map(text);
}

function pointsOf(shape: Shape): Point[] | undefined {
  switch (shape.kind) {
    case "path":
      return shape.points;
    default:
      return undefined;
  }
}

export function case_array_in_a_union_member(): string[] {
  const list = shapes();
  for (const shape of list) pointsOf(shape)?.push(point(7, 7));
  return list.map(text);
}
