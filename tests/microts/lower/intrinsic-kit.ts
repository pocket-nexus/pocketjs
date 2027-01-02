// Runs one source in two ways: as JavaScript in this process, and lowered to MIR in the
// interpreter. What JavaScript gives is the expected value, so a test lists calls and no
// results:
//
//   const { text } = agree(`export function f(xs: i32[]): i32[] { return xs.slice(1); }`, [
//     ["f", "[1,2]"],
//     ["f", "[]"],
//   ]);
//
// Arguments are canonical text, which is also the text of a JavaScript expression. A call
// that throws in JavaScript has to trap.
//
// The functions use little of the language beyond the intrinsic that is tested: arrays come
// as arguments, and several results are returned in one object literal.

import { expect } from "bun:test";
import ts from "typescript";
import * as std from "../../../framework/src/std-microts.ts";
import { lowerToMir } from "../../../microts/compiler/lower/program.ts";
import { MirTrap } from "../../../microts/compiler/mir/interp.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { RecordingHost, Run } from "../interp/run.ts";
import { analyse } from "./kit.ts";

export type Call = readonly [fn: string, ...args: readonly string[]];

export interface Lowered {
  readonly program: MirProgram;
  /** The printed program. */
  readonly text: string;
  readonly host: RecordingHost;
  /** Calls an exported function of the lowered program. */
  call(...call: Call): string;
}

const STD = "@pocketjs/framework/solid/std";
const TYPES = ["Cap", "f32", "f64", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize"];
const FUNCTIONS = "abs, capacity, ceil, clamp, clear, codePoints, copy, copyRange, copyRect, embedBytes, equals, fill, fillRange, fillRect, fixed, floor, fromCodePoint, hypot, idiv, imod, insert, len, max, min, pop, push, removeAt, round, trunc, truncate".split(", ");

export function lower(source: string, { host = new RecordingHost() }: { readonly host?: RecordingHost } = {}): Lowered {
  const input = analyse(withStd(source), { std: false });
  const program = lowerToMir(input);
  // The program with notes runs, so that each read is compared with JavaScript.
  const noted = lowerToMir({ ...input, notes: true });
  const run = new Run(noted, input.types, { host });
  run.interp.init();
  return {
    program,
    text: printProgram(program, input.types),
    host,
    call(name, ...args) {
      const exported = noted.exports.find((item) => item.kind === "fn" && item.name === name);
      if (exported?.kind !== "fn") throw new Error(`the program exports no function "${name}"`);
      const fn = noted.fns.get(exported.fn);
      const values = args.map((text, i) => {
        const param = fn.params[i];
        if (param === undefined) throw new Error(`"${name}" has no parameter ${i}`);
        return run.interp.parse(text, fn.locals.get(param).ty);
      });
      return run.interp.text(run.interp.callExport(name, values));
    },
  };
}

/** Makes every call in both forms of the source, in order, and compares the results. */
export function agree(source: string, calls: readonly Call[]): Lowered {
  const lowered = lower(source);
  const script = evaluate(source);
  const results = (run: (...call: Call) => string) => calls.map((call) => `${call[0]}(${call.slice(1).join(", ")}) = ${run(...call)}`);
  const expected = results((name, ...args) => {
    const fn = script[name];
    if (typeof fn !== "function") throw new Error(`the source exports no function "${name}"`);
    try {
      return wellFormed(canon(fn(...args.map(valueOf))));
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) return "a trap";
      throw error;
    }
  });
  const found = results((name, ...args) => {
    try {
      return lowered.call(name, ...args);
    } catch (error) {
      if (error instanceof MirTrap) return "a trap";
      throw error;
    }
  });
  expect(found).toEqual(expected);
  return lowered;
}

/** Imports what the source uses of std. The name of a numeric type is also the function that converts to it. */
function withStd(source: string): string {
  const isCalled = (name: string) => source.includes(`${name}(`);
  const types = TYPES.filter((name) => !isCalled(name));
  const values = [...TYPES, ...FUNCTIONS].filter(isCalled);
  const line = `import type { ${types.join(", ")} } from "${STD}"; `;
  return (values.length === 0 ? line : `${line}import { ${values.join(", ")} } from "${STD}"; `) + source;
}

/** The exports of a source that runs as a script in this process. */
function evaluate(source: string): Readonly<Record<string, unknown>> {
  const { outputText } = ts.transpileModule(withStd(source), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } });
  const exports: Record<string, unknown> = {};
  new Function("exports", "require", outputText)(exports, (name: string) => {
    if (name === STD) return std;
    throw new Error(`a test source imports "${name}"`);
  });
  return exports;
}

/** Strings of the output are UTF-8: half a surrogate pair, which canonical text escapes, is U+FFFD there. */
function wellFormed(text: string): string {
  return text.replaceAll(/\\ud[0-9a-f]{3}/g, "\ufffd");
}

function valueOf(text: string): unknown {
  return new Function(`return (${text});`)();
}
