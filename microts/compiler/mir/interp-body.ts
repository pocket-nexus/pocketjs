// Execution of statements.
//
// The stack of the engine holds one frame of `run` for each activation, and nothing else of
// the interpreter while a call of the program runs. Two rules keep it so, because the depth
// a recursion reaches must not depend on the statements around its call, nor on what the
// optimizing compiler of the engine inlines: it puts the registers of an inlined function in
// the frame of its caller.
// - The open blocks of an activation are a list on the heap (`OpenBlock`).
// - `advance`, which has the whole interpreter below it, returns at a call, and `run` makes
//   the call. `run` stays small for this reason.
// The comparisons of a sort are the exception: the engine calls them.

import { bug, unreachable } from "../support/assert.ts";
import type { FnId, LabelId, MirLocalId, TyId } from "../support/ids.ts";
import { type Call, Calls, type Completion, type Result, valueResult } from "./interp-call.ts";
import { type Loop, Loops } from "./interp-loops.ts";
import { type Frame, localName, type Machine } from "./interp-machine.ts";
import { below, describeLocation, type Location, readAt, type Step } from "./interp-memory.ts";
import { Rvalues } from "./interp-rvalue.ts";
import { trap } from "./interp-trap.ts";
import { expectBool, expectItems, expectNumeric, expectText, isTagged, seq, UNIT, type Value, valuesEqual } from "./interp-value.ts";
import type { MatchBind, MatchPattern, MirBlock, MirStmt, Operand, Rvalue, TrapReason } from "./nodes.ts";
import { lateBindingOf } from "./walk.ts";

type Of<K extends MirStmt["kind"]> = Extract<MirStmt, { readonly kind: K }>;

/** What a block belongs to, which says what happens at its end. */
type Owner =
  /** A function, a sort, or a statement that ends with its block. */
  | { readonly kind: "plain" }
  | { readonly kind: "block"; readonly label: LabelId }
  /** `height`: the references of the frame before the binds of the arm. */
  | { readonly kind: "arm"; readonly height: number }
  | Loop;

const PLAIN: Owner = { kind: "plain" };

/** What takes the result of a call. */
type Receiver =
  | Of<"let" | "eval">
  /** The place of an assignment is evaluated before the call. */
  | { readonly kind: "assign"; readonly at: Location };

/** A statement that runs a body of its own, which `run` starts. */
type Nested = { readonly kind: "call"; readonly call: Call; readonly receiver: Receiver } | { readonly kind: "sort"; readonly stmt: Of<"sortBy"> };

/** A block that is running. */
class OpenBlock {
  readonly kind = "open";
  /** The block around it in the same activation. */
  outer: OpenBlock | null = null;
  /** The position of the next statement. */
  next = 0;

  constructor(
    readonly owner: Owner,
    readonly stmts: readonly MirStmt[],
    /** The references of the frame before the block. */
    public height: number,
  ) {}
}

/** A frame and the innermost block that is open in it. */
interface Activation {
  readonly frame: Frame;
  open: OpenBlock;
}

export class Body {
  private readonly calls: Calls;
  private readonly loops: Loops;
  private readonly rvalues: Rvalues;

  constructor(private readonly machine: Machine) {
    this.calls = new Calls(machine);
    this.loops = new Loops(machine);
    this.rvalues = new Rvalues(machine);
  }

  /** Runs a function on values that come from outside the program. */
  call(fn: FnId, args: readonly Value[]): Value {
    const call = this.calls.startWithValues(fn, args);
    const result = this.calls.leave(call, this.run(call.frame, call.body));
    return result.kind === "value" ? result.value : this.machine.load(result.at);
  }

  /** Runs a block to its end, or to the jump that leaves it. */
  private run(frame: Frame, { stmts }: MirBlock): Completion {
    const activation: Activation = { frame, open: new OpenBlock(PLAIN, stmts, frame.loans.length) };
    let stop = this.advance(activation);
    while (stop !== null && (stop.kind === "call" || stop.kind === "sort")) {
      stop = stop.kind === "call" ? this.resume(activation, stop, this.run(stop.call.frame, stop.call.body)) : this.sort(activation, stop.stmt);
    }
    return stop;
  }

