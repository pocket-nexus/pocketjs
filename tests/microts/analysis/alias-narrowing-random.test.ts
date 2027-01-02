// Narrowings against JavaScript. Random functions test the properties of an object, call
// functions that can assign them, and use them at the type the test gave. A function that
// finds a value of another type at such a use, for one of several arguments, has to be
// rejected. This file lowers eight modules of forty functions each.

import { expect, test } from "bun:test";
import { lowerSource } from "../frontend/lower/kit.ts";
import { analyseLowered } from "./alias-kit.ts";

const FUNCTIONS = 40;

const PRELUDE = `type S = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 } | { kind: "dot" };
interface O { s: S; n?: i32; p?: { s: S; n?: i32 }; list: S[]; c: i32 }
let g: S = { kind: "dot" }; let m: i32 | undefined = undefined;
function circle(o: O): void { o.s = { kind: "circle", r: o.c }; }
function square(o: O): void { o.s = { kind: "square", side: 2 }; }
function absent(o: O): void { o.n = undefined; }
function present(o: O): void { o.n = o.c; }
function cut(o: O): void { o.p = undefined; }
function inner(o: O): void { if (o.p !== undefined) { o.p.s = { kind: "dot" }; o.p.n = undefined; } }
function give(o: O): void { o.p = { s: { kind: "circle", r: 4 }, n: 2 }; }
function count(o: O): void { o.c++; }
function sometimes(o: O): void { o.c++; if (o.c % 3 === 0) { square(o); absent(o); cut(o); } }
function grow(o: O): void { if (o.s.kind === "circle") o.s.r++; }
function append(o: O): void { o.list.push({ kind: "dot" }); }
function take(o: O): void { o.list.shift(); }
function put(o: O): void { o.list[0] = { kind: "circle", r: 6 }; }
function setG(o: O): void { g = { kind: "circle", r: o.c }; m = 1; }
function clearG(o: O): void { g = { kind: "dot" }; m = undefined; }
`;
const ACTIONS = ["circle", "square", "absent", "present", "cut", "inner", "give", "count", "sometimes", "grow", "append", "take", "put", "setG", "clearG"];

interface Place {
  readonly test: string;
  readonly use: string;
  /** An assignment after which the place still has the type. */
  readonly keep: string | null;
  readonly type: "S" | "i32 | undefined";
}

const PLACES: readonly Place[] = [
  { test: `o.s.kind === "circle"`, use: "o.s", keep: `o.s = { kind: "circle", r: 7 };`, type: "S" },
  { test: `o.n !== undefined`, use: "o.n", keep: "o.n = 8;", type: "i32 | undefined" },
  { test: `o.p !== undefined && o.p.s.kind === "circle"`, use: "o.p.s", keep: null, type: "S" },
  { test: `o.p !== undefined && o.p.n !== undefined`, use: "o.p.n", keep: "o.p.n = 5;", type: "i32 | undefined" },
  { test: `o.list[0] !== undefined && o.list[0].kind === "circle"`, use: "o.list[0]", keep: null, type: "S" },
  { test: `g.kind === "circle"`, use: "g", keep: `g = { kind: "circle", r: 9 };`, type: "S" },
  { test: `m !== undefined`, use: "m", keep: "m = 4;", type: "i32 | undefined" },
];

