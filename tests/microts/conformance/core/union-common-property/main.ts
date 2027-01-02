// A property that several members of a union declare is used without a test of the tag.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

type Item =
  | { kind: "coin"; count: i32; at: Point; tags: string[] }
  | { kind: "gem"; level: i32; tags: string[]; at: Point; count: i32 };

const items = (): Item[] => [
  { kind: "coin", count: 1, at: { x: 1 }, tags: ["a"] },
  { kind: "gem", level: 3, tags: [], at: { x: 2 }, count: 5 },
];

export function case_read(): i32[] {
  return items().map((item) => item.count + item.at.x + item.tags.length);
}

export function case_write(): Item[] {
  const list = items();
  for (const item of list) {
    item.count += 10;
    item.at.x = item.count;
    item.tags.push("new");
  }
  return list;
}

export function case_name(): Item[] {
  const list = items();
  const at = list[1]!.at;
  at.x *= 4;
  list[0]!.at.x = at.x;
  return list;
}

export function case_argument(): Item[] {
  const move = (point: Point): void => {
    point.x -= 1;
  };
  const list = items();
  for (const item of list) move(item.at);
  return list;
}

export function case_returned_place(): Item[] {
  const where = (item: Item): Point => item.at;
  const list = items();
  where(list[1]!).x = 50;
  return list;
}

export function case_loop(): string {
  let text = "";
  for (const item of items()) for (const tag of item.tags) text += `${item.kind}:${tag};`;
  return text;
}

export function case_replace(): Item {
  const item = items()[0]!;
  item.at = { x: 30 };
  item.tags = ["b", "c"];
  return item;
}
