// The exact copies of values that are no bitwise copies, in programs from source to owned
// MIR. A rule of the pass that gets weaker, or a lowering that reads a value once more than
// it has to, shows here as a copy more.

import { expect, test } from "bun:test";
import { compile } from "../../../microts/compiler/driver/compile.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { reported } from "../driver/fixtures.ts";
import { VIRTUAL } from "../syntax/fixtures.ts";

const base = nodeSourceHost();

/** The lines of the dump, "function: type, reason", without their positions. */
function clonesOf(text: string): readonly string[] {
  const entry = `${VIRTUAL}/main.ts`;
  const { result, session } = compile({
    entry,
    host: memorySourceHost({ [entry]: `import type { i32 } from "@pocketjs/framework/solid/std";\n${text}` }, { base }),
    options: { verify: true, emit: ["clones"], stopAfter: "simplify-owned" },
  });
  expect(reported(session)).toEqual([]);
  const lines = (result.dumps.get("clones") ?? "").trimEnd().split("\n");
  return lines.slice(0, -1).map((line) => line.slice(line.indexOf(" ") + 1));
}

interface Program {
  readonly name: string;
  readonly text: string;
  readonly clones: readonly string[];
}

const PROGRAMS: readonly Program[] = [
  {
    name: "state that is all bitwise copies",
    text: `interface Point { x: i32; y: i32 }
let at: Point = { x: 1, y: 2 };
let last: Point | null = null;
const path: Point[] = [];
export function step(dx: i32): i32 {
  last = at;
  at = { x: at.x + dx, y: at.y };
  path.push(at);
  const first = path[0]!;
  return first.x + at.x + (last === null ? 0 : last.x);
}`,
    clones: [],
  },
  {
    name: "updates of aggregates in place",
    text: `interface Item { name: string; tags: string[]; n: i32 }
interface State { items: Item[]; label: string; best: Item | null }
const state: State = { items: [], label: "", best: null };
export function add(name: string): i32 {
  state.items.push({ name, tags: ["new"], n: 1 });
  state.label += "x";
  return state.items.length;
}
export function touch(): i32 {
  let sum: i32 = 0;
  for (const item of state.items) {
    item.n += 1;
    item.tags.push("t" + item.name);
    sum += item.n;
  }
  const first = state.items[0];
  if (first !== undefined) first.name = "first";
  if (state.best !== null) state.best.n += 1;
  return sum;
}`,
    clones: [],
  },
  {
    name: "values that are built and given away",
    text: `interface Item { name: string; tags: string[] }
function item(name: string): Item {
  const tags = [name + "!"];
  return { name, tags };
}
export function build(count: i32): Item[] {
  const out: Item[] = [];
  for (let i: i32 = 0; i < count; i++) out.push(item("n" + i));
  const upper = out.map((each) => ({ name: each.name.toUpperCase(), tags: [each.name + "?"] }));
  return upper;
}`,
    clones: [],
  },
  {
    name: "a part of the state that functions hand on and that is only read",
    text: `interface Item { name: string; n: i32 }
const items: Item[] = [{ name: "a", n: 1 }, { name: "b", n: 2 }];
function at(index: i32): Item { return items[index]!; }
function last(): Item { return at(items.length - 1); }
export function size(): i32 { return last().name.length + last().n; }`,
    clones: [],
  },
  {
    name: "a value each path chooses and that is only read",
    text: `interface Item { name: string; note: string | null }
const items: Item[] = [{ name: "a", note: "x" }];
const fallback: Item = { name: "none", note: null };
export function label(index: i32): string {
  const item = index < items.length ? items[index]! : fallback;
  const note = items[0]!.note ?? "no note";
  return item.name + ": " + note;
}`,
    clones: [],
  },
  {
    name: "a literal that has the fields of an object and the object itself",
    text: `interface Tree { key: i32; right?: Tree }
function insert(t: Tree | undefined): Tree {
  if (!t) return { key: 0 };
  return { ...t, right: t };
}
export function grow(key: i32): Tree { return insert({ key }); }`,
    clones: [],
  },
  {
    name: "a parameter that is written and returned, and the result takes the place of the argument",
    text: `interface Node { key: i32; left: Node | null; right: Node | null }
function insert(n: Node | null, key: i32): Node {
  if (n === null) return { key, left: null, right: null };
  if (key < n.key) n.left = insert(n.left, key);
  else n.right = insert(n.right, key);
  return n;
}
let root: Node | null = null;
export function put(key: i32): i32 { root = insert(root, key); return root.key; }`,
    clones: [],
  },
  {
    name: "an accumulator that each call gets and returns",
    text: `function fold<T>(n: i32, init: T, f: (acc: T, i: i32) => T): T {
  let acc = init;
  for (let i: i32 = 0; i < n; i++) acc = f(acc, i);
  return acc;
}
export function collect(): i32 { return fold<i32[]>(5, [], (acc, i) => { acc.push(i); return acc; }).length; }`,
    clones: [],
  },
  {
    // The callee appends to its text, and the state keeps the text it gave.
    name: "a parameter that is returned, and the argument stays in use",
    text: `const names: string[] = ["a"];
function longer(text: string, more: boolean): string { if (more) text += "!"; return text; }
export function both(): i32 {
  const name = names[0]!;
  const loud = longer(name, true);
  return name.length + loud.length + names[0]!.length;
}`,
    clones: ["both: str, borrowed-source"],
  },
  {
    name: "the best element so far",
    text: `interface Sale { region: string; amount: i32 }
const sales: Sale[] = [{ region: "n", amount: 1 }, { region: "s", amount: 2 }];
export function largest(): i32 {
  let best = sales[0]!;
  for (const s of sales) if (s.amount > best.amount) best = s;
  return best.amount;
}`,
    clones: [],
  },
  {
    // Each element is written between its last reading as an element and the use of the best one.
    name: "the best element so far, which outlives the one it came from",
    text: `const names: string[] = ["a", "b"];
export function replaceFirst(): string {
  let best = names[0]!;
  for (const name of names) if (name > best) best = name;
  names[0] = "z";
  names[1] = "z";
  return best;
}`,
    clones: ["replaceFirst: str, cell-snapshot", "replaceFirst: str, collect-from-borrow"],
  },
  {
    name: "a walk along a list",
    text: `interface Frame { value: i32; next: Frame | null }
let top: Frame | null = null;
export function push(value: i32): void { top = { value, next: top }; }
export function sum(): i32 {
  let n: i32 = 0;
  let at = top;
  while (at !== null) { n += at.value; at = at.next; }
  return n;
}`,
    clones: [],
  },
  {
    name: "a parameter that one path replaces and that is only read",
    text: `function total(values: readonly i32[], skip: boolean): i32 {
  if (skip) values = [];
  let n: i32 = 0;
  for (const v of values) n += v;
  return n;
}
const all: i32[] = [1, 2, 3];
export function totals(): i32 { return total(all, true) + total(all, false); }`,
    clones: [],
  },
  {
    name: "an element beside the object that holds its array",
    text: `interface Body { name: string; x: i32; rank: i32 }
class World {
  readonly bodies: Body[] = [{ name: "a", x: 1, rank: 0 }, { name: "b", x: 2, rank: 0 }];
  private place(b: Body): void { b.rank = this.bodies.length - b.x; }
  placeAll(): i32 {
    for (const b of this.bodies) this.place(b);
    return this.bodies[0]!.rank;
  }
}
export function place(): i32 { return new World().placeAll(); }`,
    clones: [],
  },
  {
    name: "an element that is written in a loop over another field of its array",
    text: `interface Unit { name: string; n: i32; weight: i32 }
const units: Unit[] = [{ name: "a", n: 1, weight: 10 }, { name: "b", n: 2, weight: 20 }];
function addWeights(unit: Unit, all: Unit[]): void { for (const other of all) unit.n += other.weight; }
export function weigh(): i32 { addWeights(units[0]!, units); return units[0]!.n; }`,
    clones: [],
  },
  {
    name: "two elements that change places",
    text: `interface Card { suit: string; rank: i32 }
const cards: Card[] = [{ suit: "a", rank: 1 }, { suit: "b", rank: 2 }];
const names: string[] = ["a", "b"];
function swap(xs: Card[], a: i32, b: i32): void { const held = xs[a]!; xs[a] = xs[b]!; xs[b] = held; }
function swapNames(xs: string[], a: i32, b: i32): void { const held = xs[a]!; xs[a] = xs[b]!; xs[b] = held; }
export function turn(a: i32, b: i32): i32 {
  swap(cards, a, b);
  swapNames(names, a, b);
  [names[a], names[b]] = [names[b]!, names[a]!];
  return cards[0]!.rank + names[0]!.length;
}`,
    clones: [],
  },
  {
    name: "a string that is read from a slot and replaced there",
    text: `class Ring {
  readonly slots: string[] = ["a", "b"];
  head: i32 = 0;
  take(): string {
    const s = this.slots[this.head]!;
    this.slots[this.head] = "";
    this.head = (this.head + 1) % this.slots.length;
    return s;
  }
}
const names: string[] = ["a", "b"];
function take(i: i32): string { const s = names[i]!; names[i] = ""; return s; }
export function run(): string { return take(0) + new Ring().take(); }`,
    clones: [],
  },
  {
    // The other slot can be the same one, and the callee moves the position.
    name: "a string that is read from a slot, and the slot that gets a value can be another one",
    text: `const names: string[] = ["a", "b"];
const at = { head: 0 as i32 };
function next(): void { at.head = (at.head + 1) % 2; }
export function put(i: i32, j: i32): string { const s = names[i]!; names[j] = ""; return s; }
export function step(): string { const s = names[at.head]!; next(); names[at.head] = ""; return s; }`,
    clones: ["put: str, cell-snapshot", "step: str, cell-snapshot"],
  },
  {
    name: "a list in which one record takes the place of another one",
    text: `interface Todo { title: string; tags: string[]; done: boolean }
let todos: Todo[] = [{ title: "a", tags: [], done: false }];
export function toggle(title: string): void { todos = todos.map((t) => (t.title === title ? { ...t, done: !t.done } : t)); }`,
    clones: [],
  },
  {
    // The list stays, so a later reader finds the record it had.
    name: "a list beside the one it was made from",
    text: `interface Todo { title: string; done: boolean }
const todos: Todo[] = [{ title: "a", done: false }];
export function toggled(title: string): Todo[] { return todos.map((t) => (t.title === title ? { ...t, done: !t.done } : t)); }`,
    clones: ["toggled: str, collect-from-borrow", "toggled: Todo, collect-from-borrow"],
  },
  {
    name: "a part of one of two places",
    text: `interface User { id: i32; name: string; roles: string[] }
const users: User[] = [{ id: 1, name: "ann", roles: ["a", "b"] }];
export function nameOf(id: i32): string { const u = users.find((x) => x.id === id) ?? users[0]!; return u.name; }`,
    clones: ["nameOf: str, borrowed-source"],
  },
  {
    name: "a name of a narrower type, and a function that takes one",
    text: `interface Named { name: string }
interface User { id: i32; name: string; tags: string[] }
const users: User[] = [{ id: 1, name: "ann", tags: ["a"] }];
function greet(who: Named): string { return "hi " + who.name; }
function nameOf(who: Named): string { return who.name; }
export function greetAll(): string { let s = ""; for (const u of users) s += greet(u); return s; }
export function count(): i32 { let n: i32 = 0; for (const u of users) { const v: Named = u; n += v.name.length; } return n; }
export function first(): string { const u = users[0]!; return nameOf(u); }`,
    // The name leaves the state once.
    clones: ["nameOf.parts: str, borrowed-source"],
  },
  {
    name: "a copy of a part that outlives a write of its source, and one that is kept",
    text: `interface Named { readonly name: string }
interface User { id: i32; name: string }
const users: User[] = [{ id: 1, name: "ann" }];
const kept: Named[] = [];
function keep(who: Named): void { kept.push(who); }
export function rename(to: string): string {
  const user = users[0]!;
  const before = { name: user.name, id: user.id };
  user.name += to;
  return before.name + before.id + user.name;
}
export function add(): void { keep({ name: users[0]!.name }); }`,
    clones: ["rename: str, borrowed-source", "add: str, borrowed-source"],
  },
  {
    name: "one value in two places",
    text: `export function pair(name: string): string[] {
  const text = name + "!";
  return [text, text];
}`,
    clones: ["pair: str, live-after-consume"],
  },
  {
    name: "a part of the state that leaves it, as the result and in another place",
    text: `interface Item { name: string }
const items: Item[] = [{ name: "a" }];
let label: string = "";
export function first(): string { return items[0]!.name; }
export function keep(): void { label = items[0]!.name; }
export function names(): string[] { return items.map((item) => item.name); }
export function shown(): string { return label; }`,
    clones: ["first: str, borrowed-source", "keep: str, borrowed-source", "names: str, collect-from-borrow", "shown: str, borrowed-source"],
  },
];

test.each(PROGRAMS.map((program) => [program.name, program] as const))("%s", (_, { text, clones }) => {
  expect(clonesOf(text)).toEqual([...clones]);
});
