// Parameters that are references and can be absent: what the pass makes where the output has
// them, and what the verifiers take in the phase "owned".

import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { assignOwnership } from "../../../microts/compiler/passes/ownership/index.ts";
import { simplify } from "../../../microts/compiler/passes/simplify.ts";
import { fileCheck, formatFailures } from "../../../microts/compiler/testing/filecheck.ts";
import { parse } from "../passes/kit.ts";
import { optionalCases } from "./cases-optional.ts";
import { copiesOf, directives, input, issuesOf, observe, owned } from "./kit.ts";
import { f, ownedProgram } from "./owned-kit.ts";
import { randomOptionalProgram } from "./random-optional.ts";
import { MAIN as M } from "./state.ts";

const ON = { optionalReferences: true };

const optionalParams = (program: MirProgram): number => [...program.fns].flatMap((fn) => [...fn.locals]).filter(({ optional }) => optional === true).length;

describe("the program after the pass", () => {
  test.each(optionalCases.map((each) => [each.name, each] as const))("%s", (_, { source, after, clones }) => {
    const before = observe(input(source));
    const result = owned(source, ON);
    const text = printProgram(result.program, result.types);
    const checked = fileCheck(directives(after), text);
    if (!checked.ok) throw new Error(formatFailures(checked));
    expect(issuesOf(result)).toEqual([]);
    expect(copiesOf(result.program)).toEqual([...clones]);
    expect(before).not.toBeNull();
    expect(before).not.toContain("trap");
    expect(observe(result)).toEqual(before);
    const again = parse(text);
    expect(printProgram(again.program, again.types)).toBe(text);
  });

  test("an output without them gets none", () => {
    expect(optionalCases.map(({ source }) => optionalParams(owned(source).program))).toEqual(optionalCases.map(() => 0));
  });
});

const PUT = "fn @put(_0: &mut ?Item?) -> unit role=function {}";
const SEE = "fn @see(_0: &?Item?) -> unit role=function {}";
const SEE_AND_TOUCH = `fn @see(_0: &?Item?) -> unit role=function {\n${M}.cell(current).n = 1i32\n}`;
const BESIDE = "fn @beside(_0: &mut ?Item?, _1: &Item) -> unit role=function {}";

/** A program that keeps to a rule and a smallest one that breaks it. */
const RULES: readonly { readonly name: string; readonly valid: string; readonly invalid: string; readonly says: string }[] = [
  {
    name: "a place of the payload is an argument, one of another type is not",
    valid: `${SEE}\n${f("_0: Item", "eval call @see(&_0)")}`,
    invalid: `${SEE}\n${f("_0: Item", "eval call @see(&_0.n)")}`,
    says: "call-type: the parameter 0",
  },
  {
    name: "the payload is used behind a test",
    valid: f("_0: &mut ?Item?", "match _0 exhaustive {", "some (_1: &mut Item) => {", "_1.n = 1i32", "}", "none => {", "}", "}"),
    invalid: f("_0: &mut ?Item?", "_0?.n = 1i32"),
    says: "used without a test",
  },
  {
    name: "the option is no value",
    valid: `${SEE}\n${f("_0: &?Item?", "eval call @see(&_0)", "eval call @see(&_0)")}`,
    invalid: f("_0: &?Item?", "let _1: Item? = clone[borrowed-source](&_0)"),
    says: "used without a test",
  },
  {
    name: "a reference to a stored option is another parameter",
    valid: `fn @stored(_0: &Item?) -> unit role=function {}\n${f("_0: &Item?", "eval call @stored(&_0)")}`,
    invalid: `fn @stored(_0: &Item?) -> unit role=function {}\n${f("_0: &?Item?", "eval call @stored(&_0)")}`,
    says: "used without a test",
  },
  {
    name: "a local is none",
    valid: f("_0: Item?", "let _1: &Item? = ref _0"),
    invalid: f("_0: Item?", "let _1: &?Item? = ref _0"),
    says: "can be absent and is no parameter",
  },
  {
    name: "the type is an option",
    valid: f("_0: &?Item?"),
    invalid: f("_0: &?Item"),
    says: "its type is no option",
  },
  {
    name: "a write needs a place the caller has for writing",
    valid: `${PUT}\n${f("mut _0: Item", "eval call @put(&mut _0)", "eval call @put(none:Item?)")}`,
    invalid: `${PUT}\n${f("_0: &Item", "eval call @put(&mut _0)")}`,
    says: "_0",
  },
  {
    name: "the place has no second name in the call",
    valid: `${BESIDE}\n${f("mut _0: Item, _1: Item", "eval call @beside(&mut _0, &_1)")}`,
    invalid: `${BESIDE}\n${f("mut _0: Item", "eval call @beside(&mut _0, &_0)")}`,
    says: "owned-",
  },
  {
    name: "the callee does not write the place by its own capability",
    valid: `${SEE}\n${f("", `eval call @see(&${M}.cell(current))`)}`,
    invalid: `${SEE_AND_TOUCH}\n${f("", `eval call @see(&${M}.cell(current))`)}`,
    says: "owned-",
  },
  {
    name: "a payload in use is not handed on",
    valid: `${PUT}\n${f("_0: &mut ?Item?", "unwrap some (_1: &mut Item) = _0 else trap assert-present", "_1.n = 1i32", "eval call @put(&mut _0)")}`,
    invalid: `${PUT}\n${f("_0: &mut ?Item?", "unwrap some (_1: &mut Item) = _0 else trap assert-present", "eval call @put(&mut _0)", "_1.n = 1i32")}`,
    says: "owned-live-reference",
  },
];

describe("the verifiers", () => {
  test.each(RULES.map((rule) => [rule.name, rule] as const))("%s", (_, { valid, invalid, says }) => {
    expect(issuesOf(ownedProgram(valid))).toEqual([]);
    const issues = issuesOf(ownedProgram(invalid));
    expect(issues.join("\n")).toContain(says);
  });

  test("before the phase \"owned\" no parameter can be absent", () => {
    const { program, types } = ownedProgram(SEE);
    program.phase = "repr-selected";
    expect(issuesOf({ program, types }).join("\n")).toContain("can be absent in the phase repr-selected");
  });
});

describe.each([{ simplifyFirst: false }, { simplifyFirst: true }])("random programs do the same before and after, %o", ({ simplifyFirst }) => {
  test.each([{ options: ON, least: 130 }, { options: {}, least: 0 }])("$options", ({ options, least }) => {
    const COUNT = 300;
    let compared = 0;
    let withOptional = 0;
    for (let seed = 1; seed <= COUNT; seed++) {
      const text = randomOptionalProgram(seed);
      const parsed = parse(text);
      computeEffects(parsed.program);
      const before = issuesOf(parsed).length > 0 ? null : observe(parsed);
      if (before === null) continue;
      try {
        if (simplifyFirst) simplify(parsed.program, { types: parsed.types });
        assignOwnership(parsed.program, { ...options, types: parsed.types });
        expect(issuesOf(parsed)).toEqual([]);
        expect(observe(parsed)).toEqual([...before]);
        if (optionalParams(parsed.program) > 0) withOptional++;
        simplify(parsed.program, { types: parsed.types });
        expect(issuesOf(parsed)).toEqual([]);
        expect(observe(parsed)).toEqual([...before]);
      } catch (e) {
        throw new Error(`seed ${seed}:\n${text}\n\nafter:\n${printProgram(parsed.program, parsed.types)}`, { cause: e });
      }
      compared++;
    }
    expect(compared).toBeGreaterThan(COUNT * 0.9);
    expect(withOptional).toBeGreaterThanOrEqual(least);
  }, 60_000);
});