  /** Runs statements up to the next one that runs a body of its own, or to the end. */
  private advance(activation: Activation): Completion | Nested {
    const { frame } = activation;
    for (;;) {
      const { open } = activation;
      const stmt = open.stmts[open.next++];
      let left: Completion = null;
      if (stmt !== undefined) {
        this.machine.begin(frame.fn, stmt);
        const after = this.stmt(frame, stmt);
        if (after === null) continue;
        if (after.kind === "call" || after.kind === "sort") return after;
        if (after.kind === "open") {
          after.outer = open;
          activation.open = after;
          continue;
        }
        left = after;
      }
      // The block ends, and a jump ends the blocks around it up to its target.
      for (;;) {
        const after = this.close(frame, activation.open, left);
        if (after === "again") break;
        const { outer } = activation.open;
        if (outer === null) return after;
        activation.open = outer;
        if (after === null) break;
        left = after;
      }
    }
  }

  /** Gives the result of a call to the statement that made it, and goes on. */
  private resume(activation: Activation, { call, receiver }: Extract<Nested, { readonly kind: "call" }>, completion: Completion): Completion | Nested {
    const { frame } = activation;
    const result = this.calls.end(frame, call, completion);
    switch (receiver.kind) {
      case "let":
        this.declare(frame, receiver, result);
        break;
      case "assign":
        this.machine.store(receiver.at, valueOf(result, "call"));
        break;
      case "eval":
        break;
      default:
        return unreachable(receiver, "receiver of a call");
    }
    return this.advance(activation);
  }

  private open(frame: Frame, owner: Owner, { stmts }: MirBlock): OpenBlock {
    return new OpenBlock(owner, stmts, frame.loans.length);
  }

  /** Ends a block with what its last statement gave. "again": the block starts another turn. */
  private close(frame: Frame, open: OpenBlock, left: Completion): Completion | "again" {
    const { machine } = this;
    const { owner } = open;
    machine.closeScope(frame, open.height);
    switch (owner.kind) {
      case "plain":
        return left;
      case "block":
        return left?.kind === "break" && left.label === owner.label ? null : left;
      case "arm":
        machine.closeScope(frame, owner.height);
        return left;
      case "loop":
      case "forRange":
      case "forEach": {
        machine.tick();
        const isInside = left !== null && left.kind !== "return" && left.label === owner.stmt.label;
        if (left === null || (isInside && left.kind === "continue")) {
          if (!this.loops.turn(frame, owner)) return null;
          open.next = 0;
          open.height = frame.loans.length;
          return "again";
        }
        if (owner.kind === "forEach") machine.closeScope(frame, owner.outer);
        return isInside ? null : left;
      }
      default:
        return unreachable(owner, "owner of a block");
    }
  }

  /** Runs a statement up to its first block or the body it calls, which the caller runs. */
  private stmt(frame: Frame, stmt: MirStmt): Completion | OpenBlock | Nested {
    const { machine } = this;
    switch (stmt.kind) {
      case "let":
        return this.let(frame, stmt);
      case "assign":
        return this.assign(frame, stmt);
      case "eval":
        if (stmt.value.kind === "call") return this.start(frame, stmt.value, stmt);
        this.rvalues.evaluate(frame, stmt.value);
        return null;
      case "if":
        if (expectBool(machine.value(frame, stmt.cond))) return this.open(frame, PLAIN, stmt.then);
        return stmt.else === null ? null : this.open(frame, PLAIN, stmt.else);
      case "match":
        return this.match(frame, stmt);
      case "unwrap":
        this.unwrap(frame, stmt);
        return null;
      case "loop":
        return this.open(frame, { kind: "loop", stmt }, stmt.body);
      case "forRange":
        return this.first(frame, this.loops.range(frame, stmt));
      case "forEach":
        return this.first(frame, this.loops.each(frame, stmt));
      case "sortBy":
        return { kind: "sort", stmt };
      case "block":
        return this.open(frame, stmt.label === null ? PLAIN : { kind: "block", label: stmt.label }, stmt.body);
      case "break":
      case "continue":
        return { kind: stmt.kind, label: stmt.label };
      case "return":
        return { kind: "return", result: this.returned(frame, stmt.value) };
      case "trap":
        // An empty message is that of a `new Error()`.
        return trap(stmt.reason, (stmt.message === null ? "" : expectText(machine.lent(frame, stmt.message))) || trapText(stmt.reason));
      case "note":
        machine.note(frame, stmt);
        return null;
      default:
        return unreachable(stmt, "statement");
    }
  }

