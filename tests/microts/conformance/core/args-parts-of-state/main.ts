// A call gets a part of an object and writes another part of the same object, or of a variable of the module.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Item { n: i32; tags: string[] }

interface World {
  items: Item[];
  spare: Item[];
  total: i32;
  log: string[];
  grid: i32[][];
  focus: Item;
  pair: [Item, Item];
}

const item = (n: i32): Item => ({ n, tags: [] });
const make = (): World => ({ items: [item(1), item(2), item(3)], spare: [], total: 0, log: [], grid: [[1, 2], [3, 4]], focus: item(9), pair: [item(7), item(8)] });
const world: World = make();
const text = (w: World): string => `${w.items.map((i) => `${i.n}${i.tags.join("")}`).join()}|${w.spare.map((i) => i.n).join()}|${w.total}|${w.log.join()}|${w.focus.n}${w.focus.tags.join("")}`;
const addAll = (to: Item, from: readonly Item[]): void => { for (const f of from) to.n += f.n; };

const move = (from: Item[], to: Item[], i: i32): void => {
  const [x] = from.splice(i, 1);
  if (x !== undefined) to.push(x);
};

const join = (a: Item, b: Item): void => { a.n += b.n; b.tags.push(`+${a.n}`); };
const note = (w: World, tag: string): void => { w.log.push(tag); w.total++; };

const copyRow = (to: i32[], from: readonly i32[]): void => {
  for (let i: i32 = 0; i < from.length; i++) to[i] = from[i]! * 10;
};

const bump = (by: i32): i32 => {
  world.total += by;
  world.log.push(`b${by}`);
  return world.total;
};

export function case_two_fields(): string {
  const w = make();
  addAll(w.focus, w.items);
  move(w.items, w.spare, 1);
  move(w.items, w.spare, 9);
  return text(w);
}

export function case_two_elements(): string {
  const w = make();
  join(w.items[0]!, w.items[2]!);
  join(w.pair[0], w.pair[1]);
  return `${text(w)} ${w.pair[0].n} ${w.pair[1].tags.join()}`;
}

export function case_two_rows(): i32[][] {
  const w = make();
  copyRow(w.grid[0]!, w.grid[1]!);
  return w.grid;
}

export function case_rows_by_variable(): i32[][] {
  const w = make();
  for (let i: i32 = 1; i < w.grid.length; i++) copyRow(w.grid[i]!, w.grid[i - 1]!);
  return w.grid;
}

export function case_scalar_part_and_whole(): string {
  const w = make();
  const say = (v: World, n: i32, s: string): void => { v.total += n; v.log.push(s); };
  say(w, w.items[1]!.n, `${w.focus.n}`);
  say(w, w.total, w.log[0]!);
  return text(w);
}

export function case_part_returned(): i32 {
  const w = make();
  const pick = (v: World, i: i32): Item => v.items[i]!;
  pick(w, 1).n += pick(w, 2).n;
  w.focus.n = pick(w, 0).n;
  return w.items[1]!.n * 10 + w.focus.n;
}

export function case_module_beside_argument(): string {
  world.total = 0;
  world.log.length = 0;
  const add = (i: Item): void => { i.n += bump(1); };
  for (const i of world.items) add(i);
  note(world, "x");
  world.items[0]!.n = bump(5);
  return text(world);
}

export function case_module_argument_and_result(): i32 {
  world.total = 1;
  world.focus.n = bump(2) + world.total;
  return world.focus.n;
}

export function case_value_depends_on_target(): i32[] {
  const xs: i32[] = [1, 2, 3];
  const next = (ys: i32[]): i32 => { ys.push(ys.length); return ys.length; };
  xs[0] = next(xs);
  xs[1]! += next(xs);
  return xs;
}

export function case_nested_calls(): string {
  const w = make();
  const take = (v: World): Item => { v.total++; return v.items.pop() ?? item(0); };
  join(take(w), w.focus);
  w.spare.push(take(w), take(w), take(w));
  return text(w);
}

export function case_optional_part(): string {
  const w = make();
  const mark = (to: Item | undefined, from: readonly Item[]): void => { if (to) to.n = from.length; };
  mark(w.focus, w.items);
  mark(w.spare[0], w.items);
  mark(w.items[0], w.spare);
  return text(w);
}

export function case_callback_over_part(): string {
  const w = make();
  w.items.forEach((i) => { w.total += i.n; i.tags.push(`${w.total}`); });
  w.spare = w.items.map((i) => item(i.n * 2));
  return text(w);
}

export function case_sorted_by_other_part(): string {
  const w = make();
  const rank = [5, 1, 3];
  w.items.sort((a, b) => (rank[a.n - 1] ?? 0) - (rank[b.n - 1] ?? 0));
  return text(w);
}
