// The form of a function the alias analysis works on: a control-flow graph of operations
// on objects, in evaluation order. `alias-build.ts` makes it from HIR. Scalars and strings
// appear only where they matter to an object: as the slot a write changes, and as the
// position of an element.
//
// The bodies of inline lambdas are part of the graph, at the intrinsic that calls them.

import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { Mark } from "./alias-marks.ts";
import type { Root } from "./alias-paths.ts";

/** An integer expression as the position of an element. */
export type IndexExpr =
  /** `base + offset`, or the constant `offset` when `base` is null. */
  | { readonly kind: "affine"; readonly base: LocalId | null; readonly offset: number }
  /** `array.length + offset`. */
  | { readonly kind: "length"; readonly array: Ref; readonly offset: number }
  /** The position `offset` elements before the last one of the array it is used on. */
  | { readonly kind: "end"; readonly offset: number }
  /** A number that is not below `value`: what a search gives, which is -1 where nothing is found. */
  | { readonly kind: "least"; readonly value: number }
  /** A position that counts from the end when it is negative. */
  | { readonly kind: "eitherEnd"; readonly position: IndexExpr }
  /** The value of an expression that is none of these: it cannot be told from another one. */
  | { readonly kind: "computed" }
  | { readonly kind: "unknown" };

export type RefStep =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "tupleField"; readonly index: number }
  | { readonly kind: "elem"; readonly index: IndexExpr }
  | { readonly kind: "keyed"; readonly key: IndexExpr }
  | { readonly kind: "some" }
  | { readonly kind: "variant"; readonly name: string }
  | { readonly kind: "length" }
  /** Whether the place holds a value: what a comparison with `undefined` reads. */
  | { readonly kind: "presence" };

/** What a conversion makes of an object: a value of another type for the same source object. */
export type Conversion =
  | "none"
  /** To an object type with fewer properties, somewhere in the type. */
  | "narrower"
  /** To a union of some of the members; a property below is the property of the same object. */
  | "subset"
  | "other";

/** A place expression of the source, or a value in flight, whose root is a temporary. */
export interface Ref {
  readonly root: Root;
  readonly steps: readonly RefStep[];
  /** The type of the expression is an option because it can name nothing (`xs[i]`); the steps lead to the payload. */
  readonly lifted: boolean;
  readonly conversion: Conversion;
  /** The expressions that read the place; `AliasFacts.read` answers for each of them. */
  readonly exprs: readonly ExprId[];
}

/** How the second name of an object came about, for the related span of a diagnostic. */
export type Origin = "initialised" | "assigned" | "stored" | "captured" | "passed" | "filled" | "copied" | "returned" | "alternative" | "chosen";

interface OpBase {
  readonly span: Span;
}

/** Reads a place without giving its object a name. */
export interface ReadOp extends OpBase {
  readonly kind: "read";
  readonly place: Ref;
}

/** A variable begins to exist, or a temporary holds a new object. */
export interface FreshOp extends OpBase {
  readonly kind: "fresh";
  readonly local: LocalId;
}

/** A temporary gets the value of a place. */
export interface CopyOp extends OpBase {
  readonly kind: "copy";
  readonly local: LocalId;
  readonly src: Ref;
  readonly origin: Origin;
  /** The value is the left side of `a ?? b`, which the temporary gets where it is present. */
  readonly hasDefault: boolean;
}

/** A variable is initialised with an object. */
export interface BindOp extends OpBase {
  readonly kind: "bind";
  readonly local: LocalId;
  readonly src: Ref;
}

/** A slot gets a value. */
export interface StoreOp extends OpBase {
  readonly kind: "store";
  readonly dst: Ref;
  /** Null for a value that holds no object, and for a new object that nothing else names. */
  readonly src: Ref | null;
  readonly origin: Origin;
  /** The slot holds no object: a number, a string. */
  readonly scalar: boolean;
  /** `place ??= value`, where the place is absent: the variable keeps naming what it names. */
  readonly fill: boolean;
  /** The slot is new: nothing names what it held. */
  readonly init: boolean;
  /** The integer the slot gets, where a later read of it can be a position. */
  readonly number?: IndexExpr;
}

/** A closure value gets a captured variable in its environment. */
export interface CaptureOp extends OpBase {
  readonly kind: "capture";
  readonly closure: LocalId;
  readonly captured: LocalId;
  readonly src: Ref;
}

/** An integer or enum variable gets a value. */
export interface SetIndexOp extends OpBase {
  readonly kind: "setIndex";
  readonly local: LocalId;
  readonly value: IndexExpr;
}

/** A temporary gets the integer, or the member of an enum, that a place holds now. Nothing else assigns the temporary. */
export interface SnapshotOp extends OpBase {
  readonly kind: "snapshot";
  readonly local: LocalId;
  readonly place: Ref;
}

/** What a comparison with a constant says about a variable. */
export type Bound = { readonly kind: "least" | "most" | "not"; readonly value: number };

/** The path goes on only where the integer variable has such a value. */
export interface BoundOp extends OpBase {
  readonly kind: "bound";
  readonly local: LocalId;
  readonly bound: Bound;
}

