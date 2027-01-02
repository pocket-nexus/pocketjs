// Execution of statements.
//
// The blocks that are open in one activation are a list on the heap (`OpenBlock`), not calls
// of the engine: statements nest as deep as the source is written, and each level would take
// a part of the stack of the engine in every activation of a recursion. So one call of the
// program takes the same stack wherever it stands in the body of its caller. The body of a
// sort is the exception: the engine calls it, for each comparison.

import { bug, unreachable } from "../support/assert.ts";
import type { LabelId, MirLocalId, TyId } from "../support/ids.ts";
import { Calls, type Completion, type Result, valueResult } from "./interp-call.ts";
import { type Frame, localName, type Machine } from "./interp-machine.ts";
import { below, describeLocation, type Location, readAt, type Step } from "./interp-memory.ts";
import { Rvalues } from "./interp-rvalue.ts";
import { trap } from "./interp-trap.ts";
import { expectBool, expectItems, expectNumeric, expectText, isTagged, seq, UNIT, type Value, valuesEqual } from "./interp-value.ts";
import type { MatchBind, MatchPattern, MirBlock, MirStmt, Operand, TrapReason } from "./nodes.ts";
import { lateBindingOf } from "./walk.ts";

type Of<K extends MirStmt["kind"]> = Extract<MirStmt, { readonly kind: K }>;

type Loop =
  | { readonly kind: "loop"; readonly stmt: Of<"loop"> }
  /** `next`: the number of the turn that comes, if there is one. */
  | { readonly kind: "forRange"; readonly stmt: Of<"forRange">; next: number | bigint; readonly first: number | bigint; readonly end: number | bigint }
  /** `start`: the array before the first turn. `outer`, `height`: the references of the frame before the loop, and before a turn. */
  | { readonly kind: "forEach"; readonly stmt: Of<"forEach">; next: number; readonly at: Location; readonly start: Value; readonly outer: number; readonly height: number };

/** What a block belongs to, which says what happens at its end. */
type Owner =
  /** A function, a sort, or a statement that ends with its block. */
  | { readonly kind: "plain" }
  | { readonly kind: "block"; readonly label: LabelId }
  /** `height`: the references of the frame before the binds of the arm. */
  | { readonly kind: "arm"; readonly height: number }
  | Loop;

const PLAIN: Owner = { kind: "plain" };

/** A block that is running. */
class OpenBlock {
  readonly kind = "open";
  /** The block around it in the same run. */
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

export class Body {
  readonly calls: Calls;
  private readonly rvalues: Rvalues;

  constructor(private readonly machine: Machine) {
    this.calls = new Calls(machine, this);
    this.rvalues = new Rvalues(machine, this.calls);
  }

