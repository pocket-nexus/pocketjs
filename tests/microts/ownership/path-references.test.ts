// References that are declared without a value and bound once on each path, in programs the
// verifiers accept and in ones they refuse. The interpreter runs the accepted ones, and
// stops in the refused ones on the path that breaks the rule.

import { describe, expect, test } from "bun:test";
import { Interpreter } from "../../../microts/compiler/mir/interp.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { verifyOwned } from "../../../microts/compiler/mir/verify-owned.ts";
import { parse, type Parsed } from "../passes/kit.ts";
import { ownedProgram } from "./owned-kit.ts";
import { bugOf } from "../interp/run.ts";
import { fnNamed } from "../mir/verify-kit.ts";

const ITEM = (name: string) => `make struct Item { name = "${name}", n = 1i32 }`;

/** A function `f(pick)` that returns the name it has looked at. Its locals start at _1. */
function picks(...lines: readonly string[]): string {
  return `fn @f(_0: bool) -> str role=function {\n${lines.join("\n")}\n}`;
}

const rules = ({ program, types }: Parsed): readonly string[] => {
  const issues = verifyMir(program, types);
  return [...new Set((issues.length > 0 ? issues : verifyOwned(program, types)).map(({ rule }) => rule))];
};

function call({ program, types }: Parsed, pick: boolean): string {
  const interpreter = new Interpreter(program, types, { log: () => {}, random: () => 0, now: () => 0 });
  const { id, ret } = fnNamed(program, "f");
  return interpreter.text({ value: interpreter.call(id, [interpreter.parse(String(pick), types.bool)]), ty: ret });
}

interface Accepted {
  readonly name: string;
  readonly text: string;
  /** The results for true and false. */
  readonly returns: readonly [string, string];
}

const ACCEPTED: readonly Accepted[] = [
  {
    name: "a place on each path",
    text: picks(`let _1: Item = ${ITEM("a")}`, `let _2: Item = ${ITEM("b")}`, "let _3: &Item", "if copy _0 {", "_3 = ref _1", "} else {", "_3 = ref _2", "}", "let _4: str = rt text.format(&_3.name) : str", "return move _4"),
    returns: ['"a"', '"b"'],
  },
  {
    name: "a path that leaves binds nothing",
    text: picks(`let _1: Item = ${ITEM("a")}`, "let _2: &str", "if copy _0 {", "_2 = ref _1.name", "} else {", 'return "none"', "}", "let _3: str = rt text.format(&_2) : str", "return move _3"),
    returns: ['"a"', '"none"'],
  },
  {
    name: "the path that does not reach the use binds nothing",
    text: picks(`let _1: Item = ${ITEM("a")}`, "let _2: &str", 'let mut _3: str = "none"', "if copy _0 {", "_2 = ref _1.name", "_3 = rt text.format(&_2) : str", "}", "return move _3"),
    returns: ['"a"', '"none"'],
  },
  {
    name: "the source of one path changes while the reference names the other one",
    text: picks(
      `let mut _1: Item = ${ITEM("a")}`, `let mut _2: Item = ${ITEM("b")}`, "let _3: &Item",
      "if copy _0 {", "_3 = ref _1", '_2.name = "c"', "} else {", "_3 = ref _2", "eval call @use(move _1)", "}",
      "let _4: str = rt text.format(&_3.name) : str", '_2.name = "d"', "return move _4",
    ),
    returns: ['"a"', '"b"'],
  },
  {
    name: "the sources change before the binding and after the last use",
    text: picks(`let mut _1: Item = ${ITEM("a")}`, "let _2: &Item", '_1.name = "b"', "if copy _0 {", "_2 = ref _1", "} else {", '_1.name = "c"', "_2 = ref _1", "}", "let _3: str = rt text.format(&_2.name) : str", "eval call @use(move _1)", "return move _3"),
    returns: ['"b"', '"c"'],
  },
  {
    name: "a binding in each turn for a declaration in the loop",
    text: picks(
      `let _1: Item = ${ITEM("a")}`, `let _2: Item = ${ITEM("b")}`, 'let mut _3: str = ""',
      "for 'l0 _4: i32 in range(0i32, 2i32) {", "let _5: &str", "let _6: bool = eq copy _4, 0i32", "if copy _6 {", "_5 = ref _1.name", "} else {", "_5 = ref _2.name", "}", "eval rt text.append(&mut _3, &_5) : unit", "}",
      "return move _3",
    ),
    returns: ['"ab"', '"ab"'],
  },
  {
    name: "a reference to what another one names, and a value of a path beside it",
    text: picks(
      "let _1: [Item] = array<Item>[]", `let _2: Item = ${ITEM("b")}`, "let _3: str", "let _4: &str",
      "if copy _0 {", '_3 = "made"', "_4 = ref _3", "} else {", "let _5: &Item = ref _2", "_4 = ref _5.name", "}",
      "let _6: &str = ref _4", "let _7: str = rt text.format(&_6, &_4) : str", "return move _7",
    ),
    returns: ['"mademade"', '"bb"'],
  },
];

