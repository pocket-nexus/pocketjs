// A MIR program as a conformance case: run by the interpreter, and as the unit of the
// native runner.

import { type InterpHost, Interpreter, MirTrap } from "../../../microts/compiler/mir/interp.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { INIT, type Observation } from "../../../microts/compiler/testing/observation.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";

export interface Program {
  readonly program: MirProgram;
  readonly types: TypeInterner;
}

/** The program of a text, which the verifier has to accept. */
export function programOf(text: string): Program {
  const parsed = parseMir(text);
  if ("errors" in parsed) throw new Error(parsed.errors.map(formatParseError).join("\n"));
  const issues = verifyMir(parsed.program, parsed.types);
  if (issues.length > 0) throw new Error(issues.map(({ rule, message }) => `${rule}: ${message}`).join("\n"));
  return parsed;
}

export interface Exports {
  readonly functions: readonly string[];
  readonly probes: readonly string[];
}

/** Every exported function is a case function and every exported variable a probe. */
export function exportsOf({ exports }: MirProgram): Exports {
  return {
    functions: exports.flatMap((item) => (item.kind === "fn" ? [item.name] : [])),
    probes: exports.flatMap((item) => (item.kind === "state" ? [item.name] : [])),
  };
}

/** The random numbers and the clock of the host in testing/native-project.ts. */
class Host implements InterpHost {
  private state = 1;

  constructor(readonly log: (text: string) => void) {}

  random(): number {
    this.state = (Math.imul(this.state, 1_664_525) + 1_013_904_223) >>> 0;
    return this.state / 2 ** 32;
  }

  now(): number {
    return 0;
  }
}

/** What the native runner observes of the program, from the interpreter. */
export function interpret({ program, types }: Program): readonly Observation[] {
  const out: Observation[] = [];
  const { functions, probes } = exportsOf(program);
  let fn = INIT;
  const interp = new Interpreter(program, types, new Host((text) => void out.push({ kind: "log", fn, text })));
  const guarded = (run: () => void): boolean => {
    try {
      run();
      return true;
    } catch (error) {
      if (!(error instanceof MirTrap)) throw error;
      out.push({ kind: "trap", fn, message: error.message });
      return false;
    }
  };
  if (!guarded(() => interp.init())) return out;
  for (fn of functions) {
    if (!guarded(() => void out.push({ kind: "result", fn, text: interp.text(interp.callExport(fn)) }))) continue;
    for (const name of probes) out.push({ kind: "probe", fn, name, text: interp.text(interp.readExport(name)) });
  }
  return out;
}
