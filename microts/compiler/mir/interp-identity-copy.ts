// Copies of a value that are objects of their own, for the identity check.

import { bug, unreachable } from "../support/assert.ts";
import { type AnyJsObject, isSame, JsArray, JsRecord } from "./interp-js.ts";
import type { Value } from "./interp-value.ts";

/**
 * The value with new objects, except where `isKept` holds for the one that is there. Where a
 * value differs from its object, the new one differs from its own in the same way.
 */
export function renewed(value: Value, isKept: (js: AnyJsObject | undefined) => boolean = () => false): Value {
  if (typeof value !== "object" || value.meant !== undefined) return value;
  const inner = (part: Value): Value => renewed(part, isKept);
  /** The part of the new object where the old one has `theirs`; `fresh` is the copy of `own`. */
  const meant = (own: Value | undefined, theirs: Value, fresh: Value | undefined): Value => (own !== undefined && fresh !== undefined && isSame(own, theirs) ? fresh : inner(theirs));
  switch (value.kind) {
    case "seq": {
      const { js, items: old } = value;
      if (isKept(js)) return value;
      const items = old.map(inner);
      if (js === undefined || js.items === old) return { kind: "seq", items, js: new JsArray(items, js) };
      return { kind: "seq", items, js: new JsArray(js.items.map((theirs, i) => meant(old[i], theirs, items[i])), js) };
    }
    case "struct":
    case "sum": {
      const { js, fields: old } = value;
      if (isKept(js)) return value;
      const fields = new Map([...old].map(([name, part]) => [name, inner(part)]));
      if (js === undefined || js.fields === old) return { ...value, fields, js: new JsRecord(fields, js) };
      return { ...value, fields, js: new JsRecord(new Map([...js.fields].map(([name, theirs]) => [name, meant(old.get(name), theirs, fields.get(name))])), js) };
    }
    case "union":
      return { ...value, member: inner(value.member) };
    case "some":
      return { kind: "some", value: inner(value.value) };
    case "newtype":
      return { kind: "newtype", value: inner(value.value) };
    case "unit":
    case "none":
    case "enum":
    case "unitref":
      return value;
    default:
      return unreachable(value, "value");
  }
}

/**
 * A value of another type as the object it was made from. Where the two have parts that are
 * not one in JavaScript the value stays an object of its own. An option, a union and a
 * newtype around the object have no identity, so each side is looked through them.
 */
export function sameObject(value: Value, from: Value): Value {
  if (typeof value !== "object" || typeof from !== "object" || value.meant !== undefined) return value;
  if (from.meant !== undefined) return sameObject(value, from.meant.value);
  if (from.kind === "some" || from.kind === "newtype") return sameObject(value, from.value);
  if (from.kind === "union") return sameObject(value, from.member);
  switch (value.kind) {
    case "some":
    case "newtype":
      return { ...value, value: sameObject(value.value, from) };
    case "union":
      return { ...value, member: sameObject(value.member, from) };
    case "struct": {
      if (from.kind !== "struct" || from.js === undefined) return value;
      const { js } = from;
      return [...value.fields].every(([name, part]) => isSame(part, js.fields.get(name) ?? { kind: "none" })) ? { ...value, js } : value;
    }
    case "seq": {
      if (from.kind !== "seq" || from.js === undefined) return value;
      const { js } = from;
      return value.items.length === js.items.length && value.items.every((item, i) => isSame(item, js.items[i] ?? item)) ? { ...value, js } : value;
    }
    case "sum":
    case "unit":
    case "none":
    case "enum":
    case "unitref":
      return value;
    default:
      return unreachable(value, "value");
  }
}

/**
 * The copies of one value that a fill stores, one for each position. The fill can be applied
 * to two contents of an array, which then hold the same copies.
 */
export class Filling {
  /** What the operation gets: a value that no element was before. */
  readonly value: Value;
  private readonly copies = new Map<number, Value>();

  constructor(value: Value) {
    this.value = typeof value === "object" ? { ...value } : value;
  }

  /** The array the operation made, with a copy at each position it filled. */
  apart(array: Value): Value {
    if (typeof this.value !== "object") return array;
    if (typeof array !== "object" || array.kind !== "seq") return bug("a fill gives no array");
    return { ...array, items: array.items.map((item, i) => (item === this.value ? this.copyAt(i) : item)) };
  }

  private copyAt(position: number): Value {
    let copy = this.copies.get(position);
    if (copy === undefined) {
      copy = renewed(this.value);
      this.copies.set(position, copy);
    }
    return copy;
  }
}
