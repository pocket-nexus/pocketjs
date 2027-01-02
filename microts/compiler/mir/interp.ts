/**
 * The MIR interpreter: the reference semantics of MIR for the core language, in every
 * phase. The conformance suite compares what it observes with the guest and the native
 * binary, and a pass is tested by running a program before and after it.
 *
 * It expects a program without verifier issues. A MirTrap is how the program stops by its
 * own semantics; a CompilerBug is a state that a correct compiler does not produce. In
 * the phase "owned" the ownership discipline is checked as well (interp-ownership.ts).
 *
 * - Values are immutable (interp-value.ts); storage is addressed by locations, so a
 *   reference local is exact under any aliasing (interp-memory.ts).
 * - Reactions, tasks, view operations, extern modules and every cell access but a "raw" one
 *   to a plain cell throw a CompilerBug that names the feature. interp-machine.ts says
 *   where they attach.
 */

import { bug, CompilerBug } from "../support/assert.ts";
import type { FnId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { Body } from "./interp-body.ts";
import { parseCanonText } from "./interp-canon-parse.ts";
import { canonText } from "./interp-canon.ts";
import { StaleReadError } from "./interp-identity.ts";
import { type InterpHost, type InterpOptions, Machine } from "./interp-machine.ts";
import { DEFAULT_STEP_LIMIT, spendText, StepBudget } from "./interp-steps.ts";
import { MirTrap } from "./interp-trap.ts";
import { SINGLETON_SLOT } from "./interp-types.ts";
import type { Value } from "./interp-value.ts";
import type { HostExport, MirProgram } from "./nodes.ts";

export { CanonParseError } from "./interp-canon-parse.ts";
export { StaleReadError } from "./interp-identity.ts";
export type { InterpHost, InterpOptions } from "./interp-machine.ts";
export { type InterpTrapReason, MirTrap } from "./interp-trap.ts";
export type { Value } from "./interp-value.ts";

export interface TypedValue {
  readonly value: Value;
  readonly ty: TyId;
}

/** One run of a program: its state lives as long as this object. The program must not change meanwhile. */
export class Interpreter {
  private readonly machine: Machine;
  private readonly body: Body;
  private readonly stepLimit: number;

  constructor(
    private readonly program: MirProgram,
    types: TypeInterner,
    host: InterpHost,
    options: InterpOptions = {},
  ) {
    this.machine = new Machine(program, types, host, options);
    this.body = new Body(this.machine);
    this.stepLimit = options.stepLimit ?? DEFAULT_STEP_LIMIT;
  }

  /** Runs the module initialisers. Instances of singleton units exist before; their cells have no value yet. */
  init(): void {
    this.call(this.program.entry.init);
  }

  /**
   * Calls a function. The step budget starts anew. An argument for a reference parameter
   * is passed in storage of its own, so what the callee writes to it is not seen. Throws
   * MirTrap when the program stops; the state then is what the program left.
   */
  call(fn: FnId, args: readonly Value[] = []): Value {
    this.machine.reset();
    try {
      const { identity } = this.machine;
      return this.body.call(fn, identity === null ? args : args.map((value) => identity.adopted(value)));
    } catch (e) {
      throw this.explain(e);
    }
  }

  /** Calls a function the entry module exports. */
  callExport(name: string, args: readonly Value[] = []): TypedValue {
    const { fn } = this.exported(name, "fn");
    return { value: this.call(fn, args), ty: this.program.fns.get(fn).ret };
  }

  /** The content of an exported module variable. */
  readExport(name: string): TypedValue {
    const { cell } = this.exported(name, "state");
    return { value: this.machine.load(this.machine.cellOf(cell, SINGLETON_SLOT)), ty: this.program.cells.get(cell).ty };
  }

  /** The steps of the last call. */
  get steps(): number {
    return this.machine.steps.used;
  }

  /**
   * The canonical text, as in testing/canon.ts. A function or another value that is not data
   * has none: CompilerBug. A text that is longer than the step limit is a MirTrap.
   */
  text({ value, ty }: TypedValue): string {
    spendText(value, new StepBudget(this.stepLimit));
    this.machine.identity?.deep(value);
    return canonText(value, ty, this.machine.types);
  }

  /** The value of the type that a canonical text stands for. Throws CanonParseError. */
  parse(text: string, ty: TyId): Value {
    return parseCanonText(text, ty, this.machine.types);
  }

  private exported<K extends HostExport["kind"]>(name: string, kind: K): Extract<HostExport, { readonly kind: K }> {
    const isWanted = (entry: HostExport): entry is Extract<HostExport, { readonly kind: K }> => entry.kind === kind && entry.name === name;
    return this.program.exports.find(isWanted) ?? bug(`the program exports no ${kind === "fn" ? "function" : "variable"} "${name}"`);
  }

  /** Adds the running statement to an error. */
  private explain(e: unknown): unknown {
    // The engine has less stack than the depth limit allows: the limit was set higher, or the
    // recursion goes through the comparisons of sorts, which are calls of the engine too.
    const caught = e instanceof RangeError && isStackOverflow(e) ? new MirTrap("recursion-limit", "the recursion is too deep for the interpreter") : e;
    if (caught instanceof MirTrap) this.machine.locateTrap(caught);
    // Its message names the statement that reads.
    if (!(caught instanceof CompilerBug) || caught instanceof StaleReadError) return caught;
    return new CompilerBug(`${caught.message}\n  ${this.machine.where()}`, { pass: "interp", ...(caught.detail === undefined ? {} : { detail: caught.detail }) });
  }
}

function isStackOverflow(e: RangeError): boolean {
  return e.message.startsWith("Maximum call stack size exceeded");
}
