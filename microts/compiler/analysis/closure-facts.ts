/**
 * The results of the closure analysis (`analysis/closures.ts`), as the alias analysis and
 * the lowering to MIR read them. The input is a monomorphic program, and every id below is
 * an id of that program.
 *
 * **Static and dynamic function values.** A function value either exists at run time or it
 * does not. A static one does not: the analysis knows the definition at every use, and the
 * code of the definition takes the captured variables as leading parameters. A dynamic one
 * is a value of the sum type of its closure class.
 *
 * **Uses that keep a function value static.** The value is an expression that names a
 * function: a `lambda` node, an `fnRef`, a parameter, or a binding that is never reassigned
 * and is initialised from one of these. It stays static while every use is one of:
 * - the callee of a `call`;
 * - the argument of a call of a known definition at a non-escaping parameter;
 * - the argument of an intrinsic at a position of `IntrinsicInfo.callbacks`;
 * - the initialiser of such a binding, when every use of the binding is in this list.
 * Every other use makes it escape: it is stored, returned, assigned, compared, converted,
 * tested, selected by a conditional, given to an extern function, to a dialect operation, to
 * another intrinsic position, or to a call through a function value. A captured parameter
 * escapes with the lambda that captures it. An async lambda escapes, because its body can run
 * after the call that started it has returned.
 *
 * **Non-escaping parameters.** A parameter whose type is a function type, of a definition
 * that is not async and that code outside the program does not call, all of whose uses are in
 * the list above. The set is the greatest one with this property, so a parameter a recursive
 * function passes to itself is a member. Two rules remove members afterwards:
 * - a parameter no call binds statically (a function reached through closure classes only) is
 *   an ordinary value;
 * - a lambda that captures a non-escaping parameter `q` and is the argument at `p`, where the
 *   binding of `p` in turn determines that of `q`, would be specialised without end
 *   (`rec(n - 1, (x) => f(x) + 1)` inside `rec(n, f)`). Such a lambda escapes, and `q` with
 *   it. What remains has a finite set of bindings, whose nesting is bounded by the number of
 *   parameters of the program, so no numeric limit is needed.
 *
 * **After the closure exists.** An event `e` can happen after the evaluation `c` of a lambda
 * node, for a variable `v`, when there is a path in the control flow of the function that
 * owns `v` from `c` to `e` which does not pass the creation of a new `v`:
 * - expressions are evaluated in JavaScript order; the operands of `?:`, `&&`, `||`, `??` and
 *   `?.` are branches; a loop has an edge from its end to its start; a condition is not
 *   evaluated, so both of its branches are possible;
 * - a block creates its variables when it is entered, a `for…of` its variable for every
 *   element, and a `for` statement copies the variables of its header after the header and
 *   after every round, before the step;
 * - the body of a static or inline lambda happens at the call that runs it: once for a
 *   callee, any number of times for an argument. Two lambdas given to one call run in any
 *   order and interleaved;
 * - the body of an escaping lambda happens at any time after its creation.
 * The initialisation of a variable by its `let` counts as an assignment: it happens after the
 * closure exists when a hoisted function was stored above the declaration.
 */

import type { ClosureId, DefId, ExprId, IndexVec, LocalId, ShapeId } from "../support/ids.ts";

// ------------------------------------------------------------------------------------
// Lambdas
// ------------------------------------------------------------------------------------

export type LambdaKind =
  /** The one `lambda` node of the definition is an argument at a callback position of an intrinsic: the body is expanded there. */
  | "inline"
  /** No run-time value; the code takes the captured variables as leading parameters. */
  | "static"
  /** A member of a closure class; the environment holds the captured values. */
  | "escaping";

