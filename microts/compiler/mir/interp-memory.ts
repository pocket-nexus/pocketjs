// Storage and locations.
//
// A location is a storage slot and a resolved path: its index operands are numbers. A
// reference local holds a location, so it names the same part whatever later happens to
// the variables its place was written with, and a write through one name is seen through
// every other.

import { bug, unreachable } from "../support/assert.ts";
import type { CellId, UnitId } from "../support/ids.ts";
import type { Named } from "./interp-js.ts";
import type { Loan, MovedPart, Site } from "./interp-ownership.ts";
import { trap } from "./interp-trap.ts";
import { expectValue, isTagged, seq, some, type Value } from "./interp-value.ts";

export type Step =
  | { readonly kind: "field"; readonly name: string }
  /**
   * An element of a sequence. `fixed` says that the program names the position by a
   * constant, as a tuple field or a constant index. The ownership rules tell two
   * positions apart only then.
   */
  | { readonly kind: "elem"; readonly index: number; readonly fixed: boolean }
  | { readonly kind: "variant"; readonly name: string }
  | { readonly kind: "variantField"; readonly variant: string; readonly field: string }
  | { readonly kind: "some" }
  | { readonly kind: "inner" };

export type SlotKind =
  /** A "value" local or parameter. */
  | "local"
  /** A value that is passed by reference and has no place in the program, such as a constant. */
  | "temporary"
  | "cell"
  | "static";

/** Storage of one value. */
export class Slot {
  /** References to the slot or a part of it, in the phase "owned". */
  readonly loans: Loan[] = [];
  /** Parts whose value has left them, in the phase "owned". */
  readonly moved: MovedPart[] = [];
  /** The last assignment of the whole slot, in a run that checks identity. */
  written: Site | null = null;

  constructor(
    readonly kind: SlotKind,
    /** For messages. */
    readonly name: string,
    /** Undefined before the first write. */
    public value: Value | undefined,
    /** The instance a cell belongs to. */
    readonly owner: UnitInstance | null = null,
  ) {}
}

/** The storage of one unit instance: a slot per cell. */
export class UnitInstance {
  /** References to the instance as a whole. */
  readonly loans: Loan[] = [];
  readonly cells = new Map<CellId, Slot>();

  constructor(
    readonly unit: UnitId,
    readonly slot: number,
    readonly name: string,
  ) {}

  cell(id: CellId): Slot {
    return this.cells.get(id) ?? bug(`the unit "${this.name}" has no cell ${id}`);
  }
}

export interface Location {
  readonly root: Slot | UnitInstance;
  /** Empty for a unit instance. */
  readonly path: readonly Step[];
  /** False for a static and for everything reached through a "ref" binding. */
  readonly writable: boolean;
  /** The reference the location was reached through, in the phase "owned". */
  readonly via: Loan | null;
  /** The source name the location was reached through, in a run that checks identity. */
  readonly named?: Named;
  /** An option that is present, and whose payload is at the location: a parameter that can be absent is lent a place of the type of its payload. */
  readonly wraps?: true;
}

export function slotLocation(slot: Slot): Location {
  return { root: slot, path: [], writable: slot.kind !== "static", via: null };
}

export function below(at: Location, ...steps: readonly Step[]): Location {
  if (steps.length === 0) return at;
  const { wraps, ...inside } = at;
  if (wraps === undefined) return { ...at, path: [...at.path, ...steps] };
  const [first, ...rest] = steps;
  return first?.kind === "some" ? below(inside, ...rest) : bug(`a part of an option is selected as ${first?.kind ?? "nothing"}`);
}

export function describeLocation({ root, path }: Location): string {
  return `${root instanceof UnitInstance ? `the unit "${root.name}"` : root.name}${path.map(stepText).join("")}`;
}

function stepText(step: Step): string {
  switch (step.kind) {
    case "field":
      return `.${step.name}`;
    case "elem":
      return `[${step.index}]`;
    case "variant":
      return ` as ${step.name}`;
    case "variantField":
      return ` as ${step.variant}::${step.field}`;
    case "some":
      return "?";
    case "inner":
      return ".inner()";
    default:
      return unreachable(step, "step");
  }
}

/** The value at a location; a trap when a step selects an element outside its array or a variant that is not there. */
export function readAt(at: Location): Value {
  const { root, path } = at;
  if (root instanceof UnitInstance) return bug(`${describeLocation(at)} is storage, not a value`);
  let value = root.value ?? uninitialised(root);
  for (const step of path) value = partOf(value, step);
  return at.wraps === true ? some(value) : value;
}

/** Replaces the value at a location by rebuilding the values around it. `pass` counts the elements of each array that is copied. */
export function writeAt(at: Location, value: Value, pass: (elements: number) => void): void {
  const { root, path } = at;
  if (root instanceof UnitInstance) return bug(`a value is written over ${describeLocation(at)}`);
  root.value = path.length === 0 ? value : withPart(root.value ?? uninitialised(root), path, 0, value, pass);
}

function uninitialised(slot: Slot): never {
  return bug(`${slot.name} is used before it has a value`);
}

/** The part of a value that a step selects. */
export function partOf(value: Value, step: Step): Value {
  switch (step.kind) {
    case "field": {
      const { fields } = expectValue(value, "struct");
      return fields.get(step.name) ?? bug(`a struct has no field "${step.name}"`);
    }
    case "elem": {
      const { items } = expectValue(value, "seq");
      // A fractional or negative index has no element, like one past the end.
      return items[step.index] ?? trap("index-out-of-range", `the index ${step.index} is outside an array of length ${items.length}`);
    }
    case "variant": {
      const union = expectValue(value, "union");
      return union.variant === step.name ? union.member : wrongVariant(step.name, union.variant);
    }
    case "variantField": {
      const sum = expectValue(value, "sum");
      if (sum.variant !== step.variant) return wrongVariant(step.variant, sum.variant);
      return sum.fields.get(step.field) ?? bug(`the variant "${step.variant}" has no field "${step.field}"`);
    }
    case "some":
      if (isTagged(value, "none")) return trap("assert-present", "the value is absent");
      return expectValue(value, "some").value;
    case "inner":
      return expectValue(value, "newtype").value;
    default:
      return unreachable(step, "step");
  }
}

function wrongVariant(expected: string, found: string): never {
  return trap("assert-variant", `the value is the variant "${found}", not "${expected}"`);
}

function withPart(outer: Value, path: readonly Step[], at: number, value: Value, pass: (elements: number) => void): Value {
  const step = path[at];
  if (step === undefined) return value;
  const part = withPart(partOf(outer, step), path, at + 1, value, pass);
  switch (step.kind) {
    case "field": {
      const { fields } = expectValue(outer, "struct");
      return { kind: "struct", fields: new Map(fields).set(step.name, part) };
    }
    case "elem": {
      const { items } = expectValue(outer, "seq");
      pass(items.length);
      return seq(items.with(step.index, part));
    }
    case "variant":
      return { kind: "union", variant: step.name, member: part };
    case "variantField": {
      const { fields } = expectValue(outer, "sum");
      return { kind: "sum", variant: step.variant, fields: new Map(fields).set(step.field, part) };
    }
    case "some":
      return some(part);
    case "inner":
      return { kind: "newtype", value: part };
    default:
      return unreachable(step, "step");
  }
}
