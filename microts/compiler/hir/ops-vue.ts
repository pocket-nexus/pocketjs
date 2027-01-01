/**
 * Vue operations. Each node is one call of a Vue API, one compiler macro, or one
 * template form, with its arguments as written.
 *
 * Types used by these nodes:
 * - `Ref<T>` is `cell(T, readwrite, vue-ref)`, `ShallowRef<T>` is
 *   `cell(T, readwrite, vue-shallow-ref)`, `ComputedRef<T>` is
 *   `cell(T, read, vue-computed)` and a writable computed or a model is
 *   `cell(T, readwrite, vue-computed)`;
 * - template content has the type `view`.
 *
 * A single-file component is one "sfc-setup" function: its parameter is the props
 * object, its body is the `<script setup>` statements, and it returns the template.
 * Template expressions are lowered in the scope of that function with refs unwrapped
 * as Vue unwraps them, so a template read of a ref is a `vue.refValue` node.
 */

import type { DefId, LocalId, ShapeId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { HirExpr, HirExprBase } from "./nodes.ts";
import type { HostAttr, HostElement } from "./ops-view.ts";

export type VueExpr =
  | VueRefExpr
  | VueRefValueExpr
  | VueComputedExpr
  | VueReactiveExpr
  | VueUnrefExpr
  | VueToRefExpr
  | VueWatchExpr
  | VueWatchEffectExpr
  | VueProvideExpr
  | VueInjectExpr
  | VueNextTickExpr
  | VueLifecycleExpr
  | VueEmitExpr
  | VueModelExpr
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
  /** From `withDefaults` or a destructuring default; evaluated when the parent passes no value. */
  readonly default: HirExpr | null;
  readonly span: Span;
}

export interface VueEmitDecl {
  readonly event: string;
  readonly params: readonly TyId[];
  readonly span: Span;
}

/** `defineModel<T>(name?, options)`: the prop `name` and the event `update:name`. */
export interface VueModelDecl {
  readonly name: string;
  readonly ty: TyId;
  readonly required: boolean;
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

/** `reactive(object)` and `shallowReactive(object)`. Type: the object's own type. */
export interface VueReactiveExpr extends HirExprBase {
  readonly kind: "vue.reactive";
  readonly value: HirExpr;
  readonly shallow: boolean;
}

/** `unref(value)` and `toValue(value)`, where `value` is a ref, a getter or a plain value. */
export interface VueUnrefExpr extends HirExprBase {
  readonly kind: "vue.unref";
  readonly value: HirExpr;
  /** `toValue` also calls a getter function; `unref` does not. */
  readonly callGetters: boolean;
}

/** `toRef(source, key)`: a ref that reads and writes `source[key]`. */
export interface VueToRefExpr extends HirExprBase {
  readonly kind: "vue.toRef";
  readonly source: HirExpr;
  readonly key: string;
}

export type VueFlush = "pre" | "post" | "sync";

/**
 * `watch(source, callback, options)`. A source is a ref or a getter function.
 * `callback` is `fn(value, oldValue) → unit`, over tuples of values unless `single`.
 * Type: the stop handle, `fn() → unit`.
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

export type VueInjectionKey =
  | { readonly kind: "name"; readonly name: string }
  /** An `InjectionKey` symbol held by a module-level constant. */
  | { readonly kind: "symbol"; readonly def: DefId };

export interface VueProvideExpr extends HirExprBase {
  readonly kind: "vue.provide";
  readonly key: VueInjectionKey;
  readonly value: HirExpr;
}

/** `inject(key, default?)`. Type: `T`, or `option(T)` with no default. */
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
 * The value of `defineModel`: a ref whose read is the prop `name` and whose write
 * emits `update:name`. Type: `cell(T, readwrite, vue-computed)`.
 */
export interface VueModelExpr extends HirExprBase {
  readonly kind: "vue.model";
  readonly name: string;
}

// ------------------------------------------------------------------------------------
// Templates
// ------------------------------------------------------------------------------------

/** A host element of a template. */
export interface VueElementExpr extends HirExprBase {
  readonly kind: "vue.element";
  readonly element: HostElement;
  readonly attrs: readonly HostAttr[];
  readonly children: readonly HirExpr[];
  /** `v-show`: the element stays mounted and is hidden while the condition is false. */
  readonly show: HirExpr | null;
}

export type VueTextPart =
  | { readonly kind: "text"; readonly value: string }
  /** `{{ value }}`, formatted as Vue's `toDisplayString` formats it: an absent value is the empty string. */
  | { readonly kind: "expr"; readonly value: HirExpr };

/** A run of template text and interpolations, and the value of `v-text`. */
export interface VueTextExpr extends HirExprBase {
  readonly kind: "vue.text";
  readonly parts: readonly VueTextPart[];
}

export interface VueIfBranch {
  /** Null for `v-else`. */
  readonly cond: HirExpr | null;
  readonly children: readonly HirExpr[];
  readonly span: Span;
}

/** A `v-if` / `v-else-if` / `v-else` chain. */
export interface VueIfExpr extends HirExprBase {
  readonly kind: "vue.if";
  readonly branches: readonly VueIfBranch[];
}

/**
 * `v-for="(value, index) in source" :key="key"`. The aliases are "binder" locals of
 * the setup function; within `children` and `key` they denote the row's item and
 * position, and a read of them is reactive.
 */
export interface VueForExpr extends HirExprBase {
  readonly kind: "vue.for";
  /** An array, or an integer `n` for the range `1..=n`. */
  readonly source: HirExpr;
  readonly sourceKind: "array" | "range";
  readonly value: LocalId | null;
  readonly index: LocalId | null;
  readonly key: HirExpr | null;
  readonly children: readonly HirExpr[];
}

export interface VuePropBind {
  readonly name: string;
  readonly value: HirExpr;
  readonly span: Span;
}

/** `v-model:name="target"`; `target` is a place expression. */
export interface VueModelBind {
  readonly name: string;
  readonly target: HirExpr;
  readonly span: Span;
}

/** `@event="handler"`. An inline statement is a lambda whose parameter is `$event`. */
export interface VueListener {
  readonly event: string;
  readonly handler: HirExpr;
  readonly span: Span;
}

/** `<template #name="props">`: `content` is a lambda `fn(props) → view`, or `fn() → view` for a slot with no props. */
export interface VueSlotContent {
  readonly name: string;
  readonly content: HirExpr;
  readonly span: Span;
}

/** A child component of a template: another single-file component. */
export interface VueComponentExpr extends HirExprBase {
  readonly kind: "vue.component";
  /** The child's "sfc-setup" definition. */
  readonly component: DefId;
  readonly typeArgs: readonly TyId[];
  readonly props: readonly VuePropBind[];
  readonly models: readonly VueModelBind[];
  readonly listeners: readonly VueListener[];
  readonly slots: readonly VueSlotContent[];
}

/** `<slot name="…" :prop="value">fallback</slot>`. */
export interface VueSlotOutletExpr extends HirExprBase {
  readonly kind: "vue.slotOutlet";
  readonly name: string;
  readonly props: readonly VuePropBind[];
  readonly fallback: readonly HirExpr[] | null;
}

/** Several roots: the template itself, or a `<template>` wrapper. */
export interface VueFragmentExpr extends HirExprBase {
  readonly kind: "vue.fragment";
  readonly children: readonly HirExpr[];
}
