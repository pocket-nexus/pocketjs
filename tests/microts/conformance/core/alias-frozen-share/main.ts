// An object has several names that are all read later. No object is written while it has two names.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Line {
  from: Point;
  to: Point;
}

interface Item {
  name: string;
  tags: string[];
}

export function case_two_fields(): i32[] {
  const corner: Point = { x: 3, y: 4 };
  const line: Line = { from: corner, to: corner };
  return [line.from.x, line.to.y, corner.x];
}

export function case_field_and_element(): i32[] {
  const corner: Point = { x: 3, y: 4 };
  const path: Point[] = [corner, { x: 0, y: 0 }];
  const line: Line = { from: path[1]!, to: corner };
  return [line.to.x, line.from.x, path[0]!.y, path[1]!.y, corner.y];
}

export function case_array_in_two_objects(): string[] {
  const tags: string[] = ["a", "b"];
  const first: Item = { name: "first", tags };
  const second: Item = { name: "second", tags };
  return [...first.tags, ...second.tags, ...tags];
}

export function case_written_before_it_is_shared(): i32[] {
  const corner: Point = { x: 0, y: 0 };
  corner.x = 5;
  corner.y += 2;
  const line: Line = { from: corner, to: { x: 1, y: 1 } };
  return [corner.x + line.from.x, corner.y + line.from.y];
}

const items = (): Item[] => [
  { name: "a", tags: [] },
  { name: "b", tags: ["x", "y"] },
  { name: "c", tags: ["z"] },
];

export function case_longest_so_far(): string {
  const list = items();
  let longest = list[0]!;
  for (const item of list) if (item.tags.length > longest.tags.length) longest = item;
  return `${longest.name} ${list.map((item) => item.name).join("")} ${longest.tags.join("")}`;
}

export function case_last_match(): string {
  const list = items();
  let match: Item | undefined = undefined;
  for (const item of list) if (item.tags.length > 0) match = item;
  const name = match === undefined ? "none" : nameOf(match);
  return `${name} ${list[2]!.name}`;
}

const nameOf = (item: Item): string => item.name;

export function case_chosen_by_a_condition(): string[] {
  const list = items();
  const pick = (index: i32): string => {
    const chosen = index > 0 ? list[index]! : list[0]!;
    return `${chosen.name}${list[index]!.tags.length}`;
  };
  return [pick(0), pick(1), pick(2)];
}

const palette: readonly Point[] = [
  { x: 1, y: 2 },
  { x: 3, y: 4 },
];

export function case_element_of_a_module_constant(): i32[] {
  const line: Line = { from: palette[0]!, to: palette[1]! };
  const other: Line = { from: line.to, to: line.from };
  return [line.from.x, line.to.x, other.from.y, other.to.y, palette[1]!.x];
}
