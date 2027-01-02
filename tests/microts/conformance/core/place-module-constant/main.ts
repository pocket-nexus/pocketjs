// A module constant names an object, or a part of one, that another module constant holds.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  n: i32;
}

const origin: Point = { n: 1 };
const sameOrigin = origin;

export function case_whole_object(): i32[] {
  sameOrigin.n = 4;
  const first = origin.n;
  origin.n = 5;
  return [first, sameOrigin.n];
}

const table: { rows: Point[] } = { rows: [{ n: 1 }, { n: 2 }] };
const firstRow = table.rows[0]!;

export function case_element(): i32[] {
  firstRow.n = 4;
  const seen = table.rows[0]!.n;
  table.rows[0]!.n = 6;
  const other = firstRow.n;
  firstRow.n += 1;
  table.rows[1]!.n = 9;
  let sum: i32 = 0;
  for (const row of table.rows) sum += row.n;
  return [seen, other, sum];
}

// An append keeps the position of the named element.
export function case_element_after_append(): i32 {
  table.rows.push({ n: 3 });
  firstRow.n = 40;
  return table.rows[0]!.n;
}

const outer: { part: { n: i32; list: i32[] } } = { part: { n: 1, list: [1] } };
const part = outer.part;
const list = part.list;

export function case_part_of_a_part(): i32[] {
  list.push(4);
  part.n = 3;
  return [outer.part.list.length, outer.part.n];
}

interface Entry {
  n: i32;
  get: () => i32;
}
type Choice = { kind: "a"; n: i32 } | { kind: "b"; s: i32 };

const registry: { choice: Choice; entries: Entry[]; pair: [i32[], i32[]]; extra?: { n: i32 } } = {
  choice: { kind: "a", n: 1 },
  entries: [{ n: 1, get: () => 7 }],
  pair: [[1], [2]],
  extra: { n: 3 },
};
registry.entries.push({ n: 2, get: () => 8 });
const second = registry.entries[1]!;
const right = registry.pair[1];
const choice = registry.choice;
const extra = registry.extra!;

const raise = (target: { n: i32 }): void => {
  target.n += 10;
};
const secondEntry = (): Entry => second;

export function case_argument(): i32 {
  raise(extra);
  return registry.extra!.n;
}

export function case_element_with_closure(): i32 {
  second.n += 1;
  return registry.entries[1]!.n * 100 + second.get();
}

export function case_tuple_element(): i32[] {
  right.push(5);
  for (const x of right) registry.pair[0].push(x);
  return [registry.pair[1].length, registry.pair[0].length];
}

export function case_union_member(): i32 {
  if (choice.kind === "a") choice.n = 9;
  return registry.choice.kind === "a" ? registry.choice.n : 0;
}

export function case_returned(): i32 {
  secondEntry().n = 77;
  return second.n;
}

export function case_removed_from_the_part(): i32[] {
  right.splice(0, 1);
  return [...registry.pair[1]];
}

// The constant keeps the object when the array loses it and neither is written.
const kept: Point[] = [{ n: 1 }];
const firstKept = kept[0]!;

export function case_removed(): i32[] {
  kept.shift();
  kept.push({ n: 8 });
  return [firstKept.n, kept[0]!.n];
}
