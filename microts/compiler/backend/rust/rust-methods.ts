// The methods the body of a function calls: those of the standard library, of `heapless`, and
// of the host of the runtime crate. A program has no methods in Rust, so a name is enough to
// know which one is called. What a runtime function does is known from the operation it is
// written for: see `BodyFacts.plain`.

import type { Expr } from "./ast.ts";
import { method as methodCall } from "./build.ts";

export interface MethodEffect {
  /** How the receiver is used. A number is read, whatever the signature says. */
  readonly receiver: "shared" | "exclusive" | "value";
  /** The method can stop the program or reports to the host. */
  readonly calls: boolean;
}

const SHARED: MethodEffect = { receiver: "shared", calls: false };
const EXCLUSIVE: MethodEffect = { receiver: "exclusive", calls: false };
const VALUE: MethodEffect = { receiver: "value", calls: false };

const METHODS = {
  as_deref: SHARED,
  as_deref_mut: EXCLUSIVE,
  as_ref: SHARED,
  clear: EXCLUSIVE,
  clone: SHARED,
  cloned: VALUE,
  collect: VALUE,
  copied: VALUE,
  enumerate: VALUE,
  extend: EXCLUSIVE,
  extend_from_slice: EXCLUSIVE,
  flatten: VALUE,
  into_inner: VALUE,
  into_iter: VALUE,
  is_empty: SHARED,
  is_eq: SHARED,
  is_ge: SHARED,
  is_gt: SHARED,
  is_le: SHARED,
  is_lt: SHARED,
  is_ne: SHARED,
  is_none: SHARED,
  is_some: SHARED,
  iter: SHARED,
  iter_mut: EXCLUSIVE,
  len: SHARED,
  map: VALUE,
  pop: EXCLUSIVE,
  push: EXCLUSIVE,
  rev: VALUE,
  reverse: EXCLUSIVE,
  to_vec: SHARED,
  unwrap_or: VALUE,
  unwrap_or_default: VALUE,
  wrapping_add: SHARED,
  wrapping_mul: SHARED,
  wrapping_neg: SHARED,
  wrapping_shl: SHARED,
  wrapping_shr: SHARED,
  wrapping_sub: SHARED,
  // The host.
  log: { receiver: "exclusive", calls: true },
  now: { receiver: "shared", calls: true },
  random: { receiver: "exclusive", calls: true },
} as const satisfies Readonly<Record<string, MethodEffect>>;

export type RustMethod = keyof typeof METHODS;
type MethodCall = Extract<Expr, { readonly kind: "methodCall" }>;

/** A call in the body of a function. A method without an entry above is a type error. */
export function method(receiver: Expr, name: RustMethod, ...args: readonly Expr[]): MethodCall {
  return methodCall(receiver, name, ...args);
}

export function isMethod(expr: Expr, ...names: readonly RustMethod[]): expr is MethodCall {
  return expr.kind === "methodCall" && names.some((name) => name === expr.name);
}

/** A method without an entry can write its receiver and stop the program. */
export function methodEffect(name: string): MethodEffect {
  return Object.hasOwn(METHODS, name) ? METHODS[name as RustMethod] : { receiver: "exclusive", calls: true };
}