  /** Runs a block to its end, or to the jump that leaves it. */
  run(frame: Frame, { stmts }: MirBlock): Completion {
    let open = new OpenBlock(PLAIN, stmts, frame.loans.length);
    for (;;) {
      const stmt = open.stmts[open.next++];
      let left: Completion = null;
      if (stmt !== undefined) {
        this.machine.begin(frame.fn, stmt);
        const after = this.stmt(frame, stmt);
        if (after === null) continue;
        if (after.kind === "open") {
          after.outer = open;
          open = after;
          continue;
        }
        left = after;
      }
      // The block ends, and a jump ends the blocks around it up to its target.
      for (;;) {
        const after = this.close(frame, open, left);
        if (after === "again") break;
        if (open.outer === null) return after;
        open = open.outer;
        if (after === null) break;
        left = after;
      }
    }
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
          if (!this.turn(frame, owner)) return null;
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

  /** Runs a statement up to its first block, which the caller runs. */
  private stmt(frame: Frame, stmt: MirStmt): Completion | OpenBlock {
    const { machine } = this;
    switch (stmt.kind) {
      case "let":
        this.let(frame, stmt);
        return null;
      case "assign":
        this.assign(frame, stmt);
        return null;
      case "eval":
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
        return this.forRange(frame, stmt);
      case "forEach":
        return this.forEach(frame, stmt);
      case "sortBy":
        this.sortBy(frame, stmt);
        return null;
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
      default:
        return unreachable(stmt, "statement");
    }
  }

  // Locals

  private let(frame: Frame, { local, value }: Of<"let">): void {
    const { machine } = this;
    const { binding } = frame.fn.locals.get(local);
    if (value === null) return binding === "ref" ? machine.declareUnbound(frame, local) : machine.declareValue(frame, local, undefined);
    const result = this.rvalues.evaluate(frame, value);
    if (result.kind === "reference") {
      if (value.kind === "ref" && value.mutable !== (binding === "mut")) bug(`the local ${localName(frame.fn, local)} with the binding "${binding}" receives another kind of reference`);
      return machine.declareRef(frame, local, result.at);
    }
    if (binding !== "value") return bug(`the reference local ${localName(frame.fn, local)} receives a value`);
    machine.declareValue(frame, local, result.value);
  }

  /** A reference that is assigned to a whole reference local is what the local names; a value is stored in the place it names. */
  private assign(frame: Frame, stmt: Of<"assign">): void {
    const { machine } = this;
    const { place, value } = stmt;
    const bound = lateBindingOf(stmt);
    if (bound !== null) return machine.bindRef(frame, bound.local, machine.locate(frame, bound.place));
    const at = machine.locate(frame, place);
    machine.store(at, this.rvalues.value(frame, value));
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
    machine.ownership?.inspect(at);
    const value = readAt(at);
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
    machine.ownership?.inspect(at);
    if (!this.matches(readAt(at), pattern, place.ty)) trap(reason, trapText(reason));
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

  private forRange(frame: Frame, stmt: Of<"forRange">): OpenBlock | null {
    const first = expectNumeric(this.machine.value(frame, stmt.from));
    const end = expectNumeric(this.machine.value(frame, stmt.to));
    const loop: Loop = { kind: "forRange", stmt, next: stmt.reverse ? previous(end) : first, first, end };
    return this.turn(frame, loop) ? this.open(frame, loop, stmt.body) : null;
  }

  private forEach(frame: Frame, stmt: Of<"forEach">): OpenBlock | null {
    const { machine } = this;
    const { source, item, body } = stmt;
    const { binding, ty } = frame.fn.locals.get(item);
    const outer = frame.loans.length;
    const at = this.iterated(frame, source, binding === "mut");
    const given = source.kind === "move" || source.kind === "copy";
    if (machine.ownership !== null && binding === "value" && !given && !machine.types.copyable(ty)) {
      machine.ownership.violation(`the loop lends the elements of ${describeLocation(at)}, and ${localName(frame.fn, item)} owns one: the output would need a clone`);
    }
    const start = readAt(at);
    expectItems(start);
    const loop: Loop = { kind: "forEach", stmt, next: 0, at, start, outer, height: frame.loans.length };
    return this.turn(frame, loop) ? this.open(frame, loop, body) : null;
  }

  /** Declares the locals of the next turn. False when there is none: then the loop has ended. */
  private turn(frame: Frame, loop: Loop): boolean {
    switch (loop.kind) {
      case "loop":
        return true;
      case "forRange": {
        const { local, reverse } = loop.stmt;
        // The bounds have one type.
        const i = loop.next;
        if (!(reverse ? i >= loop.first : i < loop.end)) return false;
        loop.next = reverse ? previous(i) : next(i);
        this.machine.declareValue(frame, local, i);
        return true;
      }
      case "forEach":
        return this.nextElement(frame, loop);
      default:
        return unreachable(loop, "loop");
    }
  }

  private nextElement(frame: Frame, loop: Extract<Loop, { readonly kind: "forEach" }>): boolean {
    const { machine } = this;
    const { stmt, at, start } = loop;
    const { binding } = frame.fn.locals.get(stmt.item);
    machine.closeScope(frame, loop.height);
    this.assertUnchanged(at, start, binding === "mut");
    const i = loop.next++;
    if (i >= expectItems(start).length) {
      machine.ownership?.use(at.via, at);
      machine.closeScope(frame, loop.outer);
      return false;
    }
    const element = below(at, { kind: "elem", index: i, fixed: false });
    if (binding === "value") machine.declareValue(frame, stmt.item, machine.load(element));
    else machine.declareRef(frame, stmt.item, element);
    if (stmt.index !== null) machine.declareValue(frame, stmt.index, machine.types.int(i, frame.fn.locals.get(stmt.index).ty));
    return true;
  }

  /** The array a loop goes through. Elements that the loop gives out come from storage of its own. */
  private iterated(frame: Frame, source: Operand, mutable: boolean): Location {
    const { machine } = this;
    if (source.kind !== "move" && source.kind !== "copy") return machine.referent(frame, source, mutable);
    return machine.temporary(machine.value(frame, source), mutable);
  }

  /** The body of a loop does not add or remove elements, and changes them through a "mut" item alone. */
  private assertUnchanged(at: Location, start: Value, written: boolean): void {
    const now = readAt(at);
    const broken = written ? expectItems(now).length !== expectItems(start).length : now !== start;
    if (broken) bug(`the body of a loop over ${describeLocation(at)} changes the array`);
  }

  /** The comparisons run on the elements the target had before; the sorted array is stored once. */
  private sortBy(frame: Frame, { target, a, b, result, body }: Of<"sortBy">): void {
    const { machine } = this;
    const outer = frame.loans.length;
    const at = machine.reference(frame, machine.locate(frame, target), true);
    const before = readAt(at);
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
    machine.store(at, seq(sorted));
    machine.closeScope(frame, outer);
  }
}

function next(value: number | bigint): number | bigint {
  return typeof value === "bigint" ? value + 1n : value + 1;
}

function previous(value: number | bigint): number | bigint {
  return typeof value === "bigint" ? value - 1n : value - 1;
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