export type CaptureStorage =
  /** Static and inline lambdas: the capture is the variable itself (its cell, when it is promoted). */
  | "variable"
  /** The environment holds the value the variable has when the closure is created; nothing assigns the variable later. */
  | "copy"
  /**
   * The variable lives in the environment: the closure assigns it and no other code uses it
   * once the closure exists. The closure is called through a mutable reference.
   */
  | "own"
  /** The variable is a plain cell of the unit of its owner, a setup scope; the environment holds no value for it. */
  | "cell"
  /** MT7010 was reported for the variable. */
  | "rejected";

export interface LambdaCapture {
  readonly local: LocalId;
  /**
   * The lambda assigns the variable, itself or in a static or inline lambda it runs. A write
   * below an aggregate (`xs.push(v)`, `p.x = 1`) is not an assignment: the alias analysis
   * finds those.
   */
  readonly assigned: boolean;
  readonly storage: CaptureStorage;
}

export interface LambdaFacts {
  readonly def: DefId;
  readonly kind: LambdaKind;
  /**
   * In the order of `LocalId`: the variables of enclosing functions that the body uses, or
   * that a lambda it refers to captures from outside it. A binding without a run-time value
   * (`StaticTarget`) is not listed; what its lambda captures is. A non-escaping parameter is
   * listed: an instance of its function in which it is bound statically passes no value.
   */
  readonly captures: readonly LambdaCapture[];
}

// ------------------------------------------------------------------------------------
// Static function values
// ------------------------------------------------------------------------------------

/** A function value that is known without a run-time representation. */
export type StaticTarget =
  /** A "lambda" or "thunk" definition of the kind "static". */
  | { readonly kind: "lambda"; readonly def: DefId }
  /** A module-level function, method, constructor or extern function. */
  | { readonly kind: "function"; readonly def: DefId }
  /** Whatever the instance of the enclosing function has bound to this non-escaping parameter. */
  | { readonly kind: "param"; readonly param: LocalId };

/** A non-escaping parameter: its function is lowered once per static binding, and once for a dynamic value. */
export interface StaticParamFacts {
  readonly param: LocalId;
  /** The functions some call binds to the parameter, also through parameters that are passed on. In id order, not empty. */
  readonly bindings: readonly DefId[];
  /** Some call passes a value of the closure class of the parameter. */
  readonly dynamic: boolean;
}

// ------------------------------------------------------------------------------------
// Closure classes
// ------------------------------------------------------------------------------------

/**
 * A closure class is a set of locations of function type between which values flow. All of
 * them have one sum type, whose variants are the members. Flows merge the classes of both
 * sides structurally, so no conversion between two sum types exists at run time.
 */
export interface ClosureClass {
  readonly id: ClosureId;
  /** In id order. Empty when no value reaches the class: a call through it is never executed, unless the class is open. */
  readonly members: readonly ClassMember[];
  /** The classes inside the parameter types, and inside the result type (the awaited type of an async function). */
  readonly params: readonly ClassTree[];
  readonly result: ClassTree;
  /**
   * A member has a capture with the storage "own", so a value of the class is called through
   * a mutable reference and is an aggregate for the alias analysis. A member that writes
   * below a captured aggregate has the same consequence; the alias analysis adds those.
   */
  readonly ownState: boolean;
  /**
   * Values the program does not create can reach the class: from an extern function or a
   * dialect operation (a signal getter). The analyses of the dialects add their members.
   */
  readonly open: boolean;
}

export interface ClassMember {
  readonly kind: "lambda" | "function" | "extern";
  readonly def: DefId;
}

/**
 * The closure classes inside the type of one location. Objects and unions are "none": the
 * class of a property belongs to the shape, see the location "field". Newtypes and
 * capacities have the tree of the type they wrap.
 */
export type ClassTree =
  | { readonly kind: "none" }
  | { readonly kind: "fn"; readonly class: ClosureId }
  /** The payload of an option, the element of an array or fixed array, the result of a task, the content of a cell. */
  | { readonly kind: "inner"; readonly inner: ClassTree }
  | { readonly kind: "tuple"; readonly elems: readonly ClassTree[] };