/**
 * A variable that is assigned once gets what is at a position of an array. A position below 0
 * has no element, so where the variable is known to hold one the position is not below 0.
 */
export interface ElementOp extends OpBase {
  readonly kind: "element";
  readonly local: LocalId;
  readonly position: IndexExpr;
}

/** The path goes on only where the variable of an `ElementOp` holds an element. */
export interface PresentOp extends OpBase {
  readonly kind: "present";
  readonly local: LocalId;
}

/** A temporary names a place while other operands are evaluated, or during a loop. */
export interface HoldOp extends OpBase {
  readonly kind: "hold";
  readonly local: LocalId;
  readonly place: Ref;
}

/** An operation that changes which elements an array has. */
export type Edit =
  /** Appends one element, which a following store writes. */
  | { readonly kind: "append" }
  | { readonly kind: "pop" }
  | { readonly kind: "shift" }
  /** Inserts `count` elements before the position; null for an unknown number. */
  | { readonly kind: "insert"; readonly at: IndexExpr; readonly count: number | null }
  /**
   * Removes `count` elements from the position on and puts `inserted` others there; null for
   * an unknown number. `range`: the result is the array of the removed elements. Otherwise it
   * is the one element, and nothing is removed when the position is outside the array.
   */
  | { readonly kind: "remove"; readonly at: IndexExpr; readonly count: number | null; readonly inserted: number | null; readonly range: boolean }
  | { readonly kind: "clear" }
  | { readonly kind: "truncate" }
  | { readonly kind: "reverse" }
  /** Any other order. */
  | { readonly kind: "permute" };

export interface EditOp extends OpBase {
  readonly kind: "edit";
  readonly array: Ref;
  readonly edit: Edit;
  /** The temporary that receives the removed element or elements. */
  readonly result: LocalId | null;
}

/** What one call does, shared by the operations of its arguments and the call itself. */
export interface CallInfo {
  /** The `call` node, or the intrinsic that calls a function value. */
  readonly expr: ExprId;
  /** Every definition the call can run. */
  readonly targets: readonly DefId[];
  /** The one definition named at the call: its result can be a place. */
  readonly direct: DefId | null;
  /** The temporaries of the arguments that hold objects, by position. */
  readonly args: (LocalId | null)[];
  /** The positions that integer arguments are. */
  readonly indices: (IndexExpr | null)[];
  /** The positions whose argument is not known to be present. */
  readonly unsure: number[];
  /** The closure value a dynamic callee is; null for a static one and for the running closure. */
  env: LocalId | null;
  /**
   * The static lambdas the call runs: the callee, and the arguments. Their captured
   * variables are variables of this function, or foreign to it when a parameter stands for them.
   */
  readonly lambdas: readonly { readonly def: DefId; readonly foreign: boolean }[];
  /** The captured variables of `lambdas` that hold objects, and the temporaries that stand for them during the call. */
  readonly captures: { readonly local: LocalId; readonly temp: LocalId }[];
  /** A function argument can run any number of times. */
  readonly repeats: boolean;
  readonly result: LocalId;
}

export interface ArgOp extends OpBase {
  readonly kind: "arg";
  readonly call: CallInfo;
  readonly slot: { readonly kind: "param"; readonly index: number } | { readonly kind: "capture"; readonly captured: LocalId } | { readonly kind: "env" };
  readonly local: LocalId;
  readonly src: Ref;
  /** The argument is chosen from several objects. */
  readonly chosen: boolean;
}

export interface CallOp extends OpBase {
  readonly kind: "call";
  readonly call: CallInfo;
}

export interface ReturnOp extends OpBase {
  readonly kind: "return";
  /** Null when the result holds no object. */
  readonly src: Ref | null;
  readonly absent: boolean;
}

/** The comparator of an in-place sort begins or ends to run: nothing but its two parameters may touch the array, whose elements are on their way. */
export interface SortingOp extends OpBase {
  readonly kind: "sorting";
  /** The temporary that holds the array; the parameters name elements through it. */
  readonly array: LocalId;
  readonly begins: boolean;
}

/** What the source knows at this point; it does nothing to an object. */
export interface MarkOp extends OpBase {
  readonly kind: "mark";
  readonly mark: Mark;
  /** The function or inline lambda whose code it is in. */
  readonly owner: DefId;
}

export type Op = MarkOp | ReadOp | FreshOp | CopyOp | BindOp | StoreOp | CaptureOp | SetIndexOp | SnapshotOp | BoundOp | ElementOp | PresentOp | HoldOp | EditOp | ArgOp | CallOp | ReturnOp | SortingOp;

export interface Block {
  readonly ops: Op[];
  readonly successors: number[];
  /** Some path through the block comes back to it. */
  loopHead: boolean;
}

/** One function, without the lambdas that are functions of their own. */
export interface Body {
  readonly def: DefId;
  /** Block 0 is the entry. */
  readonly blocks: readonly Block[];
  /** The block every `return` and the end of the function lead to. It has no operation. */
  readonly exit: number;
  /** The definitions whose variables the activation holds: the function and its inline lambdas. */
  readonly owners: ReadonlySet<DefId>;
  /** The roots other than variables of the activation that the operations name. */
  readonly shared: ReadonlySet<Root>;
}