  // Locals

  private let(frame: Frame, stmt: Of<"let">): Nested | null {
    const { machine } = this;
    const { local, value } = stmt;
    if (value === null) {
      if (frame.fn.locals.get(local).binding === "ref") machine.declareUnbound(frame, local);
      else machine.declareValue(frame, local, undefined);
      return null;
    }
    if (value.kind === "call") return this.start(frame, value, stmt);
    const result = this.rvalues.evaluate(frame, value);
    this.declare(frame, stmt, result);
    return null;
  }

  private declare(frame: Frame, { local, value }: Of<"let">, result: Result): void {
    const { machine } = this;
    const { binding } = frame.fn.locals.get(local);
    if (result.kind === "reference") {
      if (value?.kind === "ref" && value.mutable !== (binding === "mut")) bug(`the local ${localName(frame.fn, local)} with the binding "${binding}" receives another kind of reference`);
      return machine.declareRef(frame, local, result.at);
    }
    if (binding !== "value") return bug(`the reference local ${localName(frame.fn, local)} receives a value`);
    machine.declareValue(frame, local, result.value);
  }

  /** A reference that is assigned to a whole reference local is what the local names; a value is stored in the place it names. */
  private assign(frame: Frame, stmt: Of<"assign">): Nested | null {
    const { machine } = this;
    const { place, value } = stmt;
    const bound = lateBindingOf(stmt);
    if (bound !== null) {
      machine.bindRef(frame, bound.local, machine.locate(frame, bound.place));
      return null;
    }
    const at = machine.locate(frame, place);
    if (value.kind === "call") return this.start(frame, value, { kind: "assign", at });
    const result = valueOf(this.rvalues.evaluate(frame, value), value.kind);
    // The array of the note is the one at the place, and it stays there.
    if (value.kind === "use" && value.makes?.kind === "content") machine.identity?.inspect(at);
    machine.store(at, result);
    return null;
  }

  private start(frame: Frame, { fn, args }: Extract<Rvalue, { readonly kind: "call" }>, receiver: Receiver): Nested {
    return { kind: "call", call: this.calls.start(frame, fn, args), receiver };
  }

  private returned(frame: Frame, value: Operand | null): Result {
    const { machine } = this;
    if (frame.fn.retRef === null) return valueResult(value === null ? UNIT : machine.value(frame, value));
    if (value?.kind !== "borrow") return bug(`"${frame.fn.name}" returns a reference, and the operand is not one`);
    const at = machine.locate(frame, value.place);
    machine.ownership?.read(at);
    readAt(at);
    return { kind: "reference", at };
  }

  // Patterns

  private match(frame: Frame, { scrutinee, arms, exhaustive }: Of<"match">): OpenBlock | null {
    const { machine } = this;
    const at = machine.locate(frame, scrutinee);
    const value = machine.inspect(at);
    for (const { pattern, binds, body } of arms) {
      if (!this.matches(value, pattern, scrutinee.ty)) continue;
      const height = frame.loans.length;
      this.bind(frame, at, scrutinee.base.kind === "local" ? scrutinee.base.local : null, pattern, binds);
      return this.open(frame, { kind: "arm", height }, body);
    }
    return exhaustive ? bug(`no arm of an exhaustive match takes the value of ${describeLocation(at)}`) : null;
  }

  private unwrap(frame: Frame, { place, pattern, binds, trap: reason }: Of<"unwrap">): void {
    const { machine } = this;
    const at = machine.locate(frame, place);
    if (!this.matches(machine.inspect(at), pattern, place.ty)) trap(reason, trapText(reason));
    this.bind(frame, at, place.base.kind === "local" ? place.base.local : null, pattern, binds);
  }

  private matches(value: Value, pattern: MatchPattern, ty: TyId): boolean {
    switch (pattern.kind) {
      case "variant":
        if (isTagged(value, "union") || isTagged(value, "sum")) return value.variant === pattern.name;
        return bug(`the pattern "variant ${pattern.name}" for a value without variants`);
      case "some":
      case "none":
        if (isTagged(value, "some") || isTagged(value, "none")) return value.kind === pattern.kind;
        return bug(`the pattern "${pattern.kind}" for a value that is not an option`);
      case "const":
        return pattern.values.some((constant) => valuesEqual(value, this.machine.types.constant(constant, ty)));
      case "default":
        return true;
      default:
        return unreachable(pattern, "pattern");
    }
  }

