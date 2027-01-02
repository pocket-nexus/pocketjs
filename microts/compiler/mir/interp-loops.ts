// The turns of a loop: what is evaluated before the first one, and what each of them declares.

import { bug, unreachable } from "../support/assert.ts";
import { type Frame, localName, type Machine } from "./interp-machine.ts";
import { below, describeLocation, type Location, readAt } from "./interp-memory.ts";
import { expectItems, expectNumeric, type Value } from "./interp-value.ts";
import type { MirStmt, Operand } from "./nodes.ts";

type Of<K extends MirStmt["kind"]> = Extract<MirStmt, { readonly kind: K }>;

/** A loop that is running. */
export type Loop =
  | { readonly kind: "loop"; readonly stmt: Of<"loop"> }
  /** `next`: the number of the turn that comes, if there is one. */
  | { readonly kind: "forRange"; readonly stmt: Of<"forRange">; next: number | bigint; readonly first: number | bigint; readonly end: number | bigint }
  /** `start`: the array before the first turn. `outer`, `height`: the references of the frame before the loop, and before a turn. */
  | { readonly kind: "forEach"; readonly stmt: Of<"forEach">; next: number; readonly at: Location; readonly start: Value; readonly outer: number; readonly height: number };

export class Loops {
  constructor(private readonly machine: Machine) {}

  /** Null when the loop has no turn. */
  range(frame: Frame, stmt: Of<"forRange">): Loop | null {
    const first = expectNumeric(this.machine.value(frame, stmt.from));
    const end = expectNumeric(this.machine.value(frame, stmt.to));
    const loop: Loop = { kind: "forRange", stmt, next: stmt.reverse ? previous(end) : first, first, end };
    return this.turn(frame, loop) ? loop : null;
  }

  /** Null when the loop has no turn. */
  each(frame: Frame, stmt: Of<"forEach">): Loop | null {
    const { machine } = this;
    const { source, item } = stmt;
    const { binding, ty } = frame.fn.locals.get(item);
    const outer = frame.loans.length;
    const at = this.iterated(frame, source, binding === "mut");
    const given = source.kind === "move" || source.kind === "copy";
    if (machine.ownership !== null && binding === "value" && !given && !machine.types.copyable(ty)) {
      machine.ownership.violation(`the loop lends the elements of ${describeLocation(at)}, and ${localName(frame.fn, item)} owns one: the output would need a clone`);
    }
    const start = machine.inspect(at);
    expectItems(start);
    const loop: Loop = { kind: "forEach", stmt, next: 0, at, start, outer, height: frame.loans.length };
    return this.turn(frame, loop) ? loop : null;
  }

  /** Declares the locals of the next turn. False when there is none: then the loop has ended. */
  turn(frame: Frame, loop: Loop): boolean {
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
    // Each turn reads the length and the element of the array.
    machine.identity?.length(machine.identity.read(at), at);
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
    if (source.kind !== "move" && source.kind !== "copy") {
      const at = machine.referent(frame, source, mutable);
      return machine.identity?.named(at, false) ?? at;
    }
    return machine.temporary(machine.value(frame, source), mutable);
  }

  /** The body of a loop does not add or remove elements, and changes them through a "mut" item alone. */
  private assertUnchanged(at: Location, start: Value, written: boolean): void {
    const now = readAt(at);
    const broken = written ? expectItems(now).length !== expectItems(start).length : now !== start;
    if (broken) bug(`the body of a loop over ${describeLocation(at)} changes the array`);
  }
}

function next(value: number | bigint): number | bigint {
  return typeof value === "bigint" ? value + 1n : value + 1;
}

function previous(value: number | bigint): number | bigint {
  return typeof value === "bigint" ? value - 1n : value - 1;
}
