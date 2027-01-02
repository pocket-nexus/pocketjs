/**
 * Vue operations. Each node is one call of a Vue API, one compiler macro, or one
 * template form, with its arguments as written.
 *
 * Types used by these nodes:
 * - `Ref<T>` is `cell(T, readwrite, vue-ref)`, `ShallowRef<T>` is
 *   `cell(T, readwrite, vue-shallow-ref)`, `ComputedRef<T>` is
 *   `cell(T, read, vue-computed)` and a writable computed or a model is
 *   `cell(T, readwrite, vue-computed)`;
 * - the result of `reactive(object)` is `cell(T, readwrite, vue-reactive)`, and each
 *   use of the binding is a `vue.reactiveValue` of it;
 * - template content has the type `view`.
 *
 * A single-file component is one "sfc-setup" function: its parameter is the props
 * object, its body is the `<script setup>` statements, and it returns the template.
 * Template expressions are lowered in the scope of that function with refs unwrapped
 * as Vue unwraps them, so a template read of a ref is a `vue.refValue` node.
 *
 * Vue evaluates template expressions in the render function, which runs again when a
 * reactive value it read has changed. Each such expression is a "thunk" lambda here:
 * a bound attribute value, an interpolation, a condition, a list source, a key. An
 * attribute written without `:` is a literal, evaluated once.
 *
 * `unref(x)` and `toValue(x)` have no node: the frontend resolves them from the static
 * type of `x` to a `vue.refValue`, a call of a getter, or `x` itself.
 */

