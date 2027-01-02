// The values and places of the machine in `alias-machine.ts`, and the operators on them.

import type { DefId, LocalId } from "../../../microts/compiler/support/ids.ts";

/** An array, an object, a function with the frame it was created in, or a scalar. `null` is an absent value. */
export type Value = number | boolean | null | typeof TAKEN | Value[] | Instance | Fn;
export const TAKEN = Symbol("taken");

export class Instance {
  constructor(readonly fields: Map<string, Value>) {}
}

export class Fn {
  constructor(
    readonly def: DefId,
    readonly frame: Frame | null,
    /** The frame is an environment with values of its own: a copy of the function has another one. */
    readonly isStored: boolean,
  ) {}
}

export interface Cell {
  value: Value;
}

/** A path from a cell. It is followed at every use, so it denotes the slot and not the object in it. */
export interface Place {
  readonly root: Cell;
  readonly steps: readonly (string | number)[];
}

export interface Frame {
  readonly places: Map<LocalId, Place>;
  readonly parent: Frame | null;
}

/** The program stops as JavaScript would, or where JavaScript would make a hole in an array. */
export class Stopped extends Error {}

/** The element after the last one. */
export function isAppend({ root, steps }: Place): boolean {
  const array = steps.length === 0 ? null : read({ root, steps: steps.slice(0, -1) });
  return Array.isArray(array) && array.length === steps.at(-1);
}

export function unsupported(what: string): never {
  throw new Error(`${what} is not supported`);
}

export function cell(value: Value): Place {
  return { root: { value }, steps: [] };
}

export function below({ root, steps }: Place, step: string | number): Place {
  return { root, steps: [...steps, step] };
}

export function read(place: Place): Value {
  const value = peek(place);
  if (value === TAKEN) throw new Error("a value is read after it has been taken");
  return value;
}

/** What is at the place; `TAKEN` also below a value that was taken. */
export function peek({ root, steps }: Place): Value {
  let at = root.value;
  for (const step of steps) {
    if (at === TAKEN) return TAKEN;
    if (Array.isArray(at) && typeof step === "number") at = at[step] ?? null;
    else if (at instanceof Instance && typeof step === "string") at = at.fields.get(step) ?? null;
    else throw new Stopped("an absent value is used");
  }
  return at;
}

export function write({ root, steps }: Place, value: Value): void {
  const last = steps.at(-1);
  if (last === undefined) {
    root.value = value;
    return;
  }
  const around = read({ root, steps: steps.slice(0, -1) });
  if (around instanceof Instance && typeof last === "string") around.fields.set(last, value);
  else if (Array.isArray(around) && typeof last === "number" && last >= 0 && last <= around.length) around[last] = value;
  else throw new Stopped("a write outside the array");
}

export function elements(place: Place): Value[] {
  const value = read(place);
  if (!Array.isArray(value)) throw new Stopped("an absent value is used");
  return value;
}

/** An element or a field that was taken and not written again makes the copy fail, unless the copy may have the same hole. */
export function copy(value: Value, withHoles = false): Value {
  if (value === TAKEN && !withHoles) throw new Error("a value is copied after it has been taken");
  if (Array.isArray(value)) return value.map((element) => copy(element, withHoles));
  if (value instanceof Fn && value.isStored && value.frame !== null) return new Fn(value.def, { places: new Map([...value.frame.places].map(([local, place]) => [local, cell(copy(read(place), withHoles))])), parent: null }, true);
  return value instanceof Instance ? new Instance(new Map([...value.fields].map(([name, field]) => [name, copy(field, withHoles)]))) : value;
}

export function binary(op: string, left: number, right: number): Value {
  switch (op) {
    case "add":
      return left + right;
    case "sub":
      return left - right;
    case "mul":
      return left * right;
    case "lt":
      return left < right;
    case "le":
      return left <= right;
    case "gt":
      return left > right;
    case "ge":
      return left >= right;
    case "eq":
      return left === right;
    case "ne":
      return left !== right;
    default:
      return unsupported(op);
  }
}
