// Structural copies of functions.
//
// `HirCloner` copies one function definition: every node is made again with a fresh id,
// and every type, local and definition it mentions is replaced. What replaces them is the
// subclass's decision. A lambda or a thunk is a definition of its own, so the copy of a
// `lambda` node asks for the copy of its definition through `callee`; a subclass that
// copies a function with the functions nested in it answers with the id of a new
// definition and copies that body as well.
//
// The parts of a node are copied in the order of `forEachChildExpr`, and a node gets its
// id after its parts.

import { unreachable } from "../support/assert.ts";
import type { DefId, ExprId, LocalId, ShapeId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { expectKind } from "../types/ty.ts";
import type { HirArrayPart, HirBlock, HirExpr, HirFnDef, HirObjectPart, HirOptChainExpr, HirStmt, HirSwitchClause, HirTemplatePart } from "./nodes.ts";
import type { SolidEquals, SolidPropInit } from "./ops-solid.ts";
import type { TaskAnimateOptions } from "./ops-task.ts";
import type { HostAttr, HostStyleEntry } from "./ops-view.ts";
import type { VueInjectionKey, VuePropBind, VueSfcInfo, VueTextPart } from "./ops-vue.ts";

type WithoutId<E> = E extends HirExpr ? Omit<E, "id"> : never;

/** An expression that has no id yet. */
export type HirExprDraft = WithoutId<HirExpr>;

/** A reference to a function: of a `fnRef`, a `lambda` or a `vue.component`. */
export interface HirCallee {
  readonly def: DefId;
  readonly typeArgs: readonly TyId[];
}

/** What the copy of a function definition has in place of the original's. */
export interface HirFnPlace {
  readonly id: DefId;
  readonly parent: DefId | null;
  readonly typeParams: readonly DefId[];
  readonly exported: boolean;
}

export abstract class HirCloner {
  constructor(protected readonly types: TypeInterner) {}

  /** The type that stands for `id` in the copy. */
  protected abstract ty(id: TyId): TyId;
  protected abstract local(id: LocalId): LocalId;
  /** For a `global` or `externGlobal` definition. */
  protected abstract global(id: DefId): DefId;
  /** `typeArgs` are those of the copy. Null when the reference was rejected with a diagnostic: the node becomes an `error`. */
  protected abstract callee(def: DefId, typeArgs: readonly TyId[], source: HirExpr): HirCallee | null;
  protected abstract nextId(): ExprId;

  /** Makes the copy of `source`. The parts of `draft` are copies. A subclass may give another expression of the type of the draft. */
  protected node(draft: HirExprDraft, _source: HirExpr): HirExpr {
    return this.issue(draft);
  }

  protected issue(draft: HirExprDraft): HirExpr {
    return { ...draft, id: this.nextId() };
  }

  // Functions

  protected fn(def: HirFnDef, place: HirFnPlace): HirFnDef {
    const { kind, name, module, span, role, async, getter } = def;
    const params = def.params.map((param) => ({ local: this.local(param.local), span: param.span }));
    const ret = this.ty(def.ret);
    const macros = def.vue === null ? null : this.macros(def.vue);
    const body = this.block(def.body);
    const vue = macros === null || def.vue === null ? null : { ...macros, expose: def.vue.expose.map((e) => ({ name: e.name, value: this.expr(e.value), span: e.span })) };
    return { kind, name, module, span, role, async, ...(getter === undefined ? {} : { getter }), params, ret, body, vue, ...place };
  }

  /** The declarations whose expressions are evaluated before the body. */
  private macros(info: VueSfcInfo): Omit<VueSfcInfo, "expose"> {
    return {
      props: info.props.map((p) => ({ name: p.name, ty: this.ty(p.ty), required: p.required, absent: p.absent, default: this.optional(p.default), span: p.span })),
      emits: info.emits.map((e) => ({ event: e.event, params: this.tys(e.params), span: e.span })),
      models: info.models.map((m) => ({ name: m.name, ty: this.ty(m.ty), required: m.required, default: this.optional(m.default), span: m.span })),
      slots: info.slots.map((s) => ({ name: s.name, props: s.props === null ? null : this.shape(s.props), span: s.span })),
    };
  }

  // Types

  private tys(ids: readonly TyId[]): TyId[] {
    return ids.map((id) => this.ty(id));
  }

  private shape(id: ShapeId): ShapeId {
    return expectKind(this.types.get(this.ty(this.types.object(id))), "object").shape;
  }

  // Statements

  protected block(block: HirBlock): HirBlock {
    return { stmts: this.stmts(block.stmts), span: block.span };
  }

  private stmts(stmts: readonly HirStmt[]): HirStmt[] {
    return stmts.map((stmt) => this.stmt(stmt));
  }

  protected stmt(stmt: HirStmt): HirStmt {
    const { span } = stmt;
    switch (stmt.kind) {
      case "let":
        return { kind: "let", local: this.local(stmt.local), init: this.optional(stmt.init), span };
      case "globalInit":
        return { kind: "globalInit", def: this.global(stmt.def), value: this.expr(stmt.value), span };
      case "expr":
        return { kind: "expr", expr: this.expr(stmt.expr), span };
      case "if":
        return { kind: "if", cond: this.expr(stmt.cond), then: this.block(stmt.then), else: stmt.else === null ? null : this.block(stmt.else), span };
      case "while":
        return { kind: "while", cond: this.expr(stmt.cond), body: this.block(stmt.body), span };
      case "doWhile":
        return { kind: "doWhile", body: this.block(stmt.body), cond: this.expr(stmt.cond), span };
      case "for":
        return { kind: "for", init: this.stmts(stmt.init), cond: this.optional(stmt.cond), body: this.block(stmt.body), step: this.optional(stmt.step), span };
      case "forOf":
        return { kind: "forOf", iterable: this.expr(stmt.iterable), binder: this.local(stmt.binder), body: this.block(stmt.body), span };
      case "switch":
        return { kind: "switch", scrutinee: this.expr(stmt.scrutinee), clauses: stmt.clauses.map((clause) => this.clause(clause)), exhaustive: stmt.exhaustive, span };
      case "break":
        return { kind: "break", label: stmt.label, span };
      case "continue":
        return { kind: "continue", label: stmt.label, span };
      case "return":
        return { kind: "return", value: this.optional(stmt.value), span };
      case "throw":
        return { kind: "throw", value: this.expr(stmt.value), span };
      case "block":
        return { kind: "block", block: this.block(stmt.block), span };
      case "labeled":
        return { kind: "labeled", label: stmt.label, body: this.stmt(stmt.body), span };
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private clause(clause: HirSwitchClause): HirSwitchClause {
    const { isDefault, fallsThrough, span } = clause;
    return { tests: this.exprs(clause.tests), isDefault, body: this.block(clause.body), fallsThrough, span };
  }

  // Expressions

  private exprs(exprs: readonly HirExpr[]): HirExpr[] {
    return exprs.map((expr) => this.expr(expr));
  }

  private optional(expr: HirExpr | null): HirExpr | null {
    return expr === null ? null : this.expr(expr);
  }

  protected optChain(expr: HirOptChainExpr): HirExpr {
    const { kind, ty, span } = expr;
    return this.node({ kind, ty: this.ty(ty), span, base: this.expr(expr.base), binder: this.local(expr.binder), body: this.expr(expr.body) }, expr);
  }

  protected rejected(source: HirExpr): HirExpr {
    return this.issue({ kind: "error", ty: this.types.error, span: source.span });
  }

  protected expr(expr: HirExpr): HirExpr {
    const at = { ty: this.ty(expr.ty), span: expr.span };
    const make = (draft: HirExprDraft): HirExpr => this.node(draft, expr);
    switch (expr.kind) {
      case "literal":
        return make({ kind: "literal", ...at, value: expr.value });
      case "enumLit":
        return make({ kind: "enumLit", ...at, def: expr.def, variant: expr.variant });
      case "local":
        return make({ kind: "local", ...at, local: this.local(expr.local) });
      case "global":
        return make({ kind: "global", ...at, def: this.global(expr.def) });
      case "fnRef":
      case "lambda": {
        const callee = this.callee(expr.def, this.tys(expr.typeArgs), expr);
        return callee === null ? this.rejected(expr) : make({ kind: expr.kind, ...at, def: callee.def, typeArgs: callee.typeArgs });
      }
      case "unary":
        return make({ kind: "unary", ...at, op: expr.op, operand: this.expr(expr.operand) });
      case "binary":
        return make({ kind: "binary", ...at, op: expr.op, left: this.expr(expr.left), right: this.expr(expr.right) });
      case "logical":
        return make({ kind: "logical", ...at, op: expr.op, left: this.expr(expr.left), right: this.expr(expr.right) });
      case "cond":
        return make({ kind: "cond", ...at, cond: this.expr(expr.cond), then: this.expr(expr.then), else: this.expr(expr.else) });
      case "call":
        return make({ kind: "call", ...at, callee: this.expr(expr.callee), args: this.exprs(expr.args) });
      case "intrinsic":
        return make({ kind: "intrinsic", ...at, op: expr.op, typeArgs: this.tys(expr.typeArgs), args: this.exprs(expr.args) });
      case "field":
        return make({ kind: "field", ...at, object: this.expr(expr.object), name: expr.name });
      case "keyedField":
        return make({ kind: "keyedField", ...at, object: this.expr(expr.object), key: this.expr(expr.key) });
      case "tupleField":
        return make({ kind: "tupleField", ...at, object: this.expr(expr.object), index: expr.index });
      case "index":
        return make({ kind: "index", ...at, object: this.expr(expr.object), index: this.expr(expr.index) });
      case "optChain":
        return this.optChain(expr);
      case "object":
        return make({ kind: "object", ...at, shape: this.shape(expr.shape), parts: expr.parts.map((part) => this.objectPart(part)) });
      case "array":
        return make({ kind: "array", ...at, parts: expr.parts.map((part): HirArrayPart => ({ kind: part.kind, value: this.expr(part.value) })) });
      case "tuple":
        return make({ kind: "tuple", ...at, elems: this.exprs(expr.elems) });
      case "template":
        return make({ kind: "template", ...at, parts: expr.parts.map((part) => this.textPart(part)) });
      case "assign":
        return make({ kind: "assign", ...at, place: this.expr(expr.place), op: expr.op, value: this.expr(expr.value) });
      case "coerce":
        return make({ kind: "coerce", ...at, how: expr.how, value: this.expr(expr.value) });
      case "narrow":
        return make({ kind: "narrow", ...at, how: expr.how, proof: expr.proof, value: this.expr(expr.value) });
      case "await":
        return make({ kind: "await", ...at, value: this.expr(expr.value) });
      case "seq":
        return make({ kind: "seq", ...at, stmts: this.stmts(expr.stmts), value: this.expr(expr.value) });
      case "error":
        return make({ kind: "error", ...at });

      case "task.frames":
        return make({ kind: "task.frames", ...at, count: this.expr(expr.count) });
      case "task.after":
        return make({ kind: "task.after", ...at, ms: this.expr(expr.ms) });
      case "task.until":
        return make({ kind: "task.until", ...at, predicate: this.expr(expr.predicate) });
      case "task.join":
        return make({ kind: "task.join", ...at, task: this.expr(expr.task) });
      case "task.all":
      case "task.any":
        return make({ kind: expr.kind, ...at, members: this.exprs(expr.members) });
      case "task.cancel":
        return make({ kind: "task.cancel", ...at, target: this.expr(expr.target) });
      case "task.animate":
        return make({ kind: "task.animate", ...at, node: this.expr(expr.node), prop: expr.prop, to: this.expr(expr.to), options: expr.options === null ? null : this.animation(expr.options) });
      case "task.jump":
        return make({ kind: "task.jump", ...at, node: this.expr(expr.node), prop: expr.prop, value: this.expr(expr.value) });

      case "view.classLit":
        return make({ kind: "view.classLit", ...at, text: expr.text });
      case "view.classList":
        return make({ kind: "view.classList", ...at, parts: expr.parts.map((part) => ({ value: this.expr(part.value), when: this.optional(part.when) })) });
      case "view.createNodeRef":
        return make({ kind: "view.createNodeRef", ...at });

      case "solid.createSignal":
        return make({ kind: "solid.createSignal", ...at, init: this.optional(expr.init), equals: this.equals(expr.equals) });
      case "solid.setSignal":
        return make({ kind: "solid.setSignal", ...at, setter: this.expr(expr.setter), value: this.expr(expr.value), updater: expr.updater });
      case "solid.createMemo":
        return make({ kind: "solid.createMemo", ...at, compute: this.expr(expr.compute), init: this.optional(expr.init), equals: this.equals(expr.equals) });
      case "solid.createEffect":
        return make({ kind: "solid.createEffect", ...at, flavor: expr.flavor, fn: this.expr(expr.fn), init: this.optional(expr.init) });
      case "solid.on":
        return make({ kind: "solid.on", ...at, deps: this.exprs(expr.deps), single: expr.single, fn: this.expr(expr.fn), defer: expr.defer });
      case "solid.batch":
      case "solid.untrack":
      case "solid.onMount":
      case "solid.onCleanup":
      case "solid.children":
      case "vue.onWatcherCleanup":
        return make({ kind: expr.kind, ...at, fn: this.expr(expr.fn) });
      case "solid.createContext":
        return make({ kind: "solid.createContext", ...at, default: this.optional(expr.default) });
      case "solid.useContext":
        return make({ kind: "solid.useContext", ...at, context: this.expr(expr.context) });
      case "solid.mergeProps":
        return make({ kind: "solid.mergeProps", ...at, sources: this.exprs(expr.sources) });
      case "solid.splitProps":
        return make({ kind: "solid.splitProps", ...at, props: this.expr(expr.props), groups: expr.groups });
      case "solid.createSelector":
        return make({ kind: "solid.createSelector", ...at, source: this.expr(expr.source) });
      case "solid.element":
        return make({ kind: "solid.element", ...at, element: expr.element, attrs: this.attrs(expr.attrs), children: this.exprs(expr.children) });
      case "solid.text":
        return make({ kind: "solid.text", ...at, value: expr.value });
      case "solid.insert":
        return make({ kind: "solid.insert", ...at, value: this.expr(expr.value), bound: expr.bound });
      case "solid.cond":
        return make({ kind: "solid.cond", ...at, test: this.expr(expr.test), then: this.expr(expr.then), else: this.optional(expr.else) });
      case "solid.fragment":
      case "vue.fragment":
        return make({ kind: expr.kind, ...at, children: this.exprs(expr.children) });
      case "solid.component":
        return make({ kind: "solid.component", ...at, callee: this.expr(expr.callee), props: expr.props.map((prop) => this.solidProp(prop)) });
      case "solid.show":
        return make({ kind: "solid.show", ...at, when: this.expr(expr.when), keyed: expr.keyed, children: this.expr(expr.children), fallback: this.optional(expr.fallback) });
      case "solid.switch": {
        const matches = expr.matches.map((m) => ({ when: this.expr(m.when), keyed: m.keyed, children: this.expr(m.children), span: m.span }));
        return make({ kind: "solid.switch", ...at, matches, fallback: this.optional(expr.fallback) });
      }
      case "solid.for":
        return make({ kind: "solid.for", ...at, flavor: expr.flavor, each: this.expr(expr.each), by: this.optional(expr.by), children: this.expr(expr.children), fallback: this.optional(expr.fallback) });
      case "solid.provider":
        return make({ kind: "solid.provider", ...at, context: this.expr(expr.context), value: this.expr(expr.value), children: this.expr(expr.children) });

      case "vue.ref":
        return make({ kind: "vue.ref", ...at, init: this.optional(expr.init), shallow: expr.shallow });
      case "vue.refValue":
      case "vue.triggerRef":
        return make({ kind: expr.kind, ...at, ref: this.expr(expr.ref) });
      case "vue.computed":
        return make({ kind: "vue.computed", ...at, get: this.expr(expr.get), set: this.optional(expr.set) });
      case "vue.reactive":
        return make({ kind: "vue.reactive", ...at, value: this.expr(expr.value), shallow: expr.shallow });
      case "vue.reactiveValue":
        return make({ kind: "vue.reactiveValue", ...at, reactive: this.expr(expr.reactive) });
      case "vue.toRef":
        return make({ kind: "vue.toRef", ...at, source: this.expr(expr.source), key: expr.key });
      case "vue.watch": {
        const { single, immediate, once, deep, flush } = expr;
        return make({ kind: "vue.watch", ...at, sources: this.exprs(expr.sources), single, callback: this.expr(expr.callback), immediate, once, deep, flush });
      }
      case "vue.watchEffect":
        return make({ kind: "vue.watchEffect", ...at, fn: this.expr(expr.fn), flush: expr.flush });
      case "vue.provide":
        return make({ kind: "vue.provide", ...at, key: this.injectionKey(expr.key), value: this.expr(expr.value) });
      case "vue.inject":
        return make({ kind: "vue.inject", ...at, key: this.injectionKey(expr.key), default: this.optional(expr.default) });
      case "vue.nextTick":
        return make({ kind: "vue.nextTick", ...at, fn: this.optional(expr.fn) });
      case "vue.lifecycle":
        return make({ kind: "vue.lifecycle", ...at, hook: expr.hook, fn: this.expr(expr.fn) });
      case "vue.emit":
        return make({ kind: "vue.emit", ...at, event: expr.event, args: this.exprs(expr.args) });
      case "vue.model":
      case "vue.hasSlot":
        return make({ kind: expr.kind, ...at, name: expr.name });
      case "vue.element": {
        const key = this.optional(expr.key);
        return make({ kind: "vue.element", ...at, element: expr.element, key, attrs: this.attrs(expr.attrs), children: this.exprs(expr.children), show: this.optional(expr.show) });
      }
      case "vue.text":
        return make({ kind: "vue.text", ...at, parts: expr.parts.map((part) => this.textPart(part)) });
      case "vue.if":
        return make({ kind: "vue.if", ...at, branches: expr.branches.map((b) => ({ cond: this.optional(b.cond), body: this.expr(b.body), span: b.span })) });
      case "vue.for":
        return make({ kind: "vue.for", ...at, source: this.expr(expr.source), sourceKind: expr.sourceKind, key: this.optional(expr.key), row: this.expr(expr.row) });
      case "vue.component": {
        const callee = this.callee(expr.component, this.tys(expr.typeArgs), expr);
        if (callee === null) return this.rejected(expr);
        const key = this.optional(expr.key);
        const props = expr.props.map((prop) => this.vueProp(prop));
        const attrs = this.attrs(expr.attrs);
        const listeners = expr.listeners.map((l) => ({ event: l.event, handler: this.expr(l.handler), span: l.span }));
        const ref = this.optional(expr.ref);
        const slots = expr.slots.map((s) => ({ name: s.name, when: this.optional(s.when), content: this.expr(s.content), span: s.span }));
        return make({ kind: "vue.component", ...at, component: callee.def, typeArgs: callee.typeArgs, key, props, attrs, listeners, ref, slots, show: this.optional(expr.show) });
      }
      case "vue.slotOutlet":
        return make({ kind: "vue.slotOutlet", ...at, name: expr.name, props: expr.props.map((prop) => this.vueProp(prop)), fallback: this.optional(expr.fallback) });
      default:
        return unreachable(expr, "HIR expression");
    }
  }

  // Parts of expressions

  private objectPart(part: HirObjectPart): HirObjectPart {
    const { span } = part;
    switch (part.kind) {
      case "field":
        return { kind: "field", name: part.name, value: this.expr(part.value), span };
      case "spread":
        return { kind: "spread", value: this.expr(part.value), span };
      default:
        return unreachable(part, "object part");
    }
  }

  private textPart(part: HirTemplatePart | VueTextPart): HirTemplatePart & VueTextPart {
    switch (part.kind) {
      case "text":
        return { kind: "text", value: part.value };
      case "expr":
        return { kind: "expr", value: this.expr(part.value) };
      default:
        return unreachable(part, "text part");
    }
  }

  private animation({ duration, easing, delay, span }: TaskAnimateOptions): TaskAnimateOptions {
    return { duration: this.optional(duration), easing: this.optional(easing), delay: this.optional(delay), span };
  }

  private attrs(attrs: readonly HostAttr[]): HostAttr[] {
    return attrs.map((attr) => this.attr(attr));
  }

  private attr(attr: HostAttr): HostAttr {
    const { span } = attr;
    switch (attr.kind) {
      case "class":
        return { kind: "class", value: this.expr(attr.value), bound: attr.bound, span };
      case "style":
        return { kind: "style", entries: attr.entries.map((entry) => this.styleEntry(entry)), span };
      case "prop":
        return { kind: "prop", name: attr.name, value: this.expr(attr.value), bound: attr.bound, span };
      case "event":
        return { kind: "event", event: attr.event, handler: this.expr(attr.handler), bound: attr.bound, span };
      case "ref":
        return { kind: "ref", target: this.expr(attr.target), span };
      default:
        return unreachable(attr, "host attribute");
    }
  }

  private styleEntry(entry: HostStyleEntry): HostStyleEntry {
    const { bound, span } = entry;
    switch (entry.kind) {
      case "prop":
        return { kind: "prop", prop: entry.prop, value: this.expr(entry.value), bound, span };
      case "spread":
        return { kind: "spread", value: this.expr(entry.value), bound, span };
      default:
        return unreachable(entry, "style entry");
    }
  }

  private equals(equals: SolidEquals): SolidEquals {
    switch (equals.kind) {
      case "identity":
      case "never":
        return { kind: equals.kind };
      case "fn":
        return { kind: "fn", fn: this.expr(equals.fn) };
      default:
        return unreachable(equals, "equals option");
    }
  }

  private solidProp(prop: SolidPropInit): SolidPropInit {
    const { span } = prop;
    switch (prop.kind) {
      case "prop":
        return { kind: "prop", name: prop.name, value: this.expr(prop.value), getter: prop.getter, span };
      case "spread":
        return { kind: "spread", value: this.expr(prop.value), span };
      default:
        return unreachable(prop, "Solid prop");
    }
  }

  private vueProp(prop: VuePropBind): VuePropBind {
    const { span } = prop;
    switch (prop.kind) {
      case "prop":
        return { kind: "prop", name: prop.name, value: this.expr(prop.value), bound: prop.bound, span };
      case "spread":
        return { kind: "spread", value: this.expr(prop.value), span };
      default:
        return unreachable(prop, "Vue prop");
    }
  }

  private injectionKey(key: VueInjectionKey): VueInjectionKey {
    switch (key.kind) {
      case "name":
        return { kind: "name", name: key.name };
      case "symbol":
        return { kind: "symbol", def: this.global(key.def) };
      default:
        return unreachable(key, "injection key");
    }
  }
}