/** The same seed gives the same numbers (mulberry32). */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** The statements of one function. What the checker knows follows from where a statement is, so every use has its type. */
function statements(next: (below: number) => number, known: readonly Place[], depth: number): string {
  let counter = 0;
  const read = ({ use, type }: Place, name = use): string => `out.push(${type === "S" ? `${name}.r` : name});`;
  const one = (known: readonly Place[], depth: number, inCallback: boolean): string => {
    const choice = next(12);
    const place = known[next(Math.max(known.length, 1))];
    if (choice < 4) return `${ACTIONS[next(ACTIONS.length)]}(o);`;
    if (choice < 7 && place !== undefined) return read(place);
    if (choice === 7 && place !== undefined) {
      const name = `v${counter++}`;
      return `const ${name}: ${place.type} = ${place.use}; ${next(2) === 0 ? `${ACTIONS[next(ACTIONS.length)]}(o);` : ""} ${read(place, name)}`;
    }
    if (choice === 8 && place?.keep != null && !inCallback) return place.keep;
    if (depth === 0) return "count(o);";
    if (choice === 9) return `for (let i${counter++} = 0; i${counter - 1} < 2; i${counter - 1}++) { ${many(known, depth - 1, inCallback)} }`;
    // The code of a callback starts with the declared types.
    if (choice === 10) return `[1, 2].forEach(() => { ${many([], depth - 1, true)} });`;
    const tested = PLACES[next(PLACES.length)];
    if (tested === undefined) return "";
    return `if (${tested.test}) { ${many([...known.filter((other) => other !== tested), tested], depth - 1, inCallback)} }`;
  };
  const many = (known: readonly Place[], depth: number, inCallback: boolean): string => Array.from({ length: 2 + next(3) }, () => one(known, depth, inCallback)).join(" ");
  return many(known, depth, false);
}

const ARGUMENTS = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => () => ({
  s: bits & 1 ? { kind: "circle", r: 1 } : { kind: "square", side: 1 },
  ...(bits & 2 ? { n: 1, p: { s: { kind: "circle", r: 1 }, n: 1 } } : {}),
  list: bits & 4 ? [{ kind: "circle", r: 1 }, { kind: "square", side: 1 }] : [],
  c: bits,
}));

function goesWrong(run: (argument: unknown, state: number) => readonly unknown[]): boolean {
  return ARGUMENTS.some((argument, i) => {
    try {
      return run(argument(), i).includes(undefined);
    } catch (error) {
      if (error instanceof TypeError) return true;
      throw error;
    }
  });
}

test("a use that finds a value of another type is rejected", () => {
  const missed: string[] = [];
  const counts = { wrong: 0, accepted: 0 };
  for (let seed = 1; seed <= 8; seed++) {
    const first = PRELUDE.split("\n").length;
    const bodies = Array.from({ length: FUNCTIONS }, (_, i) => {
      const next = random(seed * 1000 + i);
      const [a, b] = [PLACES[next(PLACES.length)], PLACES[next(PLACES.length)]];
      if (a === undefined || b === undefined) throw new Error("no place");
      return `if (${a.test}) { ${statements(next, [a], 2)} if (${b.test}) { ${statements(next, a === b ? [a] : [a, b], 2)} } }`;
    });
    const source = PRELUDE + bodies.map((body, i) => `export function case${i}(o: O): i32[] { const out: i32[] = []; ${body} return out; }`).join("\n");
    const lowered = lowerSource(source);
    const result = analyseLowered(lowered);
    if (result === null) throw new Error(`module ${seed} is rejected before the alias analysis: ${lowered.diagnostics[0]?.message}`);
    const lines = new Set(result.diagnostics.map(({ primary }) => lowered.session.sources.lineColumn(primary).line));
    const script = new Bun.Transpiler({ loader: "ts" }).transformSync(source.replaceAll("export function", "function"));
    const names = bodies.map((_, i) => `case${i}`).join(", ");
    const load: unknown = new Function(`${script}\nreturn [${names}].map((f) => (o, i) => { if (i % 2) setG(o); else clearG(o); return f(o); });`);
    const functions = typeof load === "function" ? (load() as ((argument: unknown, state: number) => unknown[])[]) : [];
    functions.forEach((run, i) => {
      const isRejected = lines.has(first + i);
      const isWrong = goesWrong(run);
      if (isWrong) counts.wrong++;
      if (!isRejected) counts.accepted++;
      if (isWrong && !isRejected) missed.push(`module ${seed}, case${i}: ${bodies[i]}`);
    });
  }
  expect(missed.join("\n\n")).toBe("");
  expect(counts.wrong).toBeGreaterThan(60);
  expect(counts.accepted).toBeGreaterThan(60);
}, 60_000);