interface Refused {
  readonly name: string;
  readonly text: string;
  readonly rule: string;
  /** The argument that leads to the violation, and a part of what the interpreter says. Null for what shows in no run: the interpreter keeps the storage of a scope until the function returns. */
  readonly stops: readonly [pick: boolean, says: string] | null;
}

const A = `let mut _1: Item = ${ITEM("a")}`;
const B = `let mut _2: Item = ${ITEM("b")}`;
const SHOW = ["let _4: str = rt text.format(&_3.name) : str", "return move _4"];
const EACH = ["if copy _0 {", "_3 = ref _1", "} else {", "_3 = ref _2", "}"];

const REFUSED: readonly Refused[] = [
  { name: "a path without a binding", text: picks(A, "let _2: &Item", "if copy _0 {", "_2 = ref _1", "}", "let _3: str = rt text.format(&_2.name) : str", "return move _3"), rule: "uninitialized-local", stops: [false, "_2 is used before"] },
  { name: "two bindings on one path", text: picks(A, B, "let _3: &Item", "if copy _0 {", "_3 = ref _1", "}", "_3 = ref _2", ...SHOW), rule: "ref-bound-once", stops: [true, "is bound twice"] },
  {
    name: "a binding in each turn for a declaration outside the loop",
    text: picks(A, "let _2: &Item", "for 'l0 _3: i32 in range(0i32, 2i32) {", "_2 = ref _1", "}", 'return "x"'),
    rule: "ref-bound-once",
    stops: [true, "is bound twice"],
  },
  { name: "a source that is written while the reference is in use", text: picks(A, B, "let _3: &Item", ...EACH, '_2.name = "c"', ...SHOW), rule: "owned-live-reference", stops: [false, "ended with the write of _2.name"] },
  { name: "a source that moves while the reference is in use", text: picks(A, B, "let _3: &Item", ...EACH, "eval call @use(move _1)", ...SHOW), rule: "owned-live-reference", stops: [true, "ended with the move of _1"] },
  { name: "a source that is lent for writing while the reference is in use", text: picks(A, B, "let _3: &Item", ...EACH, "eval call @change(&mut _2)", ...SHOW), rule: "owned-live-reference", stops: [false, "ended with the mutable borrow of _2"] },
  {
    name: "a source that goes out of scope before the use",
    text: picks(A, "let _3: &Item", "if copy _0 {", "_3 = ref _1", "} else {", `let _2: Item = ${ITEM("b")}`, "_3 = ref _2", "}", ...SHOW),
    rule: "owned-outlives",
    stops: null,
  },
  {
    name: "a source that goes out of scope before the use of a reference derived from it",
    text: picks(A, "let _3: &Item", "if copy _0 {", "_3 = ref _1", "} else {", `let _2: Item = ${ITEM("b")}`, "let _5: &Item = ref _2", "_3 = ref _5", "}", "let _6: &str = ref _3.name", "let _4: str = rt text.format(&_6) : str", "return move _4"),
    rule: "owned-outlives",
    stops: null,
  },
];

describe("references that are bound once on each path", () => {
  test.each(ACCEPTED.map((each) => [each.name, each] as const))("%s", (_, { text, returns }) => {
    const parsed = ownedProgram(text);
    expect(rules(parsed)).toEqual([]);
    expect([call(parsed, true), call(parsed, false)]).toEqual([...returns]);
    const printed = printProgram(parsed.program, parsed.types);
    const again = parse(printed);
    expect(printProgram(again.program, again.types)).toBe(printed);
  });

  test.each(REFUSED.map((each) => [each.name, each] as const))("refused: %s", (_, { text, rule, stops }) => {
    const parsed = ownedProgram(text);
    expect(rules(parsed)).toEqual([rule]);
    if (stops !== null) expect(bugOf(() => call(parsed, stops[0]))).toContain(stops[1]);
  });
});