  /** A "value" local takes its part: a copy, or the part itself, which then leaves the matched place. */
  private bind(frame: Frame, at: Location, root: MirLocalId | null, pattern: MatchPattern, binds: readonly MatchBind[]): void {
    const { machine } = this;
    for (const { field, local } of binds) {
      const part = below(at, payloadStep(pattern, field));
      const { binding, ty } = frame.fn.locals.get(local);
      if (binding !== "value") machine.declareRef(frame, local, part);
      else if (machine.types.copyable(ty)) machine.declareValue(frame, local, machine.load(part));
      else {
        const owned = root !== null && frame.fn.locals.get(root).binding === "value";
        if (!owned) machine.discipline().violation(`${localName(frame.fn, local)} takes a part of ${describeLocation(at)}, which is not rooted at a value local`);
        machine.declareValue(frame, local, machine.moveFrom(part));
      }
    }
  }

  // Loops

  /** The first turn of a loop; null when it has none. */
  private first(frame: Frame, loop: Loop | null): OpenBlock | null {
    return loop === null ? null : this.open(frame, loop, loop.stmt.body);
  }

  /** The comparisons run on the elements the target had before; the sorted array is stored once. */
  private sort(activation: Activation, stmt: Of<"sortBy">): Completion | Nested {
    const { machine } = this;
    const { target, a, b, result, body } = stmt;
    const { frame } = activation;
    const outer = frame.loans.length;
    const at = machine.reference(frame, machine.locate(frame, target), true);
    const before = machine.load(at);
    machine.identity?.whole(before, at);
    const compare = (x: Value, y: Value): number => {
      machine.tick();
      const height = frame.loans.length;
      machine.declareRef(frame, a, machine.temporary(x, false));
      machine.declareRef(frame, b, machine.temporary(y, false));
      machine.declareValue(frame, result, undefined);
      if (this.run(frame, body) !== null) bug("a jump leaves the body of a sort");
      const order = Number(expectNumeric(machine.load(machine.local(frame, result))));
      machine.closeScope(frame, height);
      return order;
    };
    machine.steps.spend(expectItems(before).length);
    const sorted = expectItems(before).toSorted(compare);
    if (readAt(at) !== before) bug(`the body of a sort changes ${describeLocation(at)}`);
    machine.returnTo(frame.fn, stmt);
    const after = { value: seq(sorted), result: UNIT };
    if (machine.identity === null) machine.store(at, after.value);
    // The elements are those JavaScript has, so its array gets the same order.
    else machine.identity.update(at, before, after, () => after, machine.pass);
    machine.closeScope(frame, outer);
    return this.advance(activation);
  }
}

/** An rvalue that yields a reference declares a reference local and has no value. */
function valueOf(result: Result, kind: Rvalue["kind"]): Value {
  return result.kind === "value" ? result.value : bug(`the rvalue "${kind}" yields a reference where a value is stored`);
}

/** The step to the part a bind receives. */
function payloadStep(pattern: MatchPattern, field: string | null): Step {
  switch (pattern.kind) {
    case "variant":
      return field === null ? { kind: "variant", name: pattern.name } : { kind: "variantField", variant: pattern.name, field };
    case "some":
      return { kind: "some" };
    case "none":
    case "const":
    case "default":
      return bug(`the pattern "${pattern.kind}" has no payload to bind`);
    default:
      return unreachable(pattern, "pattern");
  }
}

/** The texts of the runtime crate, for a trap without a message. */
function trapText(reason: TrapReason): string {
  switch (reason) {
    case "unreachable":
      return "unreachable code";
    case "assert-present":
      return "the asserted value is absent";
    case "assert-variant":
      return "the asserted value has another type";
    case "narrowing-mismatch":
      return "a type predicate stated another type";
    case "index-out-of-range":
      return "index out of range";
    case "recursion-limit":
      return "recursion limit";
    case "throw":
      return "exception";
    default:
      return unreachable(reason, "trap reason");
  }
}
