// Each rule of the phase "owned" with a program that keeps to it and a smallest one that
// breaks it.

import { describe, expect, test } from "bun:test";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { assertOwned, OWNED_RULES, type OwnedRule, verifyOwned } from "../../../microts/compiler/mir/verify-owned.ts";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { assert } from "../../../microts/compiler/support/assert.ts";
import { parse, type Parsed } from "../passes/kit.ts";
import { MAIN as M } from "./state.ts";

interface RuleCase {
  readonly rule: OwnedRule;
  readonly name: string;
  readonly valid: string;
  readonly invalid: string;
  /** A part of the message. */
  readonly says: string;
}

const HEADER = `mir phase=owned dialect=solid
struct Item { name: str, n: i32 }
cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  cells items, current, pick
  setup @main.setup
  dispose @main.dispose
}
cell items: [Item] unit main kind plain
cell current: Item unit main kind plain
cell pick: Item? unit main kind plain
entry init=@init
fn @init() -> unit role=entry {}
fn @main.setup() -> unitref<main> role=unit-setup {
  trap unreachable
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}
fn @use(_0: Item) -> unit role=function {}
fn @look(_0: &Item) -> unit role=function {}
fn @change(_0: &mut Item) -> unit role=function {}
fn @both(_0: &mut Item, _1: &Item) -> unit role=function {}
fn @two(_0: &mut str, _1: &mut i32) -> unit role=function {}
fn @touch(_0: str) -> unit role=function {
  ${M}.cell(current).name = move _0
}`;

const f = (params: string, ...lines: readonly string[]) => `fn @f(${params}) -> unit role=function {\n${lines.join("\n")}\n}`;

