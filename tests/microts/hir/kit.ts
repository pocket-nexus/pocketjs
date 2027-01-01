// A short notation for HIR programs in tests, on top of HirBuilder: a function body is
// written as calls that append statements, and every node has the same span.

import { HirBuilder } from "../../../microts/compiler/hir/builder.ts";
import type {
  Dialect,
  HirArithOp,
  HirBinaryOp,
  HirBlock,
  HirEntry,
  HirExpr,
  HirFnRole,
  HirLocalOrigin,
  HirProgram,
  HirStmt,
} from "../../../microts/compiler/hir/nodes.ts";
import type { VueSfcInfo } from "../../../microts/compiler/hir/ops-vue.ts";
import { type DefId, type FileId, idOf, type LocalId, type ModuleId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";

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

type Body = (f: FnKit, ...params: LocalId[]) => void;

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

  /** Declares and defines a function; `body` runs in between, so it can refer to the function. */
  fn(module: ModuleId, parent: DefId | null, name: string, spec: FnSpec, body: Body): DefId {
    const { params = [], ret = this.t.unit, async = false, exported = false, role = "function", vue = null } = spec;
    const signature = { typeParams: [], params: params.map(([, ty]) => ty), ret };
    const id = this.b.declareFn({ name, module, span: SPAN, role, parent, async, exported, signature });
    this.define(id, module, params, vue, body);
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

  call(callee: HirExpr, ...args: HirExpr[]): HirExpr {
    return this.b.call(callee, args, SPAN);
  }

  bin(op: HirBinaryOp, left: HirExpr, right: HirExpr): HirExpr {
    return this.b.binary(op, left, right, SPAN);
  }

  set(place: HirExpr, value: HirExpr, op: "set" | HirArithOp = "set"): HirExpr {
    return this.b.assign(place, op, value, SPAN);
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
    return this.t.newtypeOf(this.t.internNewtype("StyleClass", this.t.i32));
  }

  classLit(text: string): HirExpr {
    return this.b.expr("view.classLit", { text }, this.styleClass, SPAN);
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

  insert(value: HirExpr): HirExpr {
    return this.b.expr("solid.insert", { value }, this.t.view, SPAN);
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
    const { k } = this;
    const pair = this.const("pair", k.createSignal(init), "temp");
    return [
      this.const(get, k.tupleField(k.local(pair), 0, k.t.fn([], init.ty))),
      this.const(set, k.tupleField(k.local(pair), 1, k.setterTy(init.ty))),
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

  lambda(name: string, spec: FnSpec, body: Body): HirExpr {
    const def = this.k.fn(this.module, this.id, name, { role: "lambda", ...spec }, body);
    return this.k.b.lambda(def, SPAN);
  }

  /** `() => value(f)`. */
  thunk(name: string, ret: TyId, value: (f: FnKit) => HirExpr): HirExpr {
    return this.lambda(name, { ret }, (f) => f.return(value(f)));
  }
}
