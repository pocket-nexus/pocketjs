/**
 * Solid operations. Each node is one call of a Solid API or one JSX form, recognised
 * by the identity of the imported symbol, with its arguments as written.
 *
 * Types used by these nodes:
 * - a signal or memo getter, and Solid's `Accessor<T>`, is `fn() → T`;
 * - a signal setter is `cell(T, write, solid-signal)`; calling one is `solid.setSignal`,
 *   and a setter passed where a function is expected is wrapped in a lambda by the frontend;
 * - a context object is `cell(T, read, context)`;
 * - JSX has the type `view`.
 *
 * Evaluation times follow Solid's JSX compiler (dom-expressions). An expression it
 * wraps in a getter, an effect or a memo is a "thunk" lambda here; an expression it
 * evaluates in place is a plain expression. Its rule for "dynamic": the expression
 * contains a call or a property access outside a nested function, and is not marked
 * with a leading `@once` comment. A function expression, an identifier and a literal
 * are not dynamic. JSX elements in a component prop are dynamic.
 *
 * A value read from a signal or a memo is shared with the cell: the program may read it
 * and keep it, and a write to a path below it is a diagnostic. The way to change it is
 * the setter.
 */

import type { Span } from "../support/span.ts";
import type { HirExpr, HirExprBase } from "./nodes.ts";
import type { HostAttr, HostElement } from "./ops-view.ts";

export type SolidExpr =
  | SolidCreateSignalExpr
  | SolidSetSignalExpr
  | SolidCreateMemoExpr
  | SolidCreateEffectExpr
  | SolidOnExpr
  | SolidBatchExpr
  | SolidUntrackExpr
  | SolidOnMountExpr
  | SolidOnCleanupExpr
  | SolidCreateContextExpr
  | SolidUseContextExpr
  | SolidChildrenExpr
  | SolidMergePropsExpr
  | SolidSplitPropsExpr
  | SolidCreateSelectorExpr
  | SolidElementExpr
  | SolidTextExpr
  | SolidInsertExpr
  | SolidCondExpr
  | SolidFragmentExpr
  | SolidComponentExpr
  | SolidShowExpr
  | SolidSwitchExpr
  | SolidForExpr
  | SolidProviderExpr;

// ------------------------------------------------------------------------------------
// Reactivity
// ------------------------------------------------------------------------------------

/** The `equals` option of a signal or memo. */
export type SolidEquals =
  /** `===` on the stored value. */
  | { readonly kind: "identity" }
  /** `equals: false`: every write notifies. */
  | { readonly kind: "never" }
  /** `equals: (previous, next) => boolean`. */
  | { readonly kind: "fn"; readonly fn: HirExpr };

/** `createSignal(init, { equals })`. Type: the tuple `[fn() → T, cell(T, write, solid-signal)]`. */
export interface SolidCreateSignalExpr extends HirExprBase {
  readonly kind: "solid.createSignal";
  /** Null for `createSignal<T>()`, whose value type is `T | undefined`. */
  readonly init: HirExpr | null;
  readonly equals: SolidEquals;
}

/**
 * A call of a signal setter. `updater` says the argument is a function of the previous
 * value, which Solid decides from the argument being a function. Type: `T`.
 */
export interface SolidSetSignalExpr extends HirExprBase {
  readonly kind: "solid.setSignal";
  readonly setter: HirExpr;
  readonly value: HirExpr;
  readonly updater: boolean;
}

/** `createMemo(compute, init, { equals })`. `compute` is `fn(previous) → T`. Type: `fn() → T`. */
export interface SolidCreateMemoExpr extends HirExprBase {
  readonly kind: "solid.createMemo";
  readonly compute: HirExpr;
  readonly init: HirExpr | null;
  readonly equals: SolidEquals;
}

/**
 * `createEffect`, `createRenderEffect`, `createComputed`. `fn` is `fn(previous) → T`.
 * The flavours differ in when the first run happens and in which queue later runs go.
 */
export interface SolidCreateEffectExpr extends HirExprBase {
  readonly kind: "solid.createEffect";
  readonly flavor: "effect" | "render" | "computed";
  readonly fn: HirExpr;
  readonly init: HirExpr | null;
}

/**
 * `on(deps, fn, { defer })`: a function for `createEffect`/`createMemo` that tracks
 * only `deps`. `fn` is `fn(input, previousInput, previous) → T`, where the input is the
 * dependency's value when `single`, or the tuple of values otherwise.
 */
