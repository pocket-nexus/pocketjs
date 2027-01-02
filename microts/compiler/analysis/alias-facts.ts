/**
 * The results of the alias analysis, as the lowering reads them.
 *
 * An object, array or tuple is a reference in the source and an owned value of one place
 * in the output. The analysis (`analysis/alias.ts`, on the monomorphic HIR) proves that
 * the difference cannot be observed, or reports a diagnostic. These tables record how it
 * resolved each name, so that the lowering writes the same decision into MIR:
 *
 * - a local that names part of another value is a reference binding of MIR ("ref" or
 *   "mut") to the place of its initialiser;
 * - a parameter the callee writes through is a "mut" parameter, and its argument is a
 *   place, or a fresh value held in a temporary;
 * - a function whose result names part of an argument or of a module-level binding is a
 *   place function: its code returns the indices of the place and the caller builds the
 *   place;
 * - a read that takes an object out of a slot which is overwritten or removed before it
 *   is read again is the rvalue `take`.
 *
 * Every other name is an independent value; the ownership pass decides between a move and
 * a clone for it.
 */

import type { HirExpr } from "../hir/nodes.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";

/** How a local, parameter, loop variable or binder of aggregate type holds its object. */
export type LocalAliasing =
  /** The binding holds a value of its own. Every binding of a scalar or string type is one. */
  | { readonly kind: "owned" }
  /**
   * The binding is a second name for the place its initialiser names (for a `for…of`
   * variable: the current element; for an optional-chain binder: the payload of the base).
   * `written`: something is written through the binding, so it is a "mut" binding.
   * `optional`: the binding has an option type and names a place only when it is present
   * (`const a = xs[i]`, `const a = xs.find(p)`, the result of an optional place function).
   * The lowering keeps the indices of the place and a presence flag, and a narrowed use
   * of the binding is the place.
   */
  | { readonly kind: "alias"; readonly written: boolean; readonly optional: boolean };

/** How an argument reaches a parameter. */
export type ParamMode =
  /** An independent value. Whether it is moved, lent or cloned is the ownership pass's decision. */
  | "value"
  /**
   * The callee writes through the parameter: the argument is the caller's place, or a fresh
   * value held in a temporary. For a parameter of option type the callee receives a presence
   * flag and the place of the payload; the caller passes a temporary when the argument is
   * absent, so `p ??= v` in the callee never reaches the caller's variable.
   */
  | "mut";

/** One step from the root of a returned place. Field names are part of the shape; indices are returned. */
export type PlaceStep =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "tupleField"; readonly index: number }
  /** An element of an array; the function returns its index. */
  | { readonly kind: "elem" }
  /** A property selected by an enum value (`keyedField`); the function returns the key. */
  | { readonly kind: "keyed" }
  /** The payload of a present option. */
  | { readonly kind: "some" }
  /** The payload of one member of a union. `name` is the text form of the member's discriminant (`String(tag)`). */
  | { readonly kind: "variant"; readonly name: string };

export type PlaceRoot =
  /** The argument for the parameter at this position. */
  | { readonly kind: "param"; readonly index: number }
  /** A module-level binding. */
  | { readonly kind: "global"; readonly def: DefId };

/** What the result of a function is to its caller. */
export type ResultAliasing =
  /** An independent value. */
  | { readonly kind: "value" }
  /**
   * A place below `root`, the same sequence of steps at every `return`. `optional`: some
   * `return` yields an absent value, and the function's result type is an option.
   * `return this` and `return parameter` have no step.
   */
  | { readonly kind: "place"; readonly root: PlaceRoot; readonly steps: readonly PlaceStep[]; readonly optional: boolean };

/** How an expression that reads a place of aggregate type in a value position obtains the value. */
export type ReadKind =
  /** Reads the value; the place keeps it. */
  | "read"
  /** Takes the value out; the place is overwritten or removed before it is read again. */
  | "take"
  /**
   * The value of an assignment to an element (`xs[i] = xs[xs.length - 1]`), which appends when
   * `i` is the length. It is a "take" where the assignment replaces an element, and a "read"
   * where it appends: the elements that follow have other positions in the two cases.
   */
  | "takeToReplace";

/** A variable of a function, or a module-level binding. */
export type StorageName = { readonly kind: "local"; readonly local: LocalId } | { readonly kind: "global"; readonly def: DefId };

export interface AliasFacts {
  /** For every local of the program. */
  local(local: LocalId): LocalAliasing;
  /**
   * The initialiser of a module-level constant that stands for the place its initialiser names
   * (`const first = table.rows[0]!`): the constant has no storage, and a use of it is a use of
   * that place. Null for a constant that holds a value.
   */
  modulePlace(def: DefId): HirExpr | null;
  /** The mode of a parameter of a function, method, constructor or lambda definition. */
  paramMode(fn: DefId, index: number): ParamMode;
  /**
   * The mode of one argument of a `call` node. For a call through a closure class it is
   * "mut" when any member of the class writes through that parameter. The mode of an
   * argument of an intrinsic follows from `IntrinsicInfo.mutates` and is not recorded here.
   */
  argMode(call: ExprId, index: number): ParamMode;
  /**
   * How a static lambda reaches a captured variable: "mut" when the lambda assigns it or
   * writes through it, or when it is assigned while the lambda is in use.
   */
  captureMode(lambda: DefId, local: LocalId): ParamMode;
  /**
   * The code of an escaping lambda writes its environment: it assigns a captured variable
   * that lives there, or writes through a captured aggregate. Such a closure is called
   * through a "mut" place, and its value is an aggregate for the analysis.
   */
  writesEnvironment(lambda: DefId): boolean;
  /**
   * Whether two names of one function can lead to one array of a caller, where something is
   * written through one of them: `update(rows[0]!)` of a function that also runs over `rows`.
   * No statement of the function reads a slot another name writes, but a loop that holds the
   * whole elements of the array is not valid in it.
   */
  sharesArray(a: StorageName, b: StorageName): boolean;
  /** The result of a definition called directly. */
  result(fn: DefId): ResultAliasing;
  /**
   * The result of one `call` node: the callee's `result` for a direct call of a place
   * function, and a value for a call through a closure class (the value form of a place
   * function reads the place).
   */
  callResult(call: ExprId): ResultAliasing;
  /** For a place expression of aggregate type read as a value. */
  read(expr: ExprId): ReadKind;
  /**
   * For a place expression whose object is used after other code has run: the iterable of a
   * `for…of`, the array of an intrinsic with callbacks, the object of a method call, a field
   * or an index whose other operands can write. "place": it stays the same place, which is
   * named once and used in place. "value": the place is replaced in the meantime
   * (`for (const x of xs) { xs = []; }`), so the object is read as a value (`read`) into a
   * temporary before the other code runs.
   */
  hold(expr: ExprId): "place" | "value";
}
