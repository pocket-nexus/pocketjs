// Calls: how arguments reach the callee, and what comes back.

import { bug, unreachable } from "../support/assert.ts";
import type { FnId, LabelId } from "../support/ids.ts";
import { Frame, laterWave, localName, type Machine } from "./interp-machine.ts";
import { describeLocation, type Location, Slot, slotLocation, type UnitInstance } from "./interp-memory.ts";
import { isPrefix, type Loan, type Site } from "./interp-ownership.ts";
import { UNIT, type Value } from "./interp-value.ts";
import type { CapKind, MirBlock, MirFn, Operand, RetRef } from "./nodes.ts";

/** What an rvalue yields: a value, or the location a new reference local will name. */
export type Result = { readonly kind: "value"; readonly value: Value } | { readonly kind: "reference"; readonly at: Location };

/** How control leaves a block. Null: at its end. */
export type Completion = null | { readonly kind: "break" | "continue"; readonly label: LabelId } | { readonly kind: "return"; readonly result: Result };

/** A call whose callee runs. */
export interface Call {
  /** The frame and the body of the callee. */
  readonly frame: Frame;
  readonly body: MirBlock;
  /** The references of the calling frame before the arguments. */
  readonly height: number;
  /** The statement that makes the call; null for a call from outside. */
  readonly caller: Site | null;
}

export const valueResult = (value: Value): Result => ({ kind: "value", value });

export class Calls {
  constructor(private readonly machine: Machine) {}

  /** Passes the arguments and enters the callee. */
  start(frame: Frame, id: FnId, args: readonly Operand[]): Call {
    const { machine } = this;
    const fn = machine.program.fns.get(id);
    if (args.length !== fn.params.length) return bug(`"${fn.name}" has ${fn.params.length} parameters, not ${args.length}`);
    const height = frame.loans.length;
    const passed = args.map((arg, i) => this.pass(frame, fn, i, arg));
    this.enterCapabilities(fn);
    const { ownership } = machine;
    if (ownership !== null) for (const at of passed) ownership.use(at.via, at);
    return this.enter(fn, passed, height);
  }

  /** Starts a function on values that come from outside the program. */
  startWithValues(id: FnId, args: readonly Value[]): Call {
    const fn = this.machine.program.fns.get(id);
    if (args.length !== fn.params.length) return bug(`"${fn.name}" has ${fn.params.length} parameters, not ${args.length}`);
    return this.enter(fn, args.map((value, i) => slotLocation(new Slot("local", `the argument ${i} of "${fn.name}"`, value))), 0);
  }

  /** Leaves the callee and gives its result to the calling frame. */
  end(frame: Frame, call: Call, completion: Completion): Result {
    const { machine } = this;
    const result = this.leave(call, completion);
    // A returned reference lives on the references among the arguments, which then stay until the scope of the caller ends.
    if (result.kind === "value") machine.closeScope(frame, call.height);
    else if (result.at.via !== null) machine.keep(frame, result.at.via);
    return result;
  }

  private pass(frame: Frame, fn: MirFn, index: number, arg: Operand): Location {
    const param = fn.params[index] ?? bug(`"${fn.name}" has no parameter ${index}`);
    const { binding, ty, optional } = fn.locals.get(param);
    if (binding === "value") return slotLocation(new Slot("local", localName(fn, param), this.machine.value(frame, arg)));
    if (optional === true && arg.kind === "const") return this.machine.temporary(this.machine.value(frame, arg), binding === "mut");
    const lent = this.machine.referent(frame, arg, binding === "mut");
    const at: Location = optional === true && arg.kind !== "const" && arg.place.ty !== ty ? { ...lent, wraps: true } : lent;
    return this.machine.identity?.named(at, true) ?? at;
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

  private enter(fn: MirFn, args: readonly Location[], height: number): Call {
    if (fn.role === "extern") return laterWave(`the extern function "${fn.name}"`, "extern module");
    if (fn.async) return laterWave(`the async function "${fn.name}" in the phase ${this.machine.program.phase}`, "task");
    const body = fn.body ?? bug(`the function "${fn.name}" has no body`);
    const caller = this.machine.enter();
    const frame = new Frame(fn);
    this.machine.enterFrame(frame);
    // The lists have one length: `start` and `startWithValues` test it.
    fn.params.forEach((param, i) => {
      frame.locals[param] = args[i];
    });
    return { frame, body, height, caller };
  }

  /** The result of a callee that has run. */
  leave({ frame, caller }: Call, completion: Completion): Result {
    const { fn } = frame;
    const result = this.resultOf(fn, completion);
    this.machine.closeScope(frame, 0);
    const given: Result = result.kind === "value" || fn.retRef === null ? result : { kind: "reference", at: this.returned(fn, fn.retRef, frame, result.at) };
    this.machine.leave(caller);
    this.machine.leaveFrame(frame);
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