export interface SolidOnExpr extends HirExprBase {
  readonly kind: "solid.on";
  readonly deps: readonly HirExpr[];
  /** Whether `deps` was written as one accessor and not as an array. */
  readonly single: boolean;
  readonly fn: HirExpr;
  readonly defer: boolean;
}

/** `batch(fn)`: runs `fn` with notification deferred to its end. Type: the result of `fn`. */
export interface SolidBatchExpr extends HirExprBase {
  readonly kind: "solid.batch";
  readonly fn: HirExpr;
}

/** `untrack(fn)`: runs `fn` with no dependency tracking. Type: the result of `fn`. */
export interface SolidUntrackExpr extends HirExprBase {
  readonly kind: "solid.untrack";
  readonly fn: HirExpr;
}

export interface SolidOnMountExpr extends HirExprBase {
  readonly kind: "solid.onMount";
  readonly fn: HirExpr;
}

export interface SolidOnCleanupExpr extends HirExprBase {
  readonly kind: "solid.onCleanup";
  readonly fn: HirExpr;
}

/** `createContext(default?)`. Type: `cell(T, read, context)`. */
export interface SolidCreateContextExpr extends HirExprBase {
  readonly kind: "solid.createContext";
  readonly default: HirExpr | null;
}

/** `useContext(context)`. Type: `T`, or `option(T)` for a context with no default. */
export interface SolidUseContextExpr extends HirExprBase {
  readonly kind: "solid.useContext";
  readonly context: HirExpr;
}

/** `children(() => props.children)`: a memo of the resolved children. Type: `fn() → view`. */
export interface SolidChildrenExpr extends HirExprBase {
  readonly kind: "solid.children";
  readonly fn: HirExpr;
}

/**
 * `mergeProps(a, b, …)`: a props object. A read of a property evaluates it in the
 * sources from last to first and yields the first value that is not `undefined`.
 * A source is a props object or an object literal; a function source is a diagnostic.
 */
export interface SolidMergePropsExpr extends HirExprBase {
  readonly kind: "solid.mergeProps";
  readonly sources: readonly HirExpr[];
}

/** `splitProps(props, keys1, keys2, …)`. Type: a tuple with one props object per key list and one for the rest. */
export interface SolidSplitPropsExpr extends HirExprBase {
  readonly kind: "solid.splitProps";
  readonly props: HirExpr;
  readonly groups: readonly (readonly string[])[];
}

/** `createSelector(source)`. Type: `fn(key) → bool`; a caller re-runs only when its own answer changes. */
export interface SolidCreateSelectorExpr extends HirExprBase {
  readonly kind: "solid.createSelector";
  readonly source: HirExpr;
}

// ------------------------------------------------------------------------------------
// Views
// ------------------------------------------------------------------------------------

/**
 * `<View …>…</View>` and the other host elements. Children have the type `view` and
 * are evaluated in order where the element is created.
 */
export interface SolidElementExpr extends HirExprBase {
  readonly kind: "solid.element";
  readonly element: HostElement;
  readonly attrs: readonly HostAttr[];
  readonly children: readonly HirExpr[];
}

/** Literal JSX text, after JSX whitespace rules. */
export interface SolidTextExpr extends HirExprBase {
  readonly kind: "solid.text";
  readonly value: string;
}

/**
 * A `{value}` child. When `bound` is false, `value` has the type `view` and is
 * evaluated once. When true (the expression is dynamic, or it is an accessor, which
 * the insertion calls), `value` is a thunk `fn() → view`: the insertion evaluates it
 * and replaces what it showed when a reactive value the thunk read has changed.
 *
 * The frontend converts the written expression to `view` with a `to-view` coercion
 * inside the thunk.
 */
export interface SolidInsertExpr extends HirExprBase {
  readonly kind: "solid.insert";
  readonly value: HirExpr;
  readonly bound: boolean;
}

/**
 * `test ? then : else` and `test && then` with a dynamic test and a branch of type
 * `view`, in a bound position. Solid memoises the test: a branch is created when the
 * truth of the test changes, not at each change of a value the test read.
 * `test` is a thunk `fn() → bool`; `then` and `else` are thunks `fn() → view`.
 * Type: `view`.
 */