const RULES: readonly RuleCase[] = [
  {
    rule: "owned-mode",
    name: "a value that is no bitwise copy moves",
    valid: f("_0: Item", "eval call @use(move _0)"),
    invalid: f("_0: Item", "eval call @use(copy _0)"),
    says: "has the mode copy, not move",
  },
  {
    rule: "owned-mode",
    name: "a bitwise copy does not move",
    valid: f("_0: i32", "let _1: i32 = copy _0"),
    invalid: f("_0: i32", "let _1: i32 = move _0"),
    says: "has the mode move, not copy",
  },
  {
    rule: "owned-mode",
    name: "a reference for writing is exclusive",
    valid: f("mut _0: Item", "eval call @change(&mut _0)"),
    invalid: f("mut _0: Item", "eval call @change(&_0)"),
    says: "a use that writes has the mode borrow",
  },
  {
    rule: "owned-move-source",
    name: "no value moves out of an element",
    valid: f("_0: (Item, i32)", "let _1: Item = move _0.0"),
    invalid: f("_0: [Item]", "let _1: Item = move _0[0i32]"),
    says: "moves out of an element",
  },
  {
    rule: "owned-move-source",
    name: "no value moves out of a cell",
    valid: f("", `let _0: Item = take ${M}.cell(current)`),
    invalid: f("", `let _0: Item = move ${M}.cell(current)`),
    says: "storage that has to keep it",
  },
  {
    rule: "owned-use-after-move",
    name: "a value that has moved is gone",
    valid: f("mut _0: Item", "eval call @use(move _0)", '_0 = make struct Item { name = "x", n = 1i32 }', "eval call @look(&_0)"),
    invalid: f("mut _0: Item", "eval call @use(move _0)", "eval call @look(&_0)"),
    says: "uses a value that has moved",
  },
  {
    rule: "owned-use-after-move",
    name: "the next turn of a loop comes after the move",
    valid: f("_0: Item, _1: bool", "loop 'l0 {", "eval call @use(move _0)", "break 'l0", "}"),
    invalid: f("_0: Item, _1: bool", "loop 'l0 {", "eval call @use(move _0)", "if copy _1 {", "break 'l0", "}", "}"),
    says: "uses a value that has moved",
  },
  {
    rule: "owned-use-after-move",
    name: "a part is stored in a whole value",
    valid: f("mut _0: Item", "let _1: str = move _0.name", '_0.name = "x"', "eval call @use(move _0)"),
    invalid: f("mut _0: Item", "eval call @use(move _0)", '_0.name = "x"'),
    says: "a part is stored in a value that has moved",
  },
  {
    rule: "owned-live-reference",
    name: "nothing writes what a reference in use names",
    valid: f("mut _0: Item", "let _1: &Item = ref _0", "eval call @look(&_1)", "_0.n = 1i32"),
    invalid: f("mut _0: Item", "let _1: &Item = ref _0", "_0.n = 1i32", "eval call @look(&_1)"),
    says: "the reference _1 is in use and borrows what the statement takes for itself",
  },
  {
    rule: "owned-live-reference",
    name: "nothing reads what an exclusive reference in use names",
    valid: f("mut _0: Item", "let _1: &mut i32 = ref mut _0.n", "let _2: &str = ref _0.name", "_1 = 1i32"),
    invalid: f("mut _0: Item", "let _1: &mut i32 = ref mut _0.n", "let _2: i32 = copy _0.n", "_1 = copy _2"),
    says: "the reference _1 is in use and borrows what the statement reads",
  },
  {
    rule: "owned-live-reference",
    name: "the elements of a growable array are borrowed together",
    valid: f("mut _0: [Item]", "let _1: &Item = ref _0[0i32]", "eval call @look(&_1)", "_0[1i32].n = 1i32"),
    invalid: f("mut _0: [Item]", "let _1: &Item = ref _0[0i32]", "_0[1i32].n = 1i32", "eval call @look(&_1)"),
    says: "takes for itself",
  },
  {
    rule: "owned-live-reference",
    name: "a callee gets a capability no reference borrows from",
    valid: f("", `let _0: &Item = ref ${M}.cell(items)[0i32]`, "eval call @look(&_0)", 'eval call @touch("x")'),
    invalid: f("", `let _0: &Item = ref ${M}.cell(items)[0i32]`, 'eval call @touch("x")', "eval call @look(&_0)"),
    says: "borrows from a capability the statement hands over",
  },
  {
    rule: "owned-operands",
    name: "two operands are apart when one is exclusive",
    valid: f("mut _0: Item", "eval call @two(&mut _0.name, &mut _0.n)"),
    invalid: f("mut _0: Item", "eval call @both(&mut _0, &_0)"),
    says: "two operands are references to overlapping places",
  },
  {
    rule: "owned-operands",
    name: "no operand is in a capability the callee writes",
    valid: f("", `let _0: str = clone[borrowed-source](&${M}.cell(items)[0i32].name)`, "eval call @touch(move _0)"),
    invalid: f("", `eval call @item.change(&mut ${M}.cell(current))`),
    says: "an operand is in a capability the statement hands over",
  },
  {
    rule: "owned-operands",
    name: "a local that selects the target is not lent for writing",
    valid: f("mut _0: i32, mut _1: [str], mut _2: str", "let _3: i32 = copy _0", "_1[copy _3] = call @step(&mut _0)"),
    invalid: f("mut _0: i32, mut _1: [str], mut _2: str", "_1[copy _0] = call @step(&mut _0)"),
    says: "an operand reads what another one borrows for writing",
  },
  {
    rule: "owned-clone-reason",
    name: "live-after-consume: the source is read again",
    valid: f("_0: Item", "let _1: Item = clone[live-after-consume](&_0)", "eval call @use(move _1)", "eval call @use(move _0)"),
    invalid: f("_0: Item", "let _1: Item = clone[live-after-consume](&_0)", "eval call @use(move _1)"),
    says: "nothing reads the source again",
  },
  {
    rule: "owned-clone-reason",
    name: "borrowed-source: the source stays in storage of another owner",
    valid: f("_0: &Item", "let _1: Item = clone[borrowed-source](&_0)"),
    invalid: f("_0: Item", "let _1: Item = clone[borrowed-source](&_0)"),
    says: "a local that owns its value",
  },
  {
    rule: "owned-clone-reason",
    name: "loop-carried: a later turn reads the source",
    valid: f("_0: Item", "for 'l0 _1: i32 in range(0i32, 2i32) {", "let _2: Item = clone[loop-carried](&_0)", "}"),
    invalid: f("_0: Item", "let _1: Item = clone[loop-carried](&_0)", "eval call @use(move _0)"),
    says: "no loop runs between the declaration of the source and the copy",
  },
  {
    rule: "owned-clone-reason",
    name: "call-overlap: one statement uses the copy and writes the source",
    valid: f("mut _0: Item", "let _1: Item = clone[call-overlap](&_0)", "eval call @both(&mut _0, &_1)"),
    invalid: f("mut _0: Item", "let _1: Item = clone[call-overlap](&_0)", "eval call @look(&_1)", "eval call @change(&mut _0)"),
    says: "no statement uses the copy and takes the source for itself",
  },
  {
    rule: "owned-clone-reason",
    name: "collect-from-borrow: the source is an element of a loop",
    valid: f("_0: [Item]", "for 'l0 _1: &Item in each &_0 {", "let _2: str = clone[collect-from-borrow](&_1.name)", "}"),
    invalid: f("_0: [Item]", "let _1: str = clone[collect-from-borrow](&_0[0i32].name)"),
    says: "no element of an array a loop borrows",
  },
  {
    rule: "owned-clone-reason",
    name: "cell-snapshot: the cell is written while the copy is in use",
    valid: f("", `let _0: Item = clone[cell-snapshot](&${M}.cell(current))`, 'eval call @touch("x")', "eval call @look(&_0)"),
    invalid: f("", `let _0: Item = clone[cell-snapshot](&${M}.cell(current))`, "eval call @look(&_0)", 'eval call @touch("x")'),
    says: "the cell is not written while the copy is in use",
  },
  {
    rule: "owned-downcast",
    name: "a pattern binds a payload",
    valid: f("_0: Item?", "unwrap some (_1: &Item) = _0 else trap assert-present", "eval call @look(&_1)"),
    invalid: f("_0: Item?", "eval call @look(&_0?)"),
    says: "a payload that no pattern has bound",
  },
  {
    rule: "owned-returned-reference",
    name: "the reference is below the parameter the function names",
    valid: "fn @f(_0: &Item, _1: &Item) -> str role=function retref=param(_0) {\n  return &_0.name\n}",
    invalid: "fn @f(_0: &Item, _1: &Item) -> str role=function retref=param(_0) {\n  return &_1.name\n}",
    says: "not below the place the function names",
  },
  {
    rule: "owned-returned-reference",
    name: "the reference comes from shared ones alone",
    valid: "fn @f(_0: &Item) -> str role=function retref=param(_0) {\n  let _1: &Item = ref _0\n  return &_1.name\n}",
    invalid: "fn @f(_0: &Item) -> str role=function retref=param(_0) {\n  let _1: &mut Item = ref mut _0\n  return &_1.name\n}",
    says: "made from an exclusive one",
  },
];

