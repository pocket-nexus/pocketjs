// What the random programs have: every operation of the runtime that a module without a
// component can use, and the forms in which a defect of one rule of the compiler shows.

import { describe, expect, test } from "bun:test";
import { RT_OPS, type RtOp } from "../../../microts/compiler/mir/rtops.ts";
import { forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { jobOf } from "../../../microts/compiler/testing/fuzz/job.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";

const COUNT = 3000;
const sources = Array.from({ length: COUNT }, (_, i) => jobOf(randomProgram(20_000 + i)).source);

/** Operations that the programs do not have, each with the reason. */
const ABSENT: Partial<Record<RtOp, string>> = {
  "cell.notify": "a cell is reactive in a component only",
  "cell.track": "a cell is reactive in a component only",
  "unit.erase": "an instance of a unit is a value in a component only",
  "unit.cast": "an instance of a unit is a value in a component only",
  "seq.capacity": "no form of the source gives the capacity of a buffer",
};

/** The source of operations that few programs have. Each pattern is that of a production. */
const FORMS: Partial<Record<RtOp, RegExp>> = {
  "math.cbrt": /Math\.cbrt\(/,
  "math.acos": /Math\.acos\(/,
  "math.atan": /Math\.atan\(/,
  "math.log": /Math\.log\(/,
  "text.codePointCount": /\blen\(/,
  "text.toCap": /: Cap<string, /,
  "text.enumName": /\.kind[,;]/,
  "seq.toCap": /: Cap<\w+\[\], /,
  "seq.fromCap": /\[\] = b\d+;/,
  "seq.copyRect": /copyRect\((\w+), \d, 2, (?!\1,)/,
  "seq.copyRectWithin": /copyRect\((\w+), \d, 2, \1,/,
  "host.random": /Math\.random\(/,
  "host.now": /Date\.now\(/,
};

describe("operations of the runtime", () => {
  /** The programs of the first seeds, and the first ones with each form. */
  const chosen = new Set([...sources.slice(0, 150), ...Object.values(FORMS).flatMap((form) => sources.filter((source) => form.test(source)).slice(0, 10))]);
  const batch = new Batch([...chosen]);
  const reached = new Set<RtOp>();
  for (const i of [...chosen].keys()) {
    const compiled = batch.compile(i);
    if (compiled.kind !== "accepted") continue;
    for (const { body } of compiled.built.unit.mir.fns) {
      if (body === null) continue;
      forEachStmt(body, (node) => {
        const rvalue = rvalueOf(node);
        if (rvalue?.kind === "rt") reached.add(rvalue.op);
      });
    }
  }

  test("that a form of its own gives", () => {
    expect((Object.keys(FORMS) as RtOp[]).filter((op) => !reached.has(op))).toEqual([]);
  });

  test("that no form gives are not reached", () => {
    expect((Object.keys(ABSENT) as RtOp[]).filter((op) => reached.has(op))).toEqual([]);
  });

  test("most of the others", () => {
    const all = Object.keys(RT_OPS).length - Object.keys(ABSENT).length;
    expect(reached.size).toBeGreaterThan(all * 0.8);
  });
});

describe("forms in which one wrong rule shows", () => {
  const count = (form: RegExp): number => sources.filter((source) => form.test(source)).length;

  test("an order that elements with other values are equal to", () => {
    expect(count(/ort(?:ed)?\(\(a, b\) => \(a % 3\) - \(b % 3\)\)/)).toBeGreaterThan(5);
    expect(count(/ort(?:ed)?\(\(a, b\) => [ab]\.n % 2 - [ab]\.n % 2\)/)).toBeGreaterThan(20);
  });

  test("an operator whose operands are constants after a conversion is folded", () => {
    expect(count(/\bi32\(-?\d\.\d\) - \d|\d - i32\(-?\d\.\d\)/)).toBeGreaterThan(20);
  });

  test("one object in several elements, the first of which gets another one before the object is written", () => {
    expect(count(/for \(let (i\d+): i32 = 0; \1 < \d; \1\+\+\) \{\s*(\S+)\[\1\] = (\S+);\s*\}\s*\2\[0\] = [^;]*;\s*\3\.n = \d;/)).toBeGreaterThan(20);
  });
});
