// A short notation for HIR programs in tests, on top of HirBuilder: a function body is
// written as calls that append statements, and every node has the same span.

import { HirBuilder } from "../../../microts/compiler/hir/builder.ts";
import type {
  Dialect,
  HirAssignOp,
  HirBinaryOp,
  HirBlock,
  HirEntry,
  HirExpr,
  HirFnRole,
  HirLocalOrigin,
  HirProgram,
  HirStmt,
} from "../../../microts/compiler/hir/nodes.ts";
import type { HostAttr, HostStyleEntry } from "../../../microts/compiler/hir/ops-view.ts";
import type { VueSfcInfo } from "../../../microts/compiler/hir/ops-vue.ts";
import { type DefId, type FileId, idOf, type LocalId, type ModuleId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { expectKind } from "../../../microts/compiler/types/ty.ts";

export interface Sample {
  readonly name: string;
  readonly types: TypeInterner;
  readonly program: HirProgram;
}

export const SPAN = Span.of(idOf<FileId>(0), 0, 1);

export type ParamSpec = readonly [name: string, ty: TyId];

export interface FnSpec {
  readonly params?: readonly ParamSpec[];
  /** Default: unit. */
  readonly ret?: TyId;
  readonly async?: boolean;
  readonly exported?: boolean;
  readonly role?: HirFnRole;
  readonly vue?: VueSfcInfo;
}

export type Body = (f: FnKit, ...params: LocalId[]) => void;
/** Builds the expression a function returns, with that function as the current one. */
export type Value = (f: FnKit, ...params: LocalId[]) => HirExpr;

// Host attributes. With `bound` the value is a thunk.

export function classAttr(value: HirExpr, bound = false): HostAttr {
  return { kind: "class", value, bound, span: SPAN };
}

export function propAttr(name: string, value: HirExpr, bound = false): HostAttr {
  return { kind: "prop", name, value, bound, span: SPAN };
}

export function eventAttr(event: string, handler: HirExpr, bound = false): HostAttr {
  return { kind: "event", event, handler, bound, span: SPAN };
}

export function refAttr(target: HirExpr): HostAttr {
  return { kind: "ref", target, span: SPAN };
}

export function styleAttr(...entries: HostStyleEntry[]): HostAttr {
  return { kind: "style", entries, span: SPAN };
}

export function styleProp(prop: string, value: HirExpr, bound = false): HostStyleEntry {
  return { kind: "prop", prop, value, bound, span: SPAN };
}

export function styleSpread(value: HirExpr, bound = false): HostStyleEntry {
  return { kind: "spread", value, bound, span: SPAN };
}

export class Kit {
  readonly t = new TypeInterner();
  readonly b: HirBuilder;

  constructor(dialect: Dialect) {
    this.b = new HirBuilder(this.t, dialect);
  }

  module(name: string): ModuleKit {
    return new ModuleKit(this, name);
  }

  sample(name: string, entry: HirEntry): Sample {
    return { name, types: this.t, program: this.b.finish(entry) };
  }

  /** For a function that is referred to before it is defined; `define` completes it. */
  declare(module: ModuleId, parent: DefId | null, name: string, spec: FnSpec): DefId {
    const { params = [], ret = this.t.unit, async = false, exported = false, role = "function" } = spec;
    const signature = { typeParams: [], params: params.map(([, ty]) => ty), ret };
    return this.b.declareFn({ name, module, span: SPAN, role, parent, async, exported, signature });
  }

  /** Declares and defines a function; `body` runs in between and refers to the function as `f.id`. */
  fn(module: ModuleId, parent: DefId | null, name: string, spec: FnSpec, body: Body): DefId {
    const id = this.declare(module, parent, name, spec);
    this.define(id, module, spec.params ?? [], spec.vue ?? null, body);
    return id;
  }

  /** A function with one type parameter `T`. */
  generic(
    module: ModuleId,
    parent: DefId | null,
    name: string,
    signature: (T: TyId) => { readonly params: readonly ParamSpec[]; readonly ret: TyId },
    body: (f: FnKit, T: TyId, ...params: LocalId[]) => void,
  ): DefId {
    const role = parent === null ? "function" : "lambda";
    const id = this.b.declareFn({ name, module, span: SPAN, role, parent, async: false, exported: false });
    const param = this.b.typeParam({ name: "T", span: SPAN, owner: id, constraint: null });
    const T = this.t.param(param);
    const { params, ret } = signature(T);
    this.b.setSignature(id, { typeParams: [param], params: params.map(([, ty]) => ty), ret });
    this.define(id, module, params, null, (f, ...locals) => body(f, T, ...locals));
    return id;
  }

  define(id: DefId, module: ModuleId, params: readonly ParamSpec[], vue: VueSfcInfo | null, body: Body): void {
    const f = new FnKit(this, module, id);
    const locals = params.map(([name, ty]) => f.local(name, ty, "param"));
    const block = f.block(() => body(f, ...locals));
    this.b.defineFn(id, { params: locals.map((local) => ({ local, span: SPAN })), body: block, vue });
  }

  // Expressions

  i32(value: number): HirExpr {
    return this.b.int(BigInt(value), this.t.i32, SPAN);
  }

  f32(value: number): HirExpr {
    return this.b.float(value, this.t.f32, SPAN);
  }

  str(value: string): HirExpr {
    return this.b.str(value, SPAN);
  }

  local(id: LocalId): HirExpr {
    return this.b.localRef(id, SPAN);
  }

  global(id: DefId): HirExpr {
    return this.b.globalRef(id, SPAN);
  }

  fnRef(id: DefId, ...typeArgs: TyId[]): HirExpr {
    return this.b.fnRef(id, SPAN, typeArgs);
  }

  /** A reference to a nested function declaration or to a `const` bound to a function expression. */
  lambda(id: DefId, ...typeArgs: TyId[]): HirExpr {
    return this.b.lambda(id, SPAN, typeArgs);
  }

  call(callee: HirExpr, ...args: HirExpr[]): HirExpr {
    return this.b.call(callee, args, SPAN);
  }

  bin(op: HirBinaryOp, left: HirExpr, right: HirExpr): HirExpr {
    return this.b.binary(op, left, right, SPAN);
  }

  set(place: HirExpr, value: HirExpr, op: HirAssignOp = "set"): HirExpr {
    return this.b.assign(place, op, value, SPAN);
  }

  not(operand: HirExpr): HirExpr {
    return this.b.unary("not", operand, SPAN);
  }

  isSome(operand: HirExpr): HirExpr {
    return this.b.unary("isSome", operand, SPAN);
  }

  cond(cond: HirExpr, then: HirExpr, otherwise: HirExpr): HirExpr {
    return this.b.expr("cond", { cond, then, else: otherwise }, then.ty, SPAN);
  }

  coalesce(left: HirExpr, right: HirExpr): HirExpr {
    return this.b.expr("logical", { op: "coalesce", left, right }, right.ty, SPAN);
  }

  /** A present value of an option type. */
  some(value: HirExpr): HirExpr {
    return this.b.coerce("some", value, this.t.option(value.ty));
  }

  /** `value!` and, with the proof "flow", a value the control flow has shown to be present. */
  present(value: HirExpr, proof: "flow" | "assert" = "flow"): HirExpr {
    return this.b.narrow("some", proof, value, expectKind(this.t.get(value.ty), "option").inner);
  }

  /** An object literal of the object type `ty`. */
  object(ty: TyId, values: Readonly<Record<string, HirExpr>>): HirExpr {
    const { shape } = expectKind(this.t.get(ty), "object");
    const parts = Object.entries(values).map(([name, value]) => ({ kind: "field", name, value, span: SPAN }) as const);
    return this.b.expr("object", { shape, parts }, ty, SPAN);
  }

  array(elem: TyId, ...items: HirExpr[]): HirExpr {
    return this.b.expr("array", { parts: items.map((value) => ({ kind: "item", value }) as const) }, this.t.array(elem), SPAN);
  }

  /** `array[at]` as a read. */
  index(array: HirExpr, at: HirExpr): HirExpr {
    return this.b.index(array, at, SPAN);
  }

  /** A property of an object; its type comes from the shape. */
  field(object: HirExpr, name: string): HirExpr {
    const ty = this.t.fieldType(object.ty, name);
    if (ty === undefined) throw new Error(`no property ${name}`);
    return this.b.expr("field", { object, name }, ty, SPAN);
  }

  tupleField(object: HirExpr, index: number, ty: TyId): HirExpr {
    return this.b.expr("tupleField", { object, index }, ty, SPAN);
  }

  text(...parts: (string | HirExpr)[]): HirExpr {
    return this.b.template(
      parts.map((part) => (typeof part === "string" ? { kind: "text", value: part } : { kind: "expr", value: part })),
      SPAN,
    );
  }

  log(...parts: (string | HirExpr)[]): HirExpr {
    return this.b.expr("intrinsic", { op: "host.log", typeArgs: [], args: [this.text(...parts)] }, this.t.unit, SPAN);
  }

  length(array: HirExpr): HirExpr {
    return this.b.expr("intrinsic", { op: "arr.length", typeArgs: [], args: [array] }, this.t.i32, SPAN);
  }

  await(task: HirExpr): HirExpr {
    return this.b.await(task, SPAN);
  }

  /** The type of a class literal. */
  get styleClass(): TyId {
    return this.t.newtypeOf(this.t.internNewtype("StyleClass", this.t.i32, "style"));
  }

  classLit(text: string): HirExpr {
    return this.b.expr("view.classLit", { text }, this.styleClass, SPAN);
  }

  /** The value as a view: itself, or what the UI shows for it. */
  view(value: HirExpr): HirExpr {
    return value.ty === this.t.view ? value : this.b.coerce("to-view", value, this.t.view);
  }

  // Solid

  signalTy(value: TyId): TyId {
    return this.t.tuple([this.t.fn([], value), this.setterTy(value)]);
  }

  setterTy(value: TyId): TyId {
    return this.t.cell(value, "write", "solid-signal");
  }

  createSignal(init: HirExpr): HirExpr {
    return this.b.expr("solid.createSignal", { init, equals: { kind: "identity" } }, this.signalTy(init.ty), SPAN);
  }

  solidText(value: string): HirExpr {
    return this.b.expr("solid.text", { value }, this.t.view, SPAN);
  }

  /** `{value}` evaluated once. `FnKit.insert` is the insertion that follows its value. */
  insert(value: HirExpr): HirExpr {
    return this.b.expr("solid.insert", { value: this.view(value), bound: false }, this.t.view, SPAN);
  }

  setSignal(setter: HirExpr, value: HirExpr): HirExpr {
    return this.b.expr("solid.setSignal", { setter, value, updater: false }, expectKind(this.t.get(setter.ty), "cell").inner, SPAN);
  }

  textElement(...children: HirExpr[]): HirExpr {
    return this.b.expr("solid.element", { element: "Text", attrs: [], children }, this.t.view, SPAN);
  }
}

/** A source module. Its init function is declared with it and holds the statements given to `finish`. */
export class ModuleKit {
  readonly id: ModuleId;
  readonly init: DefId;
  private readonly items: DefId[] = [];
  private readonly exports = new Map<string, DefId>();

  constructor(
    private readonly k: Kit,
    name: string,
  ) {
    this.id = k.b.declareModule({ file: idOf<FileId>(0), name, kind: "source" });
    const signature = { typeParams: [], params: [], ret: k.t.unit };
    this.init = k.b.declareFn({ name: "init", module: this.id, span: SPAN, role: "module-init", parent: null, async: false, exported: false, signature });
  }

  global(name: string, ty: TyId, { mutable = false, exported = false } = {}): DefId {
    return this.item(name, exported, this.k.b.global({ name, module: this.id, span: SPAN, ty, mutable, exported }));
  }

  fn(name: string, spec: FnSpec, body: Body): DefId {
    return this.item(name, spec.exported ?? false, this.k.fn(this.id, null, name, spec, body));
  }

  /** A function of a module that another module refers to before `Kit.define` gives it a body. */
  declare(name: string, spec: FnSpec): DefId {
    return this.item(name, spec.exported ?? false, this.k.declare(this.id, null, name, spec));
  }

  item(name: string, exported: boolean, def: DefId): DefId {
    this.items.push(def);
    if (exported) this.exports.set(name, def);
    return def;
  }

  finish(body: Body = () => {}, imports: readonly ModuleId[] = []): ModuleId {
    this.k.define(this.init, this.id, [], null, body);
    this.k.b.finishModule(this.id, { items: this.items, init: this.init, exports: this.exports, imports });
    return this.id;
  }
}

/** Appends statements to the innermost open block of one function. */
export class FnKit {
  private stmts: HirStmt[] = [];

  constructor(
    private readonly k: Kit,
    private readonly module: ModuleId,
    readonly id: DefId,
  ) {}

  local(name: string, ty: TyId, origin: HirLocalOrigin, mutable = false): LocalId {
    return this.k.b.local({ name, ty, mutable, owner: this.id, origin, span: SPAN });
  }

  add(stmt: HirStmt): void {
    this.stmts.push(stmt);
  }

  do(expr: HirExpr): void {
    this.add(this.k.b.exprStmt(expr));
  }

  /** `const name = init`, with the type of `init`. */
  const(name: string, init: HirExpr, origin: HirLocalOrigin = "let"): LocalId {
    const local = this.local(name, init.ty, origin);
    this.add(this.k.b.let(local, init, SPAN));
    return local;
  }

  /** `let name = init`. */
  var(name: string, init: HirExpr): LocalId {
    const local = this.local(name, init.ty, "let", true);
    this.add(this.k.b.let(local, init, SPAN));
    return local;
  }

  /** `const [get, set] = createSignal(init)`. */
  signal(get: string, set: string, init: HirExpr): readonly [get: LocalId, set: LocalId] {
    return this.signalPair(get, set, init.ty, this.k.createSignal(init));
  }

  /** `const [get, set] = create`, where `create` makes a signal of `value`. */
  signalPair(get: string, set: string, value: TyId, create: HirExpr): readonly [get: LocalId, set: LocalId] {
    const { k } = this;
    const pair = this.const("pair", create, "temp");
    return [
      this.const(get, k.tupleField(k.local(pair), 0, k.t.fn([], value))),
      this.const(set, k.tupleField(k.local(pair), 1, k.setterTy(value))),
    ];
  }

  return(value: HirExpr | null = null): void {
    this.add(this.k.b.return(value, SPAN));
  }

  block(body: () => void): HirBlock {
    const outer = this.stmts;
    const inner: HirStmt[] = [];
    this.stmts = inner;
    body();
    this.stmts = outer;
    return this.k.b.block(inner, SPAN);
  }

  /** A nested function declaration, or a `const` bound to a function expression: `Kit.lambda` refers to it. */
  fn(name: string, spec: FnSpec, body: Body): DefId {
    return this.k.fn(this.module, this.id, name, { role: "lambda", ...spec }, body);
  }

  /** A function expression at the place it is used. */
  lambda(name: string, spec: FnSpec, body: Body): HirExpr {
    return this.k.lambda(this.fn(name, spec, body));
  }

  /** `(…params) => value`, written as a function in the source. */
  arrow(name: string, params: readonly ParamSpec[], ret: TyId, value: Value): HirExpr {
    return this.lambda(name, { params, ret }, (f, ...locals) => f.return(value(f, ...locals)));
  }

  /** The value of a deferred position: an expression of the source that the compiler defers. */
  thunk(name: string, value: Value): HirExpr {
    return this.k.b.thunk({ name, parent: this.id, span: SPAN }, (def) => {
      const f = new FnKit(this.k, this.module, def);
      const result = value(f);
      if (f.stmts.length > 0) throw new Error(`the thunk ${name} has statements`);
      return result;
    });
  }

  /** `{value}` in Solid JSX where the value is dynamic. */
  insert(value: Value): HirExpr {
    const { k } = this;
    return k.b.expr("solid.insert", { value: this.thunk("insert", (f) => k.view(value(f))), bound: true }, k.t.view, SPAN);
  }
}
