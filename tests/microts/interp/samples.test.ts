// The sample programs of tests/microts/mir, run. A sample that needs the reactive or the
// task wave names what is missing.

import { describe, expect, test } from "bun:test";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import type { Value } from "../../../microts/compiler/mir/interp-value.ts";
import { parseMir } from "../../../microts/compiler/mir/parse.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { type CellId, idOf, type TyId, type UnitId } from "../../../microts/compiler/support/ids.ts";
import { type Sample, SAMPLES } from "../mir/samples.ts";
import { fnNamed } from "../mir/verify-kit.ts";
import { bugOf, expectTrap, type Run, runValid } from "./run.ts";

function sample(name: string): Sample {
  const found = SAMPLES.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no sample ${name}`);
  return found.build();
}

/** What a sample does, as text. */
const RUNS: Readonly<Record<string, (run: Run) => void>> = {
  arithmetic(run) {
    expect(run.call("norm", "3", "4")).toBe("5");
    expect(run.call("factorial", "5")).toBe("120");
    expect(run.call("factorial", "13")).toBe(canon([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2].reduce((a, b) => Math.imul(a, b), 1)));
  },
  push(run) {
    expect(run.call("evens", "[1,2,3,4,-6]")).toBe("[2,4,-6]");
  },
  "closure-set"(run) {
    expect([run.call("run", "true", "1"), run.call("run", "false", "3")]).toEqual(["11", "6"]);
  },
  alias(run) {
    expect(run.call("run")).toBe("true");
  },
  owned(run) {
    run.interp.init();
    expect(run.interp.text(run.interp.readExport("names"))).toBe('["Ada","!","hi Ada"]');
  },
  paths(run) {
    expect([run.call("chosen", "true", '["four"]', '["a","b"]'), run.call("chosen", "false", '["four"]', '["abc","b"]')]).toEqual(["4", "6"]);
  },
  payloads(run) {
    run.interp.init();
    expect(run.interp.text(run.interp.callExport("describe", [run.interp.parse('{kind:"add",name:"x"}', paramType(run, "describe"))]))).toBe('"add x"');
    expect(run.call("describe", '{kind:"clear"}')).toBe('"clear"');
    const apply = fnNamed(run.program, "apply").id;
    const step = (variant: string, fields: Readonly<Record<string, Value>>): Value => ({ kind: "sum", variant, fields: new Map(Object.entries(fields)) });
    expect(run.interp.call(apply, [step("add", { by: 3, label: "four" }), 1])).toBe(7);
    expect(run.interp.call(apply, [step("twice", {}), 21])).toBe(42);
    const self: Value = { kind: "unitref", unit: idOf<UnitId>(0), slot: 0 };
    const title = run.interp.call(fnNamed(run.program, "rename").id, [self, "new"]);
    expect(title).toEqual({ kind: "some", value: "jobs" });
    expectTrap("throw", () => run.interp.call(fnNamed(run.program, "summary").id, [self]));
  },
};

/** The construct at which the initialisers or a function of the sample stop. */
const LATER: Readonly<Record<string, readonly [fn: string, says: string]>> = {
  counter: ["init", "signal"],
  async: ["init", "signal"],
  rows: ["List.rows", 'the cell "items" of the kind "signal"'],
  "cell-access": ["init", "is not supported by the interpreter yet"],
};

function paramType(run: Run, name: string): TyId {
  const fn = fnNamed(run.program, name);
  const [param] = fn.params;
  if (param === undefined) throw new Error(`"${name}" has no parameter`);
  return fn.locals.get(param).ty;
}

function exportPlainCells({ program }: Sample): void {
  for (const { id, name } of program.cells) program.exports.push({ kind: "state", name, cell: id satisfies CellId, writable: false });
}

describe("samples", () => {
  test("each has an expectation", () => {
    expect([...Object.keys(RUNS), ...Object.keys(LATER)].sort()).toEqual(SAMPLES.map(({ name }) => name).sort());
  });

  for (const [name, check] of Object.entries(RUNS)) {
    test(`${name} runs`, () => {
      const built = sample(name);
      exportPlainCells(built);
      check(runValid(built.program, built.types));
    });

    test(`${name} runs after a round trip through its text`, () => {
      const built = sample(name);
      exportPlainCells(built);
      const parsed = parseMir(printProgram(built.program, built.types));
      if ("errors" in parsed) throw new Error(JSON.stringify(parsed.errors));
      check(runValid(parsed.program, parsed.types));
    });
  }

  for (const [name, [fn, says]] of Object.entries(LATER)) {
    test(`${name} names the wave it needs`, () => {
      const built = sample(name);
      const { interp } = runValid(built.program, built.types);
      const { id, params, locals } = fnNamed(built.program, fn);
      // The parameters of these functions are instances of their units.
      const args = params.map((param): Value => {
        const ty = built.types.get(locals.get(param).ty);
        if (ty.kind !== "unitref") throw new Error(`"${fn}" takes more than its instance`);
        return { kind: "unitref", unit: ty.unit, slot: 0 };
      });
      expect(bugOf(() => interp.call(id, args))).toContain(says);
    });
  }
});