import type { DefId, ShapeId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { HirExpr, HirExprBase } from "./nodes.ts";
import type { HostAttr, HostElement } from "./ops-view.ts";

export type VueExpr =
  | VueRefExpr
  | VueRefValueExpr
  | VueComputedExpr
  | VueReactiveExpr
  | VueReactiveValueExpr
  | VueToRefExpr
  | VueTriggerRefExpr
  | VueWatchExpr
  | VueWatchEffectExpr
  | VueOnWatcherCleanupExpr
  | VueProvideExpr
  | VueInjectExpr
  | VueNextTickExpr
  | VueLifecycleExpr
  | VueEmitExpr
  | VueModelExpr
  | VueHasSlotExpr
  | VueElementExpr
  | VueTextExpr
  | VueIfExpr
  | VueForExpr
  | VueComponentExpr
  | VueSlotOutletExpr
  | VueFragmentExpr;

// ------------------------------------------------------------------------------------
// Component signature (compiler macros)
// ------------------------------------------------------------------------------------

export interface VuePropDecl {
  readonly name: string;
  readonly ty: TyId;
  readonly required: boolean;
  /**
   * What a read of the prop yields when the parent passes no value: an absent value,
   * `false` (Vue's rule for a prop of type `boolean`), or the declared default.
   */
  readonly absent: "none" | "false" | "default";
  /**
   * From `withDefaults` or a destructuring default: a thunk returning the prop's type,
   * evaluated once per instance that receives no value. Present exactly for "default".
   */
  readonly default: HirExpr | null;
  readonly span: Span;
}

export interface VueEmitDecl {
  readonly event: string;
  readonly params: readonly TyId[];
  readonly span: Span;
}

/**
 * `defineModel<T>(name?, options)`: the prop `name` and the event `update:name`. When
 * the parent passes no value the component keeps the value itself, starting from
 * `default`.
 */
export interface VueModelDecl {
  readonly name: string;
  readonly ty: TyId;
  readonly required: boolean;
  /** A thunk returning the model's type. */
  readonly default: HirExpr | null;
  readonly span: Span;
}

export interface VueSlotDecl {
  readonly name: string;
  /** The shape of the slot's props, or null for a slot that takes none. */
  readonly props: ShapeId | null;
  readonly span: Span;
}

export interface VueExposeDecl {
  readonly name: string;
  readonly value: HirExpr;
  readonly span: Span;
}

/** What the macros of one `<script setup>` declare. */
export interface VueSfcInfo {
  readonly props: readonly VuePropDecl[];
  readonly emits: readonly VueEmitDecl[];
  readonly models: readonly VueModelDecl[];
  readonly slots: readonly VueSlotDecl[];
  readonly expose: readonly VueExposeDecl[];
}

// ------------------------------------------------------------------------------------
// Reactivity
// ------------------------------------------------------------------------------------

/** `ref(init)` and `shallowRef(init)`. */
export interface VueRefExpr extends HirExprBase {
  readonly kind: "vue.ref";
  readonly init: HirExpr | null;
  readonly shallow: boolean;
}

/** `ref.value`. Type: `T`. A place: an assignment to it, or to a path below it, writes the ref. */
export interface VueRefValueExpr extends HirExprBase {
  readonly kind: "vue.refValue";
  readonly ref: HirExpr;
}

/** `computed(get)` and `computed({ get, set })`. `set` is `fn(value) → unit`. */
export interface VueComputedExpr extends HirExprBase {
  readonly kind: "vue.computed";
  readonly get: HirExpr;
  readonly set: HirExpr | null;
}

/**
 * `reactive(object)` and `shallowReactive(object)`. Type: `cell(T, readwrite, vue-reactive)`.
 * The cell takes the object: a later write through another name of `value` is a diagnostic.
 */
export interface VueReactiveExpr extends HirExprBase {
  readonly kind: "vue.reactive";
  readonly value: HirExpr;
  readonly shallow: boolean;
}

/**
 * The object a reactive cell holds: what the binding of a `reactive(…)` result denotes
 * where the source uses it. Type: `T`. A place: a read of a path below it is tracked
 * and a write to one notifies.
 */
export interface VueReactiveValueExpr extends HirExprBase {
  readonly kind: "vue.reactiveValue";
  readonly reactive: HirExpr;
}

/** `toRef(source, key)`: a ref that reads and writes `source[key]`. `source` is a place. */
export interface VueToRefExpr extends HirExprBase {
  readonly kind: "vue.toRef";
  readonly source: HirExpr;
  readonly key: string;
}

/** `triggerRef(ref)`: notifies the readers of a ref without a write. Type: `unit`. */
export interface VueTriggerRefExpr extends HirExprBase {
  readonly kind: "vue.triggerRef";
  readonly ref: HirExpr;
}

export type VueFlush = "pre" | "post" | "sync";

/**
 * `watch(source, callback, options)`. A source is a ref, a reactive object or a getter
 * function. `callback` is `fn(value, oldValue) → unit`, over tuples of values unless
 * `single`. Type: the stop handle, `fn() → unit`.
 */
export interface VueWatchExpr extends HirExprBase {
  readonly kind: "vue.watch";
  readonly sources: readonly HirExpr[];
  /** Whether the source was written as one value and not as an array. */
  readonly single: boolean;
  readonly callback: HirExpr;
  readonly immediate: boolean;
  readonly once: boolean;
  readonly deep: boolean;
  readonly flush: VueFlush;
}

/** `watchEffect(fn, { flush })`, `watchPostEffect`, `watchSyncEffect`. Type: the stop handle. */
export interface VueWatchEffectExpr extends HirExprBase {
  readonly kind: "vue.watchEffect";
  readonly fn: HirExpr;
  readonly flush: VueFlush;
}

/** `onWatcherCleanup(fn)`: `fn` runs before the next run of the watcher that is running, and when it stops. */
export interface VueOnWatcherCleanupExpr extends HirExprBase {
  readonly kind: "vue.onWatcherCleanup";
  readonly fn: HirExpr;
}

export type VueInjectionKey =
  | { readonly kind: "name"; readonly name: string }
  /** An `InjectionKey` symbol held by a module-level constant. */
  | { readonly kind: "symbol"; readonly def: DefId };

export interface VueProvideExpr extends HirExprBase {
  readonly kind: "vue.provide";
  readonly key: VueInjectionKey;
  readonly value: HirExpr;
}

/**
 * `inject(key, default?)`. Type: `T`, or `option(T)` with no default, where `T` is the
 * type of the values the program provides under the key. The frontend checks the
 * declared type against every `provide` of the key.
 */
export interface VueInjectExpr extends HirExprBase {
  readonly kind: "vue.inject";
  readonly key: VueInjectionKey;
  readonly default: HirExpr | null;
}

/** `nextTick(fn?)`. Type: `task(unit)`, settled after the current flush. */
export interface VueNextTickExpr extends HirExprBase {
  readonly kind: "vue.nextTick";
  readonly fn: HirExpr | null;
}

export type VueLifecycleHook = "beforeMount" | "mounted" | "beforeUpdate" | "updated" | "beforeUnmount" | "unmounted" | "scopeDispose";

/** `onMounted(fn)`, `onUnmounted(fn)`, … and `onScopeDispose(fn)`. */
export interface VueLifecycleExpr extends HirExprBase {
  readonly kind: "vue.lifecycle";
  readonly hook: VueLifecycleHook;
  readonly fn: HirExpr;
}

/** `emit("event", …args)` through the function `defineEmits` returned, or `$emit` in a template. */
export interface VueEmitExpr extends HirExprBase {
  readonly kind: "vue.emit";
  readonly event: string;
  readonly args: readonly HirExpr[];
}

/**
 * The value of `defineModel`: a ref. A read yields the prop `name`, or the value the
 * component keeps when the parent passes none. A write emits `update:name`, and stores
 * the value when the parent passes none. Type: `cell(T, readwrite, vue-computed)`.
 */
export interface VueModelExpr extends HirExprBase {
  readonly kind: "vue.model";
  readonly name: string;
}

/** `$slots.name` and `useSlots().name` used as a condition: whether the parent gave content for the slot. Type: `bool`. */
export interface VueHasSlotExpr extends HirExprBase {
  readonly kind: "vue.hasSlot";
  readonly name: string;
}

// ------------------------------------------------------------------------------------
// Templates
// ------------------------------------------------------------------------------------

/** A host element of a template. Children are evaluated in order where the element is created. */
export interface VueElementExpr extends HirExprBase {
  readonly kind: "vue.element";
  readonly element: HostElement;
  readonly attrs: readonly HostAttr[];
  readonly children: readonly HirExpr[];
  /** `v-show`: a thunk `fn() → bool`. The element stays mounted and is hidden while the value is false. */
  readonly show: HirExpr | null;
  /** `:key`: a thunk. The element and its content are created again when the value changes. */
  readonly key: HirExpr | null;
}

export type VueTextPart =
  | { readonly kind: "text"; readonly value: string }
  /**
   * `{{ value }}`: a thunk. The value is formatted as Vue's `toDisplayString` formats
   * it: an absent value is the empty string.
   */
  | { readonly kind: "expr"; readonly value: HirExpr };

/** A run of template text and interpolations, and the value of `v-text`. */
export interface VueTextExpr extends HirExprBase {
  readonly kind: "vue.text";
  readonly parts: readonly VueTextPart[];
}

export interface VueIfBranch {
  /** A thunk `fn() → bool`; null for `v-else`. */
  readonly cond: HirExpr | null;
  /** A thunk `fn() → view`, evaluated each time the branch becomes the one shown. */
  readonly body: HirExpr;
  readonly span: Span;
}

/** A `v-if` / `v-else-if` / `v-else` chain: the first branch whose condition holds is shown. */
export interface VueIfExpr extends HirExprBase {
  readonly kind: "vue.if";
  readonly branches: readonly VueIfBranch[];
}

/**
 * `v-for="(value, index) in source" :key="key"`.
 *
 * `source` is a thunk returning an array, or an integer `n` for the range `1..=n`.
 * `row` is a lambda `fn(item: T, index: i32) → view`, called once for each row that is
 * created. `key` is a lambda `fn(item: T, index: i32) → K`; a row lives as long as its
 * key is in the list, or its position when there is no key.
 *
 * The parameters of `row` denote the row's current item and position: when the list
 * changes, a thunk inside the row that read one of them is evaluated again. The item
 * names the element of the list, as a `for…of` variable does: a write to a path below
 * it is a write to the list.
 */
export interface VueForExpr extends HirExprBase {
  readonly kind: "vue.for";
  readonly source: HirExpr;
  readonly sourceKind: "array" | "range";
  readonly row: HirExpr;
  readonly key: HirExpr | null;
}

export type VuePropBind =
  /**
   * `name="literal"` (`bound` false: `value` has the prop's type) and `:name="value"`
   * (`bound` true: `value` is a thunk returning the prop's type).
   */
  | { readonly kind: "prop"; readonly name: string; readonly value: HirExpr; readonly bound: boolean; readonly span: Span }
  /** `v-bind="object"`: a thunk returning an object; each of its properties is a prop of that name. */
  | { readonly kind: "spread"; readonly value: HirExpr; readonly span: Span };

/**
 * `@event="handler"`. `handler` is a function value, evaluated once. An inline
 * statement is a lambda whose parameter is `$event`; an expression that is not a
 * function expression is wrapped in a lambda that evaluates it at each event, as Vue's
 * handler cache does.
 */
export interface VueListener {
  readonly event: string;
  readonly handler: HirExpr;
  readonly span: Span;
}

/**
 * `<template #name="props">`: `content` is a lambda `fn(props) → view`, or `fn() → view`
 * for a slot with no props. `when` is the `v-if` of the `<template>`: a thunk
 * `fn() → bool`, and the child has no content for the slot while it is false.
 */
export interface VueSlotContent {
  readonly name: string;
  readonly content: HirExpr;
  readonly when: HirExpr | null;
  readonly span: Span;
}

/**
 * A child component of a template: another single-file component.
 *
 * `v-model:name="target"` has no field of its own: it is the prop `name` bound to
 * `target` and a listener of `update:name` that assigns its argument to `target`.
 */
export interface VueComponentExpr extends HirExprBase {
  readonly kind: "vue.component";
  /** The child's "sfc-setup" definition. */
  readonly component: DefId;
  readonly typeArgs: readonly TyId[];
  readonly props: readonly VuePropBind[];
  /** Listeners of events the child declares with `defineEmits` or `defineModel`. */
  readonly listeners: readonly VueListener[];
  readonly slots: readonly VueSlotContent[];
  /**
   * Attributes the child does not declare (`class`, `style`, host events, host
   * attributes): Vue applies them to the child's root element, after the child's own.
   */
  readonly attrs: readonly HostAttr[];
  /** `:key`: a thunk. The child is created again when the value changes. */
  readonly key: HirExpr | null;
  /** `v-show`: a thunk `fn() → bool`, applied to the child's root element. */
  readonly show: HirExpr | null;
  /** `ref`: a place that holds the object the child exposes while the child is mounted. */
  readonly ref: HirExpr | null;
}

/** `<slot name="…" :prop="value">fallback</slot>`. */
export interface VueSlotOutletExpr extends HirExprBase {
  readonly kind: "vue.slotOutlet";
  readonly name: string;
  readonly props: readonly VuePropBind[];
  /** A thunk `fn() → view`, shown while the parent gives no content. */
  readonly fallback: HirExpr | null;
}

/** Several roots: the template itself, or a `<template>` wrapper. */
export interface VueFragmentExpr extends HirExprBase {
  readonly kind: "vue.fragment";
  readonly children: readonly HirExpr[];
}