/** An environment slot has the classes of the captured local. */
export type ClosureLocation =
  /** A local or a parameter. */
  | { readonly kind: "local"; readonly local: LocalId }
  /** The result of a function or an extern function; the awaited value when it is async. */
  | { readonly kind: "result"; readonly fn: DefId }
  | { readonly kind: "externParam"; readonly fn: DefId; readonly index: number }
  /** A module-level binding. */
  | { readonly kind: "global"; readonly def: DefId }
  /** A property of a shape, with its value type: an option for an optional property. */
  | { readonly kind: "field"; readonly shape: ShapeId; readonly name: string }
  /** The value of an expression. A static function value has none. */
  | { readonly kind: "expr"; readonly expr: ExprId };

/** One step into the type of a location. */
export type ClassStep =
  | { readonly kind: "inner" }
  | { readonly kind: "elem"; readonly index: number }
  /** From an object or a union: continues at the property of the shape. */
  | { readonly kind: "field"; readonly shape: ShapeId; readonly name: string }
  /** From a function type: a parameter or the result of its class. */
  | { readonly kind: "param"; readonly index: number }
  | { readonly kind: "result" };

// ------------------------------------------------------------------------------------
// Calls
// ------------------------------------------------------------------------------------

export type Callee =
  /**
   * One definition named at the call. When it is an escaping lambda the environment is
   * built from the variables, or is the running one (`isRunningClosure`).
   */
  | { readonly kind: "direct"; readonly def: DefId }
  /** A non-escaping parameter: the binding of the instance, or a value of `class` in the dynamic one. */
  | { readonly kind: "param"; readonly param: LocalId; readonly class: ClosureId }
  /** A value of the class. With one member no dispatch is needed, and the value holds its environment. */
  | { readonly kind: "class"; readonly class: ClosureId };

/** What an intrinsic calls at a callback position. */
export type CallbackCallee = Callee | { readonly kind: "inline"; readonly def: DefId };

// ------------------------------------------------------------------------------------
// The facts
// ------------------------------------------------------------------------------------

export interface ClosureFacts {
  /** Every "lambda" and "thunk" definition, in id order. */
  readonly lambdas: readonly LambdaFacts[];
  lambda(def: DefId): LambdaFacts;

  /** Facts of a non-escaping parameter; null for a parameter that holds a value and for any other local. */
  staticParam(local: LocalId): StaticParamFacts | null;
  /** The function a never reassigned local stands for when the local has no run-time value; its `let` then produces nothing. */
  staticLocal(local: LocalId): StaticTarget | null;
  /** The same for a module-level binding and its `globalInit`. */
  staticGlobal(def: DefId): StaticTarget | null;
  /** The variables that are a plain cell of their setup scope, in id order. */
  readonly promoted: readonly LocalId[];
  isPromoted(local: LocalId): boolean;

  readonly classes: IndexVec<ClosureId, ClosureClass>;
  /** The classes inside the type of a location. */
  classesAt(location: ClosureLocation): ClassTree;
  /** The class of the function type at the end of a path, or null when the type there is not a function type. */
  classAt(location: ClosureLocation, path?: readonly ClassStep[]): ClosureId | null;

  /** What a `call` node calls. */
  callee(call: ExprId): Callee;
  /** What an `intrinsic` node calls at a position of `IntrinsicInfo.callbacks` that has an argument. */
  callback(intrinsic: ExprId, index: number): CallbackCallee;
  /** Every definition the callee can denote, in id order: for a parameter its bindings and the members of its class. */
  targets(callee: CallbackCallee): readonly DefId[];
  /** The static binding an argument of a `call` is. Null when a value is passed. */
  argBinding(call: ExprId, index: number): StaticTarget | null;
  /**
   * Whether a `lambda` node is inside the body of its own definition, or of a lambda nested in
   * it: it then denotes the closure being run, not a new one.
   */
  isRunningClosure(lambda: ExprId): boolean;
}
