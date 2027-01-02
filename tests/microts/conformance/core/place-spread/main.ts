// The result of a function that returns a part of its argument is spread or destructured. A spread
// makes a new object; a name from a pattern names the object in the argument.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Slot {
  name: string;
  count: i32;
  tags: string[];
}

const slots = (): Slot[] => [
  { name: "a", count: 1, tags: ["p"] },
  { name: "b", count: 2, tags: ["q"] },
];

const at = (list: Slot[], index: i32): Slot => list[index]!;
const tagsOf = (slot: Slot): string[] => slot.tags;

export function case_object_spread(): i32[] {
  const list = slots();
  const copy: Slot = { ...at(list, 1), name: "copy" };
  copy.count = 20;
  at(list, 1).count += 1;
  return [copy.count, list[1]!.count];
}

export function case_object_spread_with_its_own_array(): Slot[] {
  const list = slots();
  const copy: Slot = { ...at(list, 0), tags: [] };
  copy.tags.push("new");
  at(list, 0).tags.push("old");
  return [copy, ...list];
}

export function case_array_spread(): string[][] {
  const slot = slots()[1]!;
  const copy = [...tagsOf(slot), "copy"];
  tagsOf(slot).push("own");
  copy[0] = "first";
  return [copy, slot.tags];
}

export function case_destructured_object(): string {
  const list = slots();
  const { count, tags } = at(list, 1);
  tags.push(`${count}`);
  at(list, 1).count = 50;
  tags.push(`${count}`);
  return `${list[1]!.count} ${list[1]!.tags.join("")}`;
}

// The function is called once for the pattern.
export function case_call_runs_once(): string {
  const list = slots();
  let calls: i32 = 0;
  const next = (): i32 => calls++;
  const { name, count } = at(list, next());
  const copy: Slot = { ...at(list, next()) };
  return `${name}${count}${copy.name}${copy.count} ${calls}`;
}

interface Point {
  x: i32;
  y: i32;
}

const lineOf = (lines: [Point, Point][], index: i32): [Point, Point] => lines[index]!;

export function case_destructured_tuple(): i32[] {
  const lines: [Point, Point][] = [[{ x: 1, y: 1 }, { x: 2, y: 2 }]];
  const [from, to] = lineOf(lines, 0);
  from.x = 10;
  to.y = 20;
  return [lines[0]![0].x, lines[0]![1].y];
}

interface Grid {
  rows: Slot[][];
}

const rowOf = (grid: Grid, y: i32): Slot[] => grid.rows[y]!;

export function case_destructured_array(): i32[] {
  const grid: Grid = { rows: [slots(), []] };
  const [first] = rowOf(grid, 0);
  const [missing] = rowOf(grid, 1);
  if (first !== undefined) first.count = 9;
  if (missing !== undefined) missing.count = 8;
  return grid.rows.flatMap((row) => row.map((slot) => slot.count));
}

export function case_destructuring_assignment(): string {
  const list = slots();
  let name = "";
  let count: i32 = 0;
  ({ name, count } = at(list, 1));
  at(list, 1).name = "renamed";
  return `${name}${count} ${list[1]!.name}`;
}

export function case_destructured_parameter(): i32 {
  const mark = ({ count, tags }: Slot, tag: string): i32 => {
    tags.push(tag);
    return count * tags.length;
  };
  const list = slots();
  mark(at(list, 1), "x");
  return mark(at(list, 1), "y") * 10 + list[1]!.tags.length;
}
