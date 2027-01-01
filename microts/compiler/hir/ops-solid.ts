/**
 * Solid operations. Each node is one call of a Solid API or one JSX form, recognised
 * by the identity of the imported symbol, with its arguments as written.
 *
 * Types used by these nodes:
 * - a signal or memo getter, and Solid's `Accessor<T>`, is `fn() → T`;
 * - a signal setter is `cell(T, write, solid-signal)`; calling one is `solid.setSignal`;
 * - a context object is `cell(T, read, context)`;
 * - JSX has the type `view`.
 */

import type { Span } from "../support/span.ts";
import type { TyId } from "../support/ids.ts";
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

/** `mergeProps(a, b, …)`: a props object that reads each property from the last source that has it. */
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

/** `<View …>…</View>` and the other host elements. Children have the type `view`. */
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
 * A `{value}` child. `value` is a view, a string, a number, an option or array of
 * those, or a function returning one, which the insertion calls. The insertion
 * re-evaluates `value` when a reactive value it read changes.
 */
export interface SolidInsertExpr extends HirExprBase {
  readonly kind: "solid.insert";
  readonly value: HirExpr;
}

export interface SolidFragmentExpr extends HirExprBase {
  readonly kind: "solid.fragment";
  readonly children: readonly HirExpr[];
}

export type SolidPropInit =
  /**
   * `name={value}`. `getter` is Solid's compile rule: a value containing a call or a
   * property access is passed as a getter, which the child evaluates at each read;
   * any other value is evaluated once at the call.
   */
  | { readonly kind: "prop"; readonly name: string; readonly value: HirExpr; readonly getter: boolean; readonly span: Span }
  /** `{...value}`. */
  | { readonly kind: "spread"; readonly value: HirExpr; readonly span: Span };

/**
 * `<Callee …>…</Callee>` for a user component. JSX children are the prop `children`.
 * The component function runs once, untracked. Type: `view`.
 */
export interface SolidComponentExpr extends HirExprBase {
  readonly kind: "solid.component";
  readonly callee: HirExpr;
  readonly typeArgs: readonly TyId[];
  readonly props: readonly SolidPropInit[];
}

/**
 * `<Show when fallback keyed>`. `children` is a view, or a function of the narrowed
 * `when` value: of an accessor of it, or of the value itself when `keyed`.
 */
export interface SolidShowExpr extends HirExprBase {
  readonly kind: "solid.show";
  readonly when: HirExpr;
  readonly keyed: boolean;
  readonly fallback: HirExpr | null;
  readonly children: HirExpr;
}

export interface SolidMatch {
  readonly when: HirExpr;
  readonly keyed: boolean;
  readonly children: HirExpr;
  readonly span: Span;
}

/** `<Switch fallback>` with its `<Match>` children, in source order. */
export interface SolidSwitchExpr extends HirExprBase {
  readonly kind: "solid.switch";
  readonly fallback: HirExpr | null;
  readonly matches: readonly SolidMatch[];
}

/**
 * A list.
 * - "keyed": the framework's `<For each by>`. A row lives as long as its key is in the
 *   list; `children` is `fn(item: fn() → T, index: fn() → i32) → view`.
 * - "for": Solid's `<For each>`. A row lives as long as its item is in the list;
 *   `children` is `fn(item: T, index: fn() → i32) → view`.
 * - "index": Solid's `<Index each>`. A row lives as long as its position is in the
 *   list; `children` is `fn(item: fn() → T, index: i32) → view`.
 */
export interface SolidForExpr extends HirExprBase {
  readonly kind: "solid.for";
  readonly flavor: "keyed" | "for" | "index";
  readonly each: HirExpr;
  /** The key function; present exactly for "keyed". */
  readonly by: HirExpr | null;
  readonly fallback: HirExpr | null;
  readonly children: HirExpr;
}

/** `<Context.Provider value>`. */
export interface SolidProviderExpr extends HirExprBase {
  readonly kind: "solid.provider";
  readonly context: HirExpr;
  readonly value: HirExpr;
  readonly children: HirExpr;
}
