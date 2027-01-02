// The flows of function values through a program, as unifications of slots. The analysis is
// flow-insensitive: every statement contributes once, whether or not it is reachable.

import { intrinsicInfo } from "../hir/intrinsics.ts";
import {
  type HirAssignExpr,
  type HirCallExpr,
  type HirExpr,
  type HirFnDef,
  type HirIntrinsicExpr,
  type HirProgram,
  type HirStmt,
  isCoreExpr,
} from "../hir/nodes.ts";
import { forEachChildExpr, forEachChildStmt, forEachSfcExpr, forEachStmtExpr, seqStmts } from "../hir/visit.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { CallbackCallee, StaticTarget } from "./closure-facts.ts";
import type { StaticValues } from "./closures-escape.ts";
import { type CallbackSlots, intrinsicFlows } from "./closures-intrinsics.ts";
import { StaticNames } from "./closures-names.ts";
import { Slots, type Typed } from "./closures-slots.ts";
import { isName, type ProgramUses } from "./closures-uses.ts";

/** A callee before classes have ids: a function slot stands for its class. */
export type FlowCallee = Exclude<CallbackCallee, { readonly kind: "param" | "class" }> | { readonly kind: "param"; readonly param: LocalId; readonly at: Typed } | { readonly kind: "class"; readonly at: Typed };

export interface ProgramFlows {
  readonly slots: Slots;
  readonly locals: ReadonlyMap<LocalId, Typed>;
  /** Of functions and extern functions. */
  readonly results: ReadonlyMap<DefId, Typed>;
  readonly externParams: ReadonlyMap<DefId, readonly Typed[]>;
  readonly globals: ReadonlyMap<DefId, Typed>;
  /** Of every expression that yields a value with a function type in it. */
  readonly exprs: ReadonlyMap<ExprId, Typed>;
  readonly callees: ReadonlyMap<ExprId, FlowCallee>;
  /** By intrinsic node and argument position. */
  readonly callbacks: ReadonlyMap<ExprId, ReadonlyMap<number, FlowCallee>>;
  /** By call node and argument position, for arguments that are static bindings. */
  readonly bound: ReadonlyMap<ExprId, ReadonlyMap<number, StaticTarget>>;
  /** Non-escaping parameters that some call gives a value. */
  readonly dynamic: ReadonlySet<LocalId>;
}

export function collectFlows(program: HirProgram, types: TypeInterner, uses: ProgramUses, names: StaticNames, statics: StaticValues): ProgramFlows {
  const collector = new FlowCollector(program, types, names, statics);
  collector.run(uses);
  return collector;
}

class FlowCollector implements ProgramFlows {
  readonly slots: Slots;
  readonly locals = new Map<LocalId, Typed>();
  readonly results = new Map<DefId, Typed>();
  readonly externParams = new Map<DefId, readonly Typed[]>();
  readonly globals = new Map<DefId, Typed>();
  readonly exprs = new Map<ExprId, Typed>();
  readonly callees = new Map<ExprId, FlowCallee>();
  readonly callbacks = new Map<ExprId, Map<number, FlowCallee>>();
  readonly bound = new Map<ExprId, Map<number, StaticTarget>>();
  readonly dynamic = new Set<LocalId>();

  /** Parameters given to other parameters without a value in the static instances. */
  private readonly passed: { readonly from: LocalId; readonly to: LocalId }[] = [];
  /** Definitions that run other than as the callee a `call` names: their parameters get values. */
  private readonly calledIndirectly = new Set<DefId>();

  constructor(
    private readonly program: HirProgram,
    types: TypeInterner,
    private readonly names: StaticNames,
    private readonly statics: StaticValues,
  ) {
    this.slots = new Slots(types);
  }

