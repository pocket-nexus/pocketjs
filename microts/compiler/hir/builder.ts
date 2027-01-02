import { assert, bug } from "../support/assert.ts";
import { type DefId, type EnumId, type ExprId, idOf, IndexVec, type LocalId, type ModuleId, type TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { admits } from "../types/absence.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue } from "../types/keys.ts";
import { expectKind } from "../types/ty.ts";
import type {
  Dialect,
  HirAssignOp,
  HirBinaryOp,
  HirBlock,
  HirCoerceKind,
  HirCompareOp,
  HirDef,
  HirEntry,
  HirExpr,
  HirExprKind,
  HirExternFnDef,
  HirExternGlobalDef,
  HirFnDef,
  HirGlobalDef,
  HirLiteral,
  HirLocal,
  HirModule,
  HirNarrowKind,
  HirNarrowProof,
  HirProgram,
  HirStmt,
  HirStmtKind,
  HirTemplatePart,
  HirTypeParamDef,
  HirUnaryOp,
} from "./nodes.ts";

export type HirExprOf<K extends HirExprKind> = Extract<HirExpr, { readonly kind: K }>;
export type HirStmtOf<K extends HirStmtKind> = Extract<HirStmt, { readonly kind: K }>;
/** The fields of an expression kind that `HirBuilder.expr` does not take as parameters. */
export type HirExprFields<K extends HirExprKind> = Omit<HirExprOf<K>, "kind" | "id" | "ty" | "span">;
export type HirStmtFields<K extends HirStmtKind> = Omit<HirStmtOf<K>, "kind" | "span">;

/** What a reference to a function needs to know before its body exists. */
export interface HirFnSignature {
  /** Definitions made by `typeParam` with this function as owner. */
  readonly typeParams: readonly DefId[];
  /** One type per parameter; for a method the first is the receiver's. */
  readonly params: readonly TyId[];
  /** For an async function the awaited type. */
  readonly ret: TyId;
}

export interface HirFnHeader extends Pick<HirFnDef, "name" | "module" | "span" | "role" | "parent" | "async" | "exported" | "getter"> {
  /**
   * Absent when the signature mentions type parameters of the function itself: those
   * need the function's id first. `setSignature` supplies it then.
   */
  readonly signature?: HirFnSignature;
}

/** A thunk takes its module from the function around it and its result type from its value. */
export interface HirThunkHeader extends Pick<HirFnDef, "name" | "span"> {
  /** The function that evaluates the position the thunk fills. */
  readonly parent: DefId;
}

/** Parameters in signature order, each a local of origin "param" owned by the function. */
export type HirFnBody = Pick<HirFnDef, "params" | "body" | "vue">;
export type HirModuleHeader = Pick<HirModule, "file" | "name" | "kind">;
export type HirModuleContents = Pick<HirModule, "items" | "init" | "exports" | "imports">;

interface PendingFn {
  readonly kind: "pendingFn";
  readonly header: HirFnHeader;
}

/**
 * Constructs an HIR program. Ids are issued in call order, so the order of calls fixes
 * the order of the tables: modules are declared in initialisation order, the entry last.
 *
 * Functions and modules are made in two steps, `declare…` and `define…`/`finish…`, so
 * that an expression can refer to a function whose body is not built yet. `thunk` makes
 * the function of a deferred position in one call.
 *
 * `expr` and `stmt` construct every kind; the named constructors below them cover the
 * kinds whose type follows from their operands or from the tables.
 */
export class HirBuilder {
  private readonly modules = new IndexVec<ModuleId, HirModule | HirModuleHeader>();
  private readonly defs = new IndexVec<DefId, HirDef | PendingFn>();
  private readonly signatures = new Map<DefId, HirFnSignature>();
  private readonly locals = new IndexVec<LocalId, HirLocal>();
  private exprCount = 0;
  private finished = false;

  constructor(
    readonly types: TypeInterner,
    readonly dialect: Dialect,
  ) {}

  // Modules

  declareModule(header: HirModuleHeader): ModuleId {
    this.checkOpen();
    return this.modules.push(header);
  }

  finishModule(id: ModuleId, contents: HirModuleContents): void {
    this.checkOpen();
    const header = this.modules.get(id);
    if ("items" in header) bug(`module ${header.name} is already finished`);
    const { file, name, kind } = header;
    const { items, init, exports, imports } = contents;
    this.modules.set(id, { id, file, name, kind, items, init, exports, imports });
  }

  // Definitions

  declareFn(header: HirFnHeader): DefId {
    this.checkOpen();
    const id = this.defs.push({ kind: "pendingFn", header });
    if (header.signature !== undefined) this.signatures.set(id, header.signature);
    return id;
  }

  /** For a function declared without a signature. */
  setSignature(id: DefId, signature: HirFnSignature): void {
    this.checkOpen();
    const { header } = this.pending(id);
    assert(!this.signatures.has(id), `the signature of ${header.name} is already set`);
    this.signatures.set(id, signature);
  }

  defineFn(id: DefId, { params, body, vue }: HirFnBody): void {
    this.checkOpen();
    const { name, module, span, role, parent, async, exported, getter } = this.pending(id).header;
    const { typeParams, params: types, ret } = this.signature(id);
    assert(params.length === types.length, `${name} has ${types.length} parameters, ${params.length} were defined`);
    params.forEach((param, i) => {
      const local = this.locals.get(param.local);
      assert(local.owner === id && local.origin === "param", `${local.name} is not a parameter of ${name}`);
      assert(local.ty === types[i], `parameter ${local.name} of ${name} has another type than its signature`);
    });
    assert((vue !== null) === (role === "sfc-setup"), `${name}: component macros belong to an "sfc-setup" function`);
    const def: HirFnDef = { kind: "fn", id, name, module, span, role, parent, typeParams, params, ret, async, exported, ...(getter === undefined ? {} : { getter }), body, vue };
    this.defs.set(id, def);
  }

  /**
   * The value of a deferred position: a `lambda` of a new "thunk" definition in `parent`
   * whose body returns the expression `build` makes. `build` gets the definition, which is
   * the owner of the locals and the parent of the functions made for that expression. The
   * node has the type `fn() → T` for a value of type `T`.
   */
  thunk({ name, parent, span }: HirThunkHeader, build: (def: DefId) => HirExpr): HirExprOf<"lambda"> {
    const def = this.declareFn({ name, module: this.moduleOf(parent), span, role: "thunk", parent, async: false, exported: false });
    const value = build(def);
    this.setSignature(def, { typeParams: [], params: [], ret: value.ty });
    this.defineFn(def, { params: [], body: this.block([this.return(value, span)], span), vue: null });
    return this.lambda(def, span);
  }

  typeParam(fields: Omit<HirTypeParamDef, "kind" | "id">): DefId {
    this.checkOpen();
    return this.defs.pushWith((id) => ({ kind: "typeParam", id, ...fields }));
  }

  global(fields: Omit<HirGlobalDef, "kind" | "id">): DefId {
    this.checkOpen();
    return this.defs.pushWith((id) => ({ kind: "global", id, ...fields }));
  }

  externFn(fields: Omit<HirExternFnDef, "kind" | "id">): DefId {
    this.checkOpen();
    return this.defs.pushWith((id) => ({ kind: "externFn", id, ...fields }));
  }

  externGlobal(fields: Omit<HirExternGlobalDef, "kind" | "id">): DefId {
    this.checkOpen();
    return this.defs.pushWith((id) => ({ kind: "externGlobal", id, ...fields }));
  }

  local(fields: Omit<HirLocal, "id">): LocalId {
    this.checkOpen();
    return this.locals.pushWith((id) => ({ id, ...fields }));
  }

  localInfo(id: LocalId): HirLocal {
    return this.locals.get(id);
  }

  /** The type of the function as a value, with its type parameters replaced. */
  fnType(id: DefId, typeArgs: readonly TyId[] = []): TyId {
    const { name, typeParams, params, ret, async } = this.callable(id);
    assert(typeArgs.length === typeParams.length, `${name} takes ${typeParams.length} type arguments, not ${typeArgs.length}`);
    const mapping = new Map<DefId, TyId>();
    typeArgs.forEach((arg, i) => {
      const param = typeParams[i];
      if (param !== undefined) mapping.set(param, arg);
    });
    return this.types.substitute(this.types.fn(params, ret, async), mapping);
  }

  finish(entry: HirEntry): HirProgram {
    this.checkOpen();
    const modules = this.modules.map((m) => ("items" in m ? m : bug(`module ${m.name} was declared and not finished`)));
    const defs = this.defs.map((d) => (d.kind === "pendingFn" ? bug(`function ${d.header.name} was declared and not defined`) : d));
    this.finished = true;
    return { dialect: this.dialect, modules, defs, locals: this.locals, exprCount: this.exprCount, entry };
  }

  // Nodes of any kind

  expr<K extends HirExprKind>(kind: K, fields: HirExprFields<K>, ty: TyId, span: Span): HirExprOf<K> {
    this.checkOpen();
    const base = { kind, id: idOf<ExprId>(this.exprCount++), ty, span };
    // The parameters are exactly the fields of the one member of HirExpr with this kind;
    // TypeScript does not reduce the Extract of a generic K to see it.
    return { ...base, ...fields } as HirExprOf<K>;
  }

  stmt<K extends HirStmtKind>(kind: K, fields: HirStmtFields<K>, span: Span): HirStmtOf<K> {
    // As in `expr`.
    return { kind, ...fields, span } as HirStmtOf<K>;
  }

  block(stmts: readonly HirStmt[], span: Span): HirBlock {
    return { stmts, span };
  }

  // Statements

  let(local: LocalId, init: HirExpr | null, span: Span): HirStmtOf<"let"> {
    return this.stmt("let", { local, init }, span);
  }

  globalInit(def: DefId, value: HirExpr, span: Span): HirStmtOf<"globalInit"> {
    return this.stmt("globalInit", { def, value }, span);
  }

  exprStmt(expr: HirExpr): HirStmtOf<"expr"> {
    return this.stmt("expr", { expr }, expr.span);
  }

  return(value: HirExpr | null, span: Span): HirStmtOf<"return"> {
    return this.stmt("return", { value }, span);
  }

  throw(value: HirExpr, span: Span): HirStmtOf<"throw"> {
    return this.stmt("throw", { value }, span);
  }

  // Constants

  literal(value: HirLiteral, ty: TyId, span: Span): HirExprOf<"literal"> {
    return this.expr("literal", { value }, ty, span);
  }

  bool(value: boolean, span: Span): HirExprOf<"literal"> {
    return this.literal({ kind: "bool", value }, this.types.bool, span);
  }

  int(value: bigint, ty: TyId, span: Span): HirExprOf<"literal"> {
    return this.literal({ kind: "int", value }, ty, span);
  }

  float(value: number, ty: TyId, span: Span): HirExprOf<"literal"> {
    return this.literal({ kind: "float", value }, ty, span);
  }

  str(value: string, span: Span): HirExprOf<"literal"> {
    return this.literal({ kind: "str", value }, this.types.str, span);
  }

  unitLit(span: Span): HirExprOf<"literal"> {
    return this.literal({ kind: "unit" }, this.types.unit, span);
  }

  /** `undefined` at the option type `ty`, which admits it. */
  none(ty: TyId, span: Span): HirExprOf<"literal"> {
    assert(expectKind(this.types.get(ty), "option").absent === "undefined", "the type admits undefined");
    return this.literal({ kind: "none" }, ty, span);
  }

  /** `null` at the type `null`, or at an option that admits it. */
  nullLit(ty: TyId, span: Span): HirExprOf<"literal"> {
    assert(admits(this.types, ty, "null"), "the type admits null");
    return this.literal({ kind: "null" }, ty, span);
  }

  /** The variant of `def` with the value `value`. */
  enumLit(def: EnumId, value: LiteralValue, span: Span): HirExprOf<"enumLit"> {
    const variant = this.types.enumDef(def).variants.indexOf(value);
    assert(variant >= 0, `an enum has no variant ${value}`);
    return this.expr("enumLit", { def, variant }, this.types.enumOf(def), span);
  }

  /** Stands for a construct that was reported with a diagnostic. */
  error(span: Span): HirExprOf<"error"> {
    return this.expr("error", {}, this.types.error, span);
  }

  // References

  localRef(local: LocalId, span: Span): HirExprOf<"local"> {
    return this.expr("local", { local }, this.locals.get(local).ty, span);
  }

  globalRef(def: DefId, span: Span): HirExprOf<"global"> {
    const info = this.defs.get(def);
    if (info.kind !== "global" && info.kind !== "externGlobal") bug(`definition ${def} is a "${info.kind}", not a module-level binding`);
    return this.expr("global", { def }, info.ty, span);
  }

  fnRef(def: DefId, span: Span, typeArgs: readonly TyId[] = []): HirExprOf<"fnRef"> {
    return this.expr("fnRef", { def, typeArgs }, this.fnType(def, typeArgs), span);
  }

  /** `typeArgs` are the arguments of a generic nested function. */
  lambda(def: DefId, span: Span, typeArgs: readonly TyId[] = []): HirExprOf<"lambda"> {
    return this.expr("lambda", { def, typeArgs }, this.fnType(def, typeArgs), span);
  }

  // Members

  /** A read of an element: an option, or the element type for a constant index inside a fixed array. */
  index(object: HirExpr, index: HirExpr, span: Span): HirExprOf<"index"> {
    const target = this.indexTarget(object, index, span);
    return this.isError(target.ty) || this.isInsideFixed(object.ty, index) ? target : { ...target, ty: this.types.option(target.ty) };
  }

  /** An element as the target of an assignment: the element type. */
  indexTarget(object: HirExpr, index: HirExpr, span: Span): HirExprOf<"index"> {
    const elem = this.isError(object.ty) ? object.ty : this.types.elementType(object.ty);
    return this.expr("index", { object, index }, elem ?? bug("an index applies to an array"), span);
  }

  /** The type is that of the property each variant of the key's enum names. */
  keyedField(object: HirExpr, key: HirExpr, span: Span): HirExprOf<"keyedField"> {
    const failed = [object, key].find((part) => this.isError(part.ty));
    if (failed !== undefined) return this.expr("keyedField", { object, key }, failed.ty, span);
    const [variant] = this.types.enumDef(expectKind(this.types.get(key.ty), "enum").def).variants;
    const ty = variant === undefined ? undefined : this.types.fieldType(object.ty, String(variant));
    return this.expr("keyedField", { object, key }, ty ?? bug(`the object has no property ${variant}`), span);
  }

  /** The type is an option of the body's, and `unit` for a body of type `unit`. */
  optChain(base: HirExpr, binder: LocalId, body: HirExpr, span: Span): HirExprOf<"optChain"> {
    return this.expr("optChain", { base, binder, body }, this.isError(body.ty) ? body.ty : this.types.option(body.ty), span);
  }

  /** `ref.value`. The type is that of the value the cell holds. */
  refValue(ref: HirExpr, span: Span): HirExprOf<"vue.refValue"> {
    return this.expr("vue.refValue", { ref }, this.cellValue(ref), span);
  }

  /** The object a `reactive(…)` cell holds. */
  reactiveValue(reactive: HirExpr, span: Span): HirExprOf<"vue.reactiveValue"> {
    return this.expr("vue.reactiveValue", { reactive }, this.cellValue(reactive), span);
  }

  // Operators

  unary(op: HirUnaryOp, operand: HirExpr, span: Span): HirExprOf<"unary"> {
    return this.expr("unary", { op, operand }, op === "isSome" || op === "isNull" || op === "isUndefined" ? this.types.bool : operand.ty, span);
  }

  binary(op: HirBinaryOp, left: HirExpr, right: HirExpr, span: Span): HirExprOf<"binary"> {
    return this.expr("binary", { op, left, right }, isCompareOp(op) ? this.types.bool : left.ty, span);
  }

  template(parts: readonly HirTemplatePart[], span: Span): HirExprOf<"template"> {
    return this.expr("template", { parts }, this.types.str, span);
  }

  /** The type is the callee's result, or the task of it for an async function. */
  call(callee: HirExpr, args: readonly HirExpr[], span: Span): HirExprOf<"call"> {
    const fn = this.types.get(callee.ty);
    if (fn.kind === "error") return this.expr("call", { callee, args }, callee.ty, span);
    const { ret, async } = expectKind(fn, "fn");
    return this.expr("call", { callee, args }, async ? this.types.task(ret) : ret, span);
  }

  /** The type is that of the place; for `coalesce` that of the value, since the place then holds one. */
  assign(place: HirExpr, op: HirAssignOp, value: HirExpr, span: Span): HirExprOf<"assign"> {
    return this.expr("assign", { place, op, value }, op === "coalesce" ? value.ty : place.ty, span);
  }

  coerce(how: HirCoerceKind, value: HirExpr, ty: TyId): HirExprOf<"coerce"> {
    return this.expr("coerce", { how, value }, ty, value.span);
  }

  narrow(how: HirNarrowKind, proof: HirNarrowProof, value: HirExpr, ty: TyId, span: Span = value.span): HirExprOf<"narrow"> {
    return this.expr("narrow", { how, proof, value }, ty, span);
  }

  /** The type is the result of the task. */
  await(value: HirExpr, span: Span): HirExprOf<"await"> {
    const task = this.types.get(value.ty);
    return this.expr("await", { value }, task.kind === "error" ? value.ty : expectKind(task, "task").result, span);
  }

  // Internals

  private isError(ty: TyId): boolean {
    return ty === this.types.error;
  }

  private isInsideFixed(array: TyId, index: HirExpr): boolean {
    const ty = this.types.get(array);
    if (ty.kind !== "fixed" || index.kind !== "literal" || index.value.kind !== "int") return false;
    return index.value.value >= 0n && index.value.value < BigInt(ty.len);
  }

  private cellValue(cell: HirExpr): TyId {
    return this.isError(cell.ty) ? cell.ty : expectKind(this.types.get(cell.ty), "cell").inner;
  }

  private moduleOf(fn: DefId): ModuleId {
    const def = this.defs.get(fn);
    if (def.kind === "pendingFn") return def.header.module;
    return def.kind === "fn" ? def.module : bug(`definition ${fn} is a "${def.kind}", not a function`);
  }

  private callable(id: DefId): HirFnSignature & { readonly name: string; readonly async: boolean } {
    const def = this.defs.get(id);
    switch (def.kind) {
      case "externFn":
        return { name: def.name, typeParams: [], params: def.params.map((p) => p.ty), ret: def.ret, async: def.async };
      case "fn":
        return { name: def.name, async: def.async, ...this.signature(id) };
      case "pendingFn":
        return { name: def.header.name, async: def.header.async, ...this.signature(id) };
      default:
        return bug(`definition ${id} is a "${def.kind}", not a function`);
    }
  }

  private signature(id: DefId): HirFnSignature {
    return this.signatures.get(id) ?? bug(`function ${id} was declared without a signature and none was set`);
  }

  private pending(id: DefId): PendingFn {
    const def = this.defs.get(id);
    return def.kind === "pendingFn" ? def : bug(`definition ${id} is not a declared, undefined function`);
  }

  private checkOpen(): void {
    assert(!this.finished, "the program is finished");
  }
}

function isCompareOp(op: HirBinaryOp): op is HirCompareOp {
  return op === "eq" || op === "ne" || op === "lt" || op === "le" || op === "gt" || op === "ge";
}
