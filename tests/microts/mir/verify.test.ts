import { describe, expect, test } from "bun:test";
import { rv } from "../../../microts/compiler/mir/builder.ts";
import { MIR_PHASES } from "../../../microts/compiler/mir/nodes.ts";
import { assertMirValid, MIR_RULES, type MirRule, requiredCaps, verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { rtOpInfo } from "../../../microts/compiler/mir/rtops.ts";
import { checkCapabilities } from "../../../microts/compiler/mir/verify-caps.ts";
import { VerifyContext } from "../../../microts/compiler/mir/verify-report.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { coverageSample } from "./coverage.ts";
import { asyncSample, cellAccessSample, closureSetSample, counterSample, rowsSample, SAMPLES } from "./samples.ts";
import { STRUCTURE_CASES, TYPING_CASES } from "./verify-cases-bodies.ts";
import { ACCEPTED } from "./verify-accepts.ts";
import { DEFINITION_CASES, DEFINITIONS_ACCEPTED } from "./verify-cases-definitions.ts";
import { NOTE_CASES, NOTES_ACCEPTED } from "./verify-cases-notes.ts";
import { CAPABILITY_CASES, PHASE_CASES } from "./verify-cases-phases.ts";
import { REFERENCE_CASES, STATEMENT_CASES } from "./verify-cases-refs.ts";
import { HANDLE_CASES, SLOT_CASES, UNIT_CASES } from "./verify-cases-state.ts";
import { TABLE_CASES, tablesProgram, TYPE_CASES } from "./verify-cases-tables.ts";
import { WRITE_CASES, WRITES_ACCEPTED } from "./verify-cases-writes.ts";
import { fnNamed, Kit } from "./verify-kit.ts";

const CASES = [
  ...TABLE_CASES, ...TYPE_CASES, ...UNIT_CASES, ...SLOT_CASES, ...HANDLE_CASES, ...STRUCTURE_CASES, ...TYPING_CASES,
  ...REFERENCE_CASES, ...STATEMENT_CASES, ...PHASE_CASES, ...NOTE_CASES, ...CAPABILITY_CASES, ...DEFINITION_CASES, ...WRITE_CASES,
];

describe("well-formed programs", () => {
  for (const { name, build } of SAMPLES) {
    test(`the sample ${name} has no issue`, () => {
      const { program, types } = build();
      expect(verifyMir(program, types)).toEqual([]);
    });
  }

  for (const { rule, name, build, options } of [...ACCEPTED, ...DEFINITIONS_ACCEPTED, ...WRITES_ACCEPTED]) {
    test(`${rule} accepts ${name}`, () => {
      const k = new Kit();
      expect(verifyMir(build(k), k.t, options)).toEqual([]);
    });
  }

  for (const { name, build } of NOTES_ACCEPTED) {
    test(`the rules about notes accept ${name}`, () => {
      const k = new Kit();
      expect(verifyMir(build(k), k.t)).toEqual([]);
    });
  }

  test("a program with every table has no issue", () => {
    const k = new Kit();
    expect(verifyMir(tablesProgram(k), k.t)).toEqual([]);
  });
});

describe("each violation is reported under its rule alone", () => {
  for (const { rule, name, says, build, options } of CASES) {
    test(`${rule}: ${name}`, () => {
      const k = new Kit();
      const issues = verifyMir(build(k), k.t, options);
      expect([...new Set(issues.map((issue) => issue.rule))]).toEqual([rule]);
      expect(issues.map((issue) => issue.message).join("\n")).toContain(says);
      expect(new Set(issues.map((issue) => issue.severity))).toEqual(new Set([rule === "view-value" ? "warning" : "error"]));
    });
  }

  test("the cases cover every rule", () => {
    const covered: ReadonlySet<MirRule> = new Set(CASES.map((c) => c.rule));
    expect([...covered].sort()).toEqual((Object.keys(MIR_RULES) as MirRule[]).sort());
  });
});

describe("issues", () => {
  test("an issue names the function and the first line of the statement", () => {
    const k = new Kit();
    const program = k.body((f) => f.if_(f.i32(1), () => f.ret()));
    expect(verifyMir(program, k.t)).toEqual([
      { rule: "condition-type", severity: "error", message: "a condition has the type i32", fn: fnNamed(program, "f").id, stmt: "if 1i32 {" },
    ]);
  });

  test("a statement that cannot be printed does not hide the issue", () => {
    const k = new Kit();
    const dangling = TABLE_CASES.find((c) => c.name === "a dangling local of a let");
    const [issue] = verifyMir(dangling?.build(k) ?? k.finish(), k.t);
    expect(issue?.stmt).toContain("not printable");
  });

  test("a program that breaks many rules gets issues in every phase, not an exception", () => {
    for (const phase of MIR_PHASES) {
      const { program, types } = coverageSample();
      program.phase = phase;
      expect(verifyMir(program, types).length).toBeGreaterThan(20);
      expect(() => assertMirValid(program, types, "any")).toThrow(CompilerBug);
    }
  });

  test("the capability rule can be left out", () => {
    const { program, types } = counterSample();
    for (const fn of program.fns) fn.caps = [];
    expect(new Set(verifyMir(program, types).map((issue) => issue.rule))).toEqual(new Set(["capability"]));
    expect(verifyMir(program, types, { capabilities: false })).toEqual([]);
  });
});

describe("assertMirValid", () => {
  test("accepts a program whose only issues are warnings", () => {
    const k = new Kit();
    const program = k.body((f) => void f.let(k.t.view, null));
    expect(() => assertMirValid(program, k.t, "lower-view")).not.toThrow();
  });

  test("throws with the pass, the rules and the printed function", () => {
    const k = new Kit();
    const program = k.body((f) => void f.let(k.t.i32, rv.use(f.str("a")), "x"));
    const error = caught(() => assertMirValid(program, k.t, "repr"));
    expect(error.pass).toBe("repr");
    expect(error.message).toContain('invalid MIR after "repr" (phase built)');
    expect(error.message).toContain('[value-type] in "f": a value of the type str is stored as i32');
    expect(error.message).toContain('at let _0:x: i32 = "a"');
    expect(error.detail).toStartWith("fn @f()");
  });

  test("an issue of a table has no function to print", () => {
    const k = new Kit();
    k.unit("view", "branch", null);
    const program = k.finish();
    const error = caught(() => assertMirValid(program, k.t, "lower"));
    expect(error.message).toContain('[unit-lexical]: the branch unit "view"');
    expect(error.detail).toBeUndefined();
  });

  function caught(run: () => void): CompilerBug {
    try {
      run();
    } catch (e) {
      if (e instanceof CompilerBug) return e;
      throw e;
    }
    throw new Error("nothing was thrown");
  }
});

describe("requiredCaps", () => {
  const capsOf = ({ program }: ReturnType<typeof counterSample>, name: string) =>
    requiredCaps(program, fnNamed(program, name)).map(({ cap, mode }) => `${program.caps.get(cap).name} ${mode}`);

  test("a read needs the storage shared, a write exclusively", () => {
    const sample = counterSample();
    expect(capsOf(sample, "main.doubled")).toEqual(["main shared"]);
    expect(capsOf(sample, "increment")).toEqual(["main exclusive"]);
  });

  test("an operation brings its service, a call the list of the callee", () => {
    const sample = counterSample();
    expect(capsOf(sample, "main.log")).toEqual(["host exclusive", "main shared"]);
    expect(capsOf(sample, "init")).toEqual(["main exclusive"]);
    expect(capsOf(asyncSample(), "watch")).toEqual(["main exclusive"]);
  });

  test("a tracked read and a tracked write need the unit of the cell and not the scheduler", () => {
    const sample = rowsSample();
    expect(capsOf(sample, "row.text")).toEqual(["host exclusive", "List shared", "row shared"]);
    expect(capsOf(sample, "row.press")).toEqual(["List exclusive", "row exclusive"]);
  });

  test("an operation on a cell needs the unit that holds it", () => {
    expect(capsOf(cellAccessSample(), "main.watch")).toEqual(["host exclusive", "sched exclusive", "main exclusive"]);
  });

  test("a function that reaches no state needs nothing", () => {
    expect(capsOf(closureSetSample(), "run")).toEqual([]);
  });
});

// No operation takes a cell and then a unit, so the order is tested without the other rules.
test("the storage of an operation is that of its first unit static, also after a cell", () => {
  const k = new Kit();
  const c = k.plain(k.module("other"), "c", k.t.i32);
  const main = k.module();
  const f = k.fn({ name: "f" }, (f) => f.eval(rv.rt("val.default", [], k.t.i32, { statics: [{ kind: "cell", cell: c }, { kind: "unit", unit: main }] })));
  const program = k.finish();
  const issues = (unit: typeof main) => {
    k.b.fns.get(f).caps = [{ cap: k.capOf(unit), mode: "shared" }];
    const cx = new VerifyContext(program, k.t, { rtInfo: (name) => ({ ...rtOpInfo(name), caps: [{ cap: "unit", mode: "shared" }] }) });
    checkCapabilities(cx, program.fns.get(f));
    return cx.issues.map(({ rule }) => rule);
  };
  expect(issues(main)).toEqual([]);
  expect(issues(k.b.cells.get(c).unit)).toEqual(["capability"]);
});
