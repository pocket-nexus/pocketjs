// Places of the output: an expression that names storage.

import type { Expr } from "./ast.ts";
import { deref, refMut } from "./build.ts";
import { variableOf } from "./rust-walk.ts";

/** A place, which a position can look at where the temporary held a copy. */
export function isPlace(expr: Expr): boolean {
  switch (expr.kind) {
    case "path":
      return true;
    case "field":
    case "tupleField":
    case "index":
      return isPlace(expr.object);
    case "unary":
      return expr.op === "*";
    // Every other expression is a value.
    default:
      return false;
  }
}

/** The variable a place is a part of. */
export function rootOf(place: Expr): string | null {
  switch (place.kind) {
    case "field":
    case "tupleField":
    case "index":
      return rootOf(place.object);
    case "unary":
      return place.op === "*" ? rootOf(place.expr) : null;
    // A variable, or a value that is no part of one.
    default:
      return variableOf(place);
  }
}

/** The place is an element, or a part of one: to find it can stop the program. */
export function isElement(place: Expr): boolean {
  switch (place.kind) {
    case "index":
      return true;
    case "field":
    case "tupleField":
      return isElement(place.object);
    case "unary":
      return isElement(place.expr);
    // Every other place is a variable, or the referent of a value.
    default:
      return false;
  }
}

/** One place, written without an evaluation that could differ between two times. */
export function samePlace(a: Expr, b: Expr): boolean {
  switch (a.kind) {
    case "path":
      return b.kind === "path" && variableOf(a) !== null && variableOf(a) === variableOf(b);
    case "field":
      return b.kind === "field" && a.name === b.name && samePlace(a.object, b.object);
    case "tupleField":
      return b.kind === "tupleField" && a.index === b.index && samePlace(a.object, b.object);
    case "index":
      return b.kind === "index" && samePlace(a.object, b.object) && samePlace(a.index, b.index);
    case "unary":
      return a.op === "*" && b.kind === "unary" && b.op === "*" && samePlace(a.expr, b.expr);
    case "cast":
      return b.kind === "cast" && a.ty === b.ty && samePlace(a.expr, b.expr);
    case "lit":
      return b.kind === "lit" && a.lit.kind === "int" && b.lit.kind === "int" && a.lit.value === b.lit.value;
    // Every other expression can have another value the second time.
    default:
      return false;
  }
}

/** The place a reference leads to. A variable that stands for a reference has it behind a `*`. */
export function referent(reference: Expr): Expr {
  return reference.kind === "ref" ? reference.expr : deref(reference);
}

/** An exclusive reference to a place, where rustc lends a reference on. */
export function exclusiveTo(place: Expr): Expr {
  return place.kind === "unary" && place.op === "*" && variableOf(place.expr) !== null ? place.expr : refMut(place);
}

/** The place as the receiver of a method or of a field, which follow a reference. */
export function receiverOf(place: Expr): Expr {
  return place.kind === "unary" && place.op === "*" && variableOf(place.expr) !== null ? place.expr : place;
}
