// The notes for the identity check: where the lowering says which object the source has in
// its hands, and that a program lowered without them has no trace of them.

import { describe, expect, test } from "bun:test";
import { lowerToMir } from "../../../microts/compiler/lower/program.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { analyse } from "./kit.ts";

const PRELUDE = `
import { copy } from "@pocketjs/framework/solid/std";
interface Row { n: i32 }
interface Wide { n: i32; m: i32 }
const rows: Row[] = [{ n: 1 }, { n: 2 }];
function next(): i32 { rows.push({ n: 3 }); return rows.length; }
function sum(a: Row, b: i32): i32 { return a.n + b; }
`;

const isNoted = (line: string): boolean => /^note |@\d| makes /.test(line);

/** The lines of the printed program that have a note, a mark or what a value makes. */
function notes(source: string, asked = true): string[] {
  const input = analyse(PRELUDE + source);
  const text = printProgram(lowerToMir({ ...input, notes: asked }), input.types);
  return text.split("\n").map((line) => line.trim()).filter(isNoted);
}

interface NoteCase {
  readonly name: string;
  readonly source: string;
  readonly lines: readonly string[];
}

const HELD: readonly NoteCase[] = [
  {
    name: "an argument, across a later argument with an effect",
    source: "export function f(): i32 { return sum(rows[0]!, next()); }",
    lines: [
      "note @0 = cell(rows @ singleton<Main>, raw)[0i32]",
      "let _4: i32 = call @sum(read cell(rows @ singleton<Main>, raw)[0i32]@0, read _3)",
    ],
  },
  {
    name: "no argument when the others have no effect",
    source: "export function f(k: i32): i32 { return sum(rows[0]!, k + 1); }",
    lines: [],
  },
  {
    name: "a constant of the module that names a place",
    source: "const first = rows[0]!; export function f(): i32 { return first.n; }",
    lines: [
      "note shared @0 = cell(rows @ singleton<Main>, raw)[0i32]",
      "return read cell(rows @ singleton<Main>, raw)[0i32]@0.n",
    ],
  },
  {
    name: "the object whose place a function returns",
    source: "function at(i: i32): Row { return rows[i]!; } export function f(): i32 { at(0).n = 5; return at(1).n; }",
    lines: [
      "note @1 = cell(rows @ singleton<Main>, raw)[read _0]@0",
      "let _1:target: &mut Row = ref mut cell(rows @ singleton<Main>, raw)[read _0]@1",
      "note @2 = cell(rows @ singleton<Main>, raw)[read _2]@0",
      "return read cell(rows @ singleton<Main>, raw)[read _2]@2.n",
      "note shared @0 = cell(rows @ singleton<Main>, raw)[read _1]",
    ],
  },
  {
    name: "a name that can be absent",
    source: "export function f(i: i32): i32 { const r = rows[i]; next(); return r?.n ?? 0; }",
    lines: [
      "note @0 = cell(rows @ singleton<Main>, raw)[read _1]",
      "_7 = make some i32? { read cell(rows @ singleton<Main>, raw)[read _1]@0.n }",
    ],
  },
  {
    name: "no variable of a loop, which is a local",
    source: "export function f(): i32 { let s = 0; for (const r of rows) { r.n = 2; s += r.n; } return s; }",
    lines: [],
  },
  {
    name: "the object around the target of an assignment",
    source: "export function f(): void { rows[0]!.n = next(); }",
    lines: [
      "note @0 = cell(rows @ singleton<Main>, raw)[0i32]",
      "cell(rows @ singleton<Main>, raw)[0i32]@0.n = read _3",
    ],
  },
  {
    name: "the array a callback goes through",
    source: "export function f(): i32[] { return rows.map((r) => { next(); return r.n; }); }",
    lines: [
      "note @0 = cell(rows @ singleton<Main>, raw)",
      "let _2: i32 = rt seq.length(read cell(rows @ singleton<Main>, raw)@0) : i32",
      "let _4: i32 = rt seq.length(read cell(rows @ singleton<Main>, raw)@0) : i32",
      "let _6:r: &Row = ref cell(rows @ singleton<Main>, raw)@0[read _3]",
    ],
  },
];

const MADE: readonly NoteCase[] = [
  {
    name: "a spread, which makes an array of the same objects",
    source: "export function f(): i32 { const ys = [...rows]; ys.pop(); return rows.length; }",
    lines: [
      "_0 = read cell(rows @ singleton<Main>, raw) makes array",
    ],
  },
  {
    name: "copy, which makes the objects too",
    source: "export function f(): i32 { const y = copy(rows[0]!); y.n = 5; return y.n; }",
    lines: [
      "let _3: Row = read cell(rows @ singleton<Main>, raw)[0i32] makes deep",
    ],
  },
  {
    name: "a conversion to a type with fewer properties, which makes nothing",
    source: "function g(r: Row): i32 { return r.n; } export function f(): i32 { const w: Wide = { n: 1, m: 2 }; const k = g(w); return k + w.n; }",
    lines: [
      "note @0 = _1",
      "let _3: Row = read _2 makes same @0",
    ],
  },
];

function each(cases: readonly NoteCase[]): void {
  for (const { name, source, lines } of cases) {
    test(name, () => {
      expect(notes(source)).toEqual([...lines]);
      expect(notes(source, false)).toEqual([]);
    });
  }
}

describe("a note is written for", () => each(HELD));

describe("a value says what it makes:", () => each(MADE));
