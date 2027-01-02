// Calls: how arguments reach the callee, and what comes back.

import { bug, unreachable } from "../support/assert.ts";
import type { FnId, LabelId } from "../support/ids.ts";
import { Frame, laterWave, localName, type Machine } from "./interp-machine.ts";
import { describeLocation, type Location, Slot, slotLocation, type UnitInstance } from "./interp-memory.ts";
import { isPrefix, type Loan } from "./interp-ownership.ts";
import { UNIT, type Value } from "./interp-value.ts";
import type { CapKind, MirBlock, MirFn, Operand, RetRef } from "./nodes.ts";

/** What an rvalue yields: a value, or the location a new reference local will name. */
export type Result = { readonly kind: "value"; readonly value: Value } | { readonly kind: "reference"; readonly at: Location };

/** How control leaves a block. Null: at its end. */
export type Completion = null | { readonly kind: "break" | "continue"; readonly label: LabelId } | { readonly kind: "return"; readonly result: Result };

/** Runs the statements of a body. */
export interface BodyRunner {
  run(frame: Frame, block: MirBlock): Completion;
}

export const valueResult = (value: Value): Result => ({ kind: "value", value });

export class Calls {
  constructor(
    private readonly machine: Machine,
    private readonly body: BodyRunner,
  ) {}

  call(frame: Frame, id: FnId, args: readonly Operand[]): Result {
    const { machine } = this;
    const fn = machine.program.fns.get(id);
    if (args.length !== fn.params.length) return bug(`"${fn.name}" has ${fn.params.length} parameters, not ${args.length}`);
    const height = frame.loans.length;
    const passed = args.map((arg, i) => this.pass(frame, fn, i, arg));
    this.enterCapabilities(fn);
    for (const at of passed) machine.ownership?.use(at.via, at);
    const result = this.run(fn, passed);
    // A returned reference lives on the references among the arguments, which then stay until the scope of the caller ends.
    if (result.kind === "value") machine.closeScope(frame, height);
    else if (result.at.via !== null) machine.keep(frame, result.at.via);
    return result;
  }

  /** Runs a function on values that come from outside the program. */
  callWithValues(id: FnId, args: readonly Value[]): Value {
    const fn = this.machine.program.fns.get(id);
    if (args.length !== fn.params.length) return bug(`"${fn.name}" has ${fn.params.length} parameters, not ${args.length}`);
    const result = this.run(fn, args.map((value, i) => slotLocation(new Slot("local", `the argument ${i} of "${fn.name}"`, value))));
    return result.kind === "value" ? result.value : this.machine.load(result.at);
  }

  private pass(frame: Frame, fn: MirFn, index: number, arg: Operand): Location {
    const param = fn.params[index] ?? bug(`"${fn.name}" has no parameter ${index}`);
    const { binding } = fn.locals.get(param);
    if (binding === "value") return slotLocation(new Slot("local", localName(fn, param), this.machine.value(frame, arg)));
    return this.machine.referent(frame, arg, binding === "mut");
  }

  /** In the output the callee receives each of its capabilities as a reference beside the arguments. */
  private enterCapabilities(fn: MirFn): void {
    const { ownership, program } = this.machine;
    if (ownership === null) return;
    for (const { cap, mode } of fn.caps) {
      for (const instance of this.instancesBehind(program.caps.get(cap).kind)) ownership.enter(instance, mode === "exclusive");
    }
  }

  private instancesBehind(kind: CapKind): readonly UnitInstance[] {
    return kind.kind === "unit" ? this.machine.instancesOf(kind.unit) : [];
  }

  private run(fn: MirFn, args: readonly Location[]): Result {
    if (fn.role === "extern") return laterWave(`the extern function "${fn.name}"`, "extern module");
    if (fn.async) return laterWave(`the async function "${fn.name}" in the phase ${this.machine.program.phase}`, "task");
    const body = fn.body ?? bug(`the function "${fn.name}" has no body`);
    const caller = this.machine.enter();
    const frame = new Frame(fn);
    // The lists have one length: `call` and `callWithValues` test it.
    for (const [i, param] of fn.params.entries()) frame.locals[param] = args[i];
    const result = this.resultOf(fn, this.body.run(frame, body));
    this.machine.closeScope(frame, 0);
    const given: Result = result.kind === "value" || fn.retRef === null ? result : { kind: "reference", at: this.returned(fn, fn.retRef, frame, result.at) };
    this.machine.leave(caller);
    return given;
  }

  private resultOf(fn: MirFn, completion: Completion): Result {
    if (completion === null) return this.machine.types.get(fn.ret).kind === "unit" ? valueResult(UNIT) : bug(`control reaches the end of "${fn.name}", which returns a value`);
    switch (completion.kind) {
      case "return":
        return completion.result;
      case "break":
      case "continue":
        return bug(`a ${completion.kind} leaves the function "${fn.name}"`);
      default:
        return unreachable(completion, "completion");
    }
  }

  /** Tests that the returned reference points where the signature says, and ties its life to the argument it comes from. */
  private returned(fn: MirFn, from: RetRef, frame: Frame, at: Location): Location {
    const { ownership, program } = this.machine;
    let parent: Loan | null = null;
    switch (from.kind) {
      case "param": {
        const param = frame.locals[from.local] ?? bug(`"${fn.name}" has no parameter ${from.local}`);
        if (param.root !== at.root || !isPrefix(param.path, at.path)) bug(`"${fn.name}" returns a reference to ${describeLocation(at)}, which is not part of its parameter ${localName(fn, from.local)}`);
        parent = param.via;
        break;
      }
      case "cap": {
        const { kind, name } = program.caps.get(from.cap);
        const inside = this.instancesBehind(kind).some((instance) => at.root === instance || (at.root instanceof Slot && at.root.owner === instance));
        if (!inside) bug(`"${fn.name}" returns a reference to ${describeLocation(at)}, which is not in the capability "${name}"`);
        break;
      }
      default:
        return unreachable(from, "reference result");
    }
    return { ...at, writable: false, via: ownership?.returned(at, parent) ?? null };
  }
}