export interface SolidCondExpr extends HirExprBase {
  readonly kind: "solid.cond";
  readonly test: HirExpr;
  readonly then: HirExpr;
  /** Null for `test && then`: nothing is shown while the test is false. */
  readonly else: HirExpr | null;
}

export interface SolidFragmentExpr extends HirExprBase {
  readonly kind: "solid.fragment";
  readonly children: readonly HirExpr[];
}

export type SolidPropInit =
  /**
   * `name={value}`. When `getter` is false, `value` has the prop's type and is
   * evaluated once at the call. When true (the expression is dynamic), `value` is a
   * thunk returning the prop's type, and the child evaluates it at each read of the prop.
   */
  | { readonly kind: "prop"; readonly name: string; readonly value: HirExpr; readonly getter: boolean; readonly span: Span }
  /** `{...value}`: every property of a props object or an object, read through at each read in the child. */
  | { readonly kind: "spread"; readonly value: HirExpr; readonly span: Span };

/**
 * `<Callee …>…</Callee>` for a user component. `callee` is a function value: a `fnRef`
 * with its type arguments, a `lambda`, or a value that holds a component. JSX children
 * are the prop `children`, a getter. The component function runs once, untracked.
 * Type: `view`.
 */
export interface SolidComponentExpr extends HirExprBase {
  readonly kind: "solid.component";
  readonly callee: HirExpr;
  readonly props: readonly SolidPropInit[];
}

/**
 * `<Show when fallback keyed>`.
 *
 * `when` is a thunk `fn() → W`. The content is shown while the value is truthy as
 * JavaScript defines it for `W`: a present option, a non-zero number, a non-empty
 * string, `true`; an object, array or function is truthy.
 *
 * `children` is a thunk `fn() → view`, or a lambda of one parameter that receives the
 * value with its falsy cases removed: as an accessor `fn() → N`, or as the value `N`
 * when `keyed`. With `keyed` the content is created again whenever the value changes;
 * without it, only when its truth changes.
 */
export interface SolidShowExpr extends HirExprBase {
  readonly kind: "solid.show";
  readonly when: HirExpr;
  readonly keyed: boolean;
  /** A thunk `fn() → view`. */
  readonly fallback: HirExpr | null;
  readonly children: HirExpr;
}

/** One `<Match when keyed>`: the fields are those of `solid.show`. */
export interface SolidMatch {
  readonly when: HirExpr;
  readonly keyed: boolean;
  readonly children: HirExpr;
  readonly span: Span;
}

/** `<Switch fallback>` with its `<Match>` children, in source order: the first truthy one is shown. */
export interface SolidSwitchExpr extends HirExprBase {
  readonly kind: "solid.switch";
  /** A thunk `fn() → view`. */
  readonly fallback: HirExpr | null;
  readonly matches: readonly SolidMatch[];
}

/**
 * A list. `each` is a thunk `fn() → array(T)` or `fn() → option(array(T))`, where an
 * absent list is an empty one. `children` is a lambda called once per row.
 * - "keyed": the framework's `<For each by>`. A row lives as long as its key is in the
 *   list; `children` is `fn(item: fn() → T, index: fn() → i32) → view`.
 * - "for": Solid's `<For each>`. A row lives as long as its item is in the list, where
 *   two items are the same by `===`: by value for a scalar or a string, by identity
 *   for an object. `children` is `fn(item: T, index: fn() → i32) → view`.
 * - "index": Solid's `<Index each>`. A row lives as long as its position is in the
 *   list; `children` is `fn(item: fn() → T, index: i32) → view`.
 */
export interface SolidForExpr extends HirExprBase {
  readonly kind: "solid.for";
  readonly flavor: "keyed" | "for" | "index";
  readonly each: HirExpr;
  /** The key function `fn(item: T) → K`; present exactly for "keyed". */
  readonly by: HirExpr | null;
  /** A thunk `fn() → view`, shown while the list is empty. */
  readonly fallback: HirExpr | null;
  readonly children: HirExpr;
}

/**
 * `<Context.Provider value>`. `value` is evaluated once, where the provider is
 * created; `children` is a thunk `fn() → view`.
 */
export interface SolidProviderExpr extends HirExprBase {
  readonly kind: "solid.provider";
  readonly context: HirExpr;
  readonly value: HirExpr;
  readonly children: HirExpr;
}
