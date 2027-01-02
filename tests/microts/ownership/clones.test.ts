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
