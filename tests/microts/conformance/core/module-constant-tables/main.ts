// Tables of a module that nothing writes: every kind of value inside another.
import { type Cap, type f64, type u8, i32 } from "@pocketjs/framework/solid/std";

type Kind = "wall" | "door";

enum Dir { Up, Down }

interface Cell {
  kind: Kind;
  cost: f64 | null;
  dir: Dir;
  open: boolean;
  next?: [i32, i32];
  tags: readonly string[];
  inner: { deep: { n: i32 } };
}

const CELLS: readonly Cell[] = [
  { kind: "wall", cost: null, dir: Dir.Down, open: false, tags: [], inner: { deep: { n: 1 } } },
  { kind: "door", cost: 1.5, dir: Dir.Up, open: true, next: [3, 4], tags: ["a", "b"], inner: { deep: { n: 2 } } },
];

const GRID: readonly (readonly u8[])[] = [[1, 2], [3, 255]];
const PAIRS: readonly (readonly [string, i32])[] = [["one", 1], ["two", 2]];
const MAYBE: readonly (i32 | undefined)[] = [1, undefined, 3];
const NAMES: Readonly<Record<Kind, string>> = { wall: "Wall", door: "Door" };
const COSTS: Record<Kind, readonly f64[]> = { wall: [0.5], door: [] };
const SHORT: Cap<string, 8> = "abc";
const FLAGS = [true, false, true] as const;
const TREE = { left: { value: 1, leaf: true }, right: { value: 2, leaf: false } } as const;
const LINES = ["ab", "cd"] as const;
const EMPTY: readonly string[] = [];

export function case_cells(): Cell[] {
  return [...CELLS];
}

export function case_cell_parts(): string {
  return CELLS.map((c) => `${c.kind}${c.cost ?? -1}${c.dir}${c.open}${c.next?.[1] ?? 0}${c.tags.join("")}${c.inner.deep.n}`).join("/");
}

export function case_grid(): i32 {
  let s: i32 = 0;
  for (const row of GRID) for (const v of row) s += i32(v);
  return s;
}

export function case_pairs(): string {
  return PAIRS.map(([name, n]) => name.repeat(n)).join();
}

export function case_maybe(): i32 {
  return MAYBE.reduce<i32>((s, x) => s + (x ?? 10), 0);
}

export function case_by_key(): string {
  const show = (k: Kind): string => NAMES[k] + COSTS[k].length;
  return show("wall") + show("door");
}

export function case_short(): string {
  return SHORT + SHORT.length;
}

export function case_flags(): i32 {
  let n: i32 = 0;
  for (const f of FLAGS) if (f) n++;
  return n;
}

export function case_tree(): i32 {
  const side = (left: boolean) => (left ? TREE.left.value : TREE.right.value);
  return side(true) * 10 + side(false) + (TREE.left.leaf ? 100 : 0);
}

export function case_lines(): string {
  let s = "";
  for (const line of LINES) for (const c of line) s = c + s;
  return s;
}

export function case_empty(): i32 {
  return EMPTY.length + EMPTY.join().length;
}

export function case_copied_then_written(): i32 {
  const own = PAIRS.map(([name, n]): [string, i32] => [name, n]);
  own[0]![1] = 7;
  return own[0]![1] * 10 + PAIRS[0]![1];
}
