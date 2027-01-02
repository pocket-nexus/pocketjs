// What a run that checks identity knows of JavaScript: its objects, and the value it has where
// the interpreter has another one. interp-identity.ts says how the two are kept.

import { unreachable } from "../support/assert.ts";
import type { Site } from "./interp-ownership.ts";
import type { Value } from "./interp-value.ts";

/** An object of JavaScript. Two values with one of these stand for one object. */
abstract class JsObject<Key> {
  /** The last write of each part since the last one of the whole. */
  private parts: Map<Key, Site | null> | null = null;
  /** The last write of the object as a whole, such as a change of the length. */
  private whole: Site | null = null;

  /** `like`: the object this one is a copy of, whose writes gave the parts their values. */
  constructor(like?: JsObject<Key>) {
    if (like === undefined) return;
    this.parts = like.parts === null ? null : new Map(like.parts);
    this.whole = like.whole;
  }

  wrote(key: Key, site: Site | null): void {
    this.parts ??= new Map();
    this.parts.set(key, site);
  }

  wroteAll(site: Site | null): void {
    this.parts = null;
    this.whole = site;
  }

  /** The write that gave a part its value, or the object its length for no key; null when nothing wrote it since the object was made. */
  writeOf(key?: Key): Site | null {
    return (key === undefined ? null : this.parts?.get(key)) ?? this.whole;
  }
}

/** An object, or the environment of a closure. An aggregate among the fields stands for the object it carries; what it holds itself is not looked at. */
export class JsRecord extends JsObject<string> {
  constructor(
    public fields: ReadonlyMap<string, Value>,
    like?: JsRecord,
  ) {
    super(like);
  }
}

/** An array or a tuple. Its elements are as the fields of a record. */
export class JsArray extends JsObject<number> {
  constructor(
    public items: readonly Value[],
    like?: JsArray,
  ) {
    super(like);
  }
}

export type AnyJsObject = JsRecord | JsArray;

/** Why a value is not the one JavaScript has. */
export interface Cause {
  /** "taken": the value left its place, and JavaScript still has it there. */
  readonly how: "written" | "taken";
  readonly site: Site | null;
}

/** On a value that is not the one JavaScript has at its place. */
export interface Meant {
  readonly value: Value;
  readonly cause: Cause;
}

/**
 * A name of the source that the lowering made a reference: what the name holds in JavaScript.
 * A write of the whole place through the name is an assignment of a variable that the name
 * stands for, which changes it.
 */
export interface Named {
  held: Value;
  /** The steps of the location that lead to what the name holds. */
  readonly depth: number;
}

/** The value JavaScript has where the interpreter has `value`. */
export function meaningOf(value: Value): Value {
  return typeof value === "object" && value.meant !== undefined ? value.meant.value : value;
}

/** Whether two values are one in JavaScript: equal scalars, or the same object. What an object holds is not compared. */
export function isSame(a: Value, b: Value): boolean {
  if (a === b) return true;
  const [left, right] = [meaningOf(a), meaningOf(b)];
  if (typeof left !== "object" || typeof right !== "object") return Object.is(left, right) || (isAround(left) && isSame(left.value, right)) || (isAround(right) && isSame(left, right.value));
  // After a conversion one side can have a form around the object that the other has not.
  if (left.kind !== right.kind && left.kind !== "none" && right.kind !== "none") {
    if (isAround(left)) return isSame(left.value, right);
    if (isAround(right)) return isSame(left, right.value);
    if (left.kind === "union") return isSame(left.member, right);
    if (right.kind === "union") return isSame(left, right.member);
  }
  switch (left.kind) {
    case "unit":
    case "none":
      return right.kind === left.kind;
    case "enum":
      return right.kind === "enum" && right.variant === left.variant;
    case "some":
      return right.kind === "some" && isSame(left.value, right.value);
    case "newtype":
      return right.kind === "newtype" && isSame(left.value, right.value);
    case "union":
      return right.kind === "union" && right.variant === left.variant && isSame(left.member, right.member);
    case "seq":
    case "struct":
    case "sum":
      return right.kind === left.kind && right.js === left.js;
    case "unitref":
      return right.kind === "unitref" && right.unit === left.unit && right.slot === left.slot;
    default:
      return unreachable(left, "value");
  }
}

function isAround(value: Value): value is Extract<Value, { readonly kind: "some" | "newtype" }> {
  return typeof value === "object" && (value.kind === "some" || value.kind === "newtype");
}