/** Functions some of the cases call besides those of the header. */
const MORE = `fn @item.change(_0: &mut Item) -> unit role=function {
  ${M}.cell(items)[0i32].n = 1i32
}
fn @step(_0: &mut i32) -> str role=function {
  _0 = 1i32
  return "x"
}`;

function program(text: string): Parsed {
  const parsed = parse(`${HEADER}\n${MORE}\n${text}`);
  computeEffects(parsed.program);
  return parsed;
}

describe("the rules of the phase owned", () => {
  test("every rule has a case", () => {
    expect([...new Set(RULES.map(({ rule }) => rule as string))].sort()).toEqual(Object.keys(OWNED_RULES).sort());
  });

  test.each(RULES.map((each) => [each.rule, each.name, each] as const))("%s: %s", (rule, _, { valid, invalid, says }) => {
    const kept = program(valid);
    expect(verifyMir(kept.program, kept.types)).toEqual([]);
    expect(verifyOwned(kept.program, kept.types)).toEqual([]);
    const broken = program(invalid);
    const issues = verifyOwned(broken.program, broken.types);
    expect([...new Set(issues.map((issue) => issue.rule))]).toEqual([rule]);
    const [first] = issues;
    assert(first !== undefined, "the program breaks the rule");
    expect(first.message).toContain(says);
    expect(broken.program.fns.get(first.fn).name).toBe("f");
  });

  test("a row item is stored with its own reason alone", () => {
    const { program: p, types } = program(f("_0: &Item", `${M}.cell(current) = clone[row-item](&_0)`));
    expect(verifyOwned(p, types).map(({ message }) => message)).toEqual(["a copy for the reason row-item, but the copy is not stored as the item of a row"]);
  });

  test("assertOwned names the pass, the rule and the statement", () => {
    const { program: p, types } = program(f("_0: Item", "eval call @use(move _0)", "eval call @look(&_0)"));
    expect(() => assertOwned(p, types, "some pass")).toThrow(/after "some pass":\n {2}\[owned-use-after-move\] in "f"[^]*call @look\(&_0\)/);
  });

  test("another phase has no ownership", () => {
    const { program: p, types } = program("");
    p.phase = "repr-selected";
    expect(() => verifyOwned(p, types)).toThrow("not repr-selected");
  });
});