  run(uses: ProgramUses): void {
    const { program, slots } = this;
    for (const local of program.locals) this.locals.set(local.id, slots.make(local.ty));
    for (const def of program.defs) {
      switch (def.kind) {
        case "fn":
          this.results.set(def.id, slots.make(def.ret));
          break;
        case "global":
          this.globals.set(def.id, slots.make(def.ty));
          break;
        case "externFn": {
          const params = def.params.map(({ ty }) => slots.make(ty));
          const result = slots.make(def.ret);
          this.externParams.set(def.id, params);
          this.results.set(def.id, result);
          for (const param of params) slots.cross(param, "out");
          slots.cross(result, "in");
          break;
        }
        case "externGlobal": {
          const at = slots.make(def.ty);
          this.globals.set(def.id, at);
          slots.cross(at, "in");
          if (def.mutable) slots.cross(at, "out");
          break;
        }
        case "typeParam":
          bug(`the type parameter ${def.name} is left in a monomorphic program`);
          break;
        default:
          unreachable(def, "definition");
      }
    }
    const exported = program.entry.kind === "headless" ? [...program.modules.get(program.entry.module).exports.values()] : [];
    for (const def of program.defs) {
      if (def.kind !== "fn") continue;
      if (def.role === "sfc-setup" || uses.components.has(def.id) || exported.includes(def.id)) this.crossFn(def);
      this.fn(def);
    }
    for (const def of this.calledIndirectly) {
      const fn = program.defs.get(def);
      if (fn.kind === "fn") for (const { local } of fn.params) if (this.statics.params.has(local)) this.dynamic.add(local);
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const { from, to } of this.passed) {
        if (!this.dynamic.has(from) || this.dynamic.has(to)) continue;
        this.dynamic.add(to);
        changed = true;
      }
    }
  }

  // Locations

  private local(id: LocalId): Typed {
    return this.locals.get(id) ?? bug(`local ${id} has no location`);
  }

  private result(def: DefId): Typed {
    return this.results.get(def) ?? bug(`definition ${def} is not a function`);
  }

  private global(def: DefId): Typed {
    return this.globals.get(def) ?? bug(`definition ${def} is not a module-level binding`);
  }

  private signature(def: DefId): CallbackSlots {
    const fn = this.program.defs.get(def);
    const params = fn.kind === "fn" ? fn.params.map(({ local }) => this.local(local)) : (this.externParams.get(def) ?? []);
    return { params, result: this.result(def) };
  }

  private crossFn(fn: HirFnDef): void {
    for (const { local } of fn.params) this.slots.cross(this.local(local), "in");
    this.slots.cross(this.result(fn.id), "out");
  }

  // Statements

  private fn(fn: HirFnDef): void {
    if (fn.vue !== null) forEachSfcExpr(fn.vue, (expr) => void this.value(expr, fn));
    for (const stmt of fn.body.stmts) this.stmt(stmt, fn);
  }

  private stmt(stmt: HirStmt, fn: HirFnDef): void {
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null && this.statics.binding(this.names.ofLocal(stmt.local)) === null) this.slots.flow(this.value(stmt.init, fn), this.local(stmt.local));
        break;
      case "globalInit":
        if (this.statics.binding(this.names.ofDef(stmt.def)) === null) this.slots.flow(this.value(stmt.value, fn), this.global(stmt.def));
        break;
      case "return":
        if (stmt.value !== null) this.slots.flow(this.value(stmt.value, fn), this.result(fn.id));
        break;
      case "forOf":
        this.slots.flow(this.slots.inner(this.value(stmt.iterable, fn)), this.local(stmt.binder));
        break;
      default:
        // No value of another statement moves to a location.
        forEachStmtExpr(stmt, (expr) => void this.value(expr, fn));
    }
    forEachChildStmt(stmt, (child) => this.stmt(child, fn));
  }

  // Expressions

  /** The location of the value of an expression, after the flows inside the expression. */
  private value(expr: HirExpr, fn: HirFnDef): Typed {
    for (const stmt of seqStmts(expr)) this.stmt(stmt, fn);
    const at = this.evaluate(expr, fn);
    if (at.slot !== null) this.exprs.set(expr.id, at);
    return at;
  }

  /** The value of one expression as a value of the type of another: a new location of `ty` that `from` flows to. */
  private as(from: Typed, ty: HirExpr["ty"]): Typed {
    if (from.ty === ty) return from;
    const to = this.slots.make(ty);
    this.slots.flow(from, to);
    return to;
  }

  private evaluate(expr: HirExpr, fn: HirFnDef): Typed {
    const { slots } = this;
    const value = (operand: HirExpr): Typed => this.value(operand, fn);
    switch (expr.kind) {
      case "local":
        return this.local(expr.local);
      case "global":
        return this.global(expr.def);
      case "fnRef":
      case "lambda":
        return this.functionValue(expr.def, expr.ty);
      case "cond": {
        value(expr.cond);
        const at = this.as(value(expr.then), expr.ty);
        slots.flow(value(expr.else), at);
        return at;
      }
      case "logical": {
        // `and` and `or` are of type `bool`.
        const at = this.as(value(expr.left), expr.ty);
        slots.flow(value(expr.right), at);
        return at;
      }
      case "call":
        return this.call(expr, fn);
      case "intrinsic":
        return this.intrinsic(expr, fn);
      case "field":
        return this.fieldOf(value(expr.object), expr.name, expr.ty);
      case "keyedField": {
        const object = value(expr.object);
        value(expr.key);
        return this.anyField(object, expr.ty);
      }
      case "tupleField":
        return slots.elems(value(expr.object))?.[expr.index] ?? bug(`a tuple has no element ${expr.index}`);
      case "index": {
        const object = value(expr.object);
        value(expr.index);
        return this.as(slots.inner(object), expr.ty);
      }
      case "optChain": {
        slots.flow(value(expr.base), this.local(expr.binder));
        return this.as(value(expr.body), expr.ty);
      }
      case "object": {
        const at = slots.make(expr.ty);
        for (const part of expr.parts) {
          const from = value(part.value);
          slots.flow(from, part.kind === "spread" ? at : (slots.field(expr.shape, part.name) ?? bug(`the shape has no property ${part.name}`)));
        }
        return at;
      }
      case "array": {
        const at = slots.make(expr.ty);
        const elem = expr.parts.length === 0 ? null : slots.inner(at);
        for (const part of expr.parts) {
          const from = value(part.value);
          if (elem === null) continue;
          for (const item of part.kind === "item" ? [from] : (slots.elems(from) ?? [slots.inner(from)])) slots.flow(item, elem);
        }
        return at;
      }
      case "tuple": {
        const at = slots.make(expr.ty);
        const elems = slots.elems(at) ?? [];
        expr.elems.forEach((part, i) => slots.flow(value(part), elems[i] ?? bug(`a tuple has no element ${i}`)));
        return at;
      }
      case "assign":
        return this.assign(expr, fn);
      case "coerce":
      case "narrow":
        return this.as(value(expr.value), expr.ty);
      case "seq":
        return value(expr.value);
      case "await":
        return slots.inner(value(expr.value));
      case "literal":
      case "enumLit":
      case "error":
        return slots.make(expr.ty);
      case "unary":
      case "binary":
      case "template":
        forEachChildExpr(expr, value);
        return slots.make(expr.ty);
      default:
        return isCoreExpr(expr) ? unreachable(expr, "HIR expression") : this.dialect(expr, fn);
    }
  }

  /**
   * A dialect operation calls the functions it is given with values it makes, and yields
   * functions of its own (a signal getter). The dialect analyses know which values those
   * are; here the classes are open.
   */
  private dialect(expr: HirExpr, fn: HirFnDef): Typed {
    forEachChildExpr(expr, (child) => this.slots.cross(this.value(child, fn), "out"));
    const at = this.slots.make(expr.ty);
    this.slots.cross(at, "in");
    return at;
  }

  /** A new value of the class the function becomes a member of. Its signature has the locations of the definition. */
  private functionValue(def: DefId, ty: HirExpr["ty"]): Typed {
    const at = this.slots.make(ty);
    this.slots.addMember(at.slot, def);
    this.bindSignature(def, at);
    return at;
  }

  /** Calls through the location `at` are calls of the definition. */
  private bindSignature(def: DefId, at: Typed): void {
    this.calledIndirectly.add(def);
    const own = this.signature(def);
    const { params, result } = this.slots.signature(at);
    params.forEach((param, i) => {
      const into = own.params[i];
      if (into !== undefined) this.slots.flow(param, into);
    });
    this.slots.flow(own.result, result);
  }

  private fieldOf(object: Typed, name: string, ty: HirExpr["ty"]): Typed {
    return this.join(this.shapesOf(object).map((shape) => this.slots.field(shape, name)), ty);
  }

  private anyField(object: Typed, ty: HirExpr["ty"]): Typed {
    const fields = this.shapesOf(object).flatMap((shape) => this.slots.types.shape(shape).fields.map(({ name }) => this.slots.field(shape, name)));
    return this.join(fields, ty);
  }

  /** One location for a value that is read from, or written to, one of several. */
  private join(from: readonly (Typed | null)[], ty: HirExpr["ty"]): Typed {
    const [first, ...others] = from;
    if (first === undefined || first === null) return bug("a property that the shape does not have");
    const at = this.as(first, ty);
    for (const other of others) if (other !== null) this.slots.flow(other, at);
    return at;
  }

  private shapesOf({ ty: id }: Typed) {
    const ty = this.slots.types.get(id);
    if (ty.kind === "object") return [ty.shape];
    return ty.kind === "union" ? this.slots.types.unionDef(ty.def).variants.map(({ shape }) => shape) : bug(`a property of a value of kind "${ty.kind}"`);
  }

  private assign(expr: HirAssignExpr, fn: HirFnDef): Typed {
    const place = this.value(expr.place, fn);
    const from = this.value(expr.value, fn);
    switch (expr.op) {
      case "set":
      case "and":
      case "or":
      case "coalesce":
        this.slots.flow(from, place);
        return this.as(place, expr.ty);
      case "concat":
      case "add":
      case "sub":
      case "mul":
      case "div":
      case "rem":
      case "bitAnd":
      case "bitOr":
      case "bitXor":
      case "shl":
      case "shr":
      case "ushr":
        return place;
      default:
        return unreachable(expr.op, "assignment operator");
    }
  }

  // Calls

  /** The callee, and the locations its arguments go to and its result comes from. */
  private callee(expr: HirExpr, fn: HirFnDef): { readonly callee: FlowCallee; readonly signature: CallbackSlots } {
    const target = this.statics.callee(expr);
    if (target === null) {
      const at = this.value(expr, fn);
      return { callee: { kind: "class", at }, signature: this.slots.signature(at) };
    }
    if (target.kind === "param") {
      const at = this.local(target.param);
      return { callee: { kind: "param", param: target.param, at }, signature: this.slots.signature(at) };
    }
    return { callee: { kind: "direct", def: target.def }, signature: this.signature(target.def) };
  }

  private call(expr: HirCallExpr, fn: HirFnDef): Typed {
    const { callee, signature } = this.callee(expr.callee, fn);
    this.callees.set(expr.id, callee);
    const def = callee.kind === "direct" ? this.program.defs.get(callee.def) : null;
    expr.args.forEach((arg, i) => {
      const local = def?.kind === "fn" ? def.params[i]?.local : undefined;
      const param = local !== undefined && this.statics.params.has(local) ? local : null;
      const target = param !== null && isName(arg) ? this.statics.target(arg) : null;
      if (param !== null && target !== null) return this.bind(expr.id, i, arg, param, target);
      if (param !== null) this.dynamic.add(param);
      const to = signature.params[i] ?? bug(`a call has an argument ${i} without a parameter`);
      this.slots.flow(this.value(arg, fn), to);
    });
    const type = this.slots.types.get(expr.callee.ty);
    if (type.kind !== "fn" || !type.async) return signature.result;
    const task = this.slots.make(expr.ty);
    this.slots.flow(signature.result, this.slots.inner(task));
    return task;
  }

  /**
   * No value flows, but the code of the callee calls the function: in an instance the two
   * signatures are one. A parameter that is passed on may hold a value in the dynamic one,
   * and the argument then is an expression with that value.
   */
  private bind(call: ExprId, index: number, arg: HirExpr, param: LocalId, target: StaticTarget): void {
    const bound = this.bound.get(call) ?? new Map<number, StaticTarget>();
    this.bound.set(call, bound.set(index, target));
    if (target.kind !== "param") return this.bindSignature(target.def, this.local(param));
    this.passed.push({ from: target.param, to: param });
    this.exprs.set(arg.id, this.local(target.param));
    this.slots.flow(this.local(target.param), this.local(param));
  }

  private intrinsic(expr: HirIntrinsicExpr, fn: HirFnDef): Typed {
    const { callbacks } = intrinsicInfo(expr.op);
    let callback: CallbackSlots | null = null;
    const args = expr.args.map((arg, i): Typed => {
      if (!callbacks.includes(i)) return this.value(arg, fn);
      const { callee, signature } = this.callee(arg, fn);
      callback = signature;
      if (callee.kind === "direct") this.calledIndirectly.add(callee.def);
      const inline = callee.kind === "direct" && this.statics.kinds.get(callee.def) === "inline";
      const known = this.callbacks.get(expr.id) ?? new Map<number, FlowCallee>();
      this.callbacks.set(expr.id, known.set(i, inline ? { kind: "inline", def: callee.def } : callee));
      // The location of the function itself takes no part in the flows of an intrinsic.
      return { ty: arg.ty, slot: null };
    });
    const result = this.slots.make(expr.ty);
    intrinsicFlows(this.slots, expr.op, args, result, callback);
    return result;
  }
}
