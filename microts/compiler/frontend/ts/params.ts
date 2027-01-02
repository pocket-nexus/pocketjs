// Parameters: their types, their locals, and the statements that apply defaults and take
// patterns apart.
//
// A parameter with a default has an option type, and its caller passes an absent value
// for an omitted argument. The body starts with `p ??= default`, and the name of the
// source is the value `p` then holds: an argument that was given keeps its identity, and a
// default is made once per call.
import ts from "typescript";
import type { HirExpr, HirParam } from "../../hir/nodes.ts";
import { bug, unreachable } from "../../support/assert.ts";
import type { LocalId, TyId } from "../../support/ids.ts";
import { canBe, isOpen, testAbsence } from "./absence.ts";
import { coerceTo, fallbackOf, widenInferred } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { bindLocal, nameLocal } from "./decls.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import type { FnEntity, ParamDraft } from "./entities.ts";
import { bindPattern } from "./patterns.ts";
import { expectedOf, instanceType, openTypeParams, paramTypesOf, signatureOf } from "./signatures.ts";

/** What one parameter of the signature comes from. */
type Source =
  | { readonly kind: "receiver" }
  | { readonly kind: "written"; readonly node: ts.ParameterDeclaration }
  /** One element of `...args: [A, B]`, which is as many parameters as the tuple has elements. */
  | { readonly kind: "element"; readonly node: ts.ParameterDeclaration; readonly index: number; readonly count: number }
  /** A parameter of the expected type that the function does not write. */
  | { readonly kind: "unused" };

/**
 * The types of all parameters in signature order, the receiver first. An annotation comes
 * before the expected type. An optional or defaulted parameter is an option, and a rest
 * parameter is an array. Runs in the scope of the type parameters.
 */
export function parameterTypes(fn: FnEntity): readonly TyId[] {
  const { cx, params } = fn;
  const all = sourcesOf(fn);
  if (params.running) {
    // A default without an annotation refers to its own function.
    const at = all[params.types.length];
    const node = at?.kind === "written" ? at.node : fn.node;
    cx.error("MT2009", node ?? bug(`${fn.name} has no syntax`), `the type of a parameter of ${fn.name} depends on the function itself`, { help: "annotate the parameter" });
    fn.paramTypes = all.map((_, i) => params.types[i] ?? cx.types.error);
    return fn.paramTypes;
  }
  params.running = true;
  for (const [i, source] of all.entries()) {
    const ty = typeOf(fn, all, source, i);
    // The types are fixed once a default has asked for all of them.
    params.types.push(fn.paramTypes?.[i] ?? ty);
  }
  params.running = false;
  return params.types;
}

/** Makes the locals of the parameters and emits the statements that apply defaults and take patterns apart. */
export function lowerParameters(fn: FnEntity): readonly HirParam[] {
  const types = paramTypesOf(fn);
  makeUpTo(fn, sourcesOf(fn), types.length);
  for (const { stmts } of fn.params.made) for (const stmt of stmts) fn.cx.emit(stmt);
  return fn.params.made.map(({ param }) => param);
}

function sourcesOf(fn: FnEntity): readonly Source[] {
  const { cx, node, role, owner } = fn;
  const out: Source[] = role === "method" && owner !== null ? [{ kind: "receiver" }] : [];
  if (node === null) return out;
  const first = out.length;
  for (const param of node.parameters) {
    const count = param.dotDotDotToken === undefined ? null : tupleLength(cx, param);
    if (count === null) out.push({ kind: "written", node: param });
    else for (let index = 0; index < count; index++) out.push({ kind: "element", node: param, index, count });
  }
  const expected = expectedOf(fn)?.params.length ?? 0;
  while (out.length - first < expected) out.push({ kind: "unused" });
  return out;
}

/** The length of the tuple a rest parameter is, or null for an array. */
function tupleLength({ checker }: FnContext, param: ts.ParameterDeclaration): number | null {
  const type = checker.getTypeAtLocation(param);
  if (!checker.isTupleType(type)) return null;
  // `isTupleType` has established that it is a reference to a tuple type.
  const tuple = (type as ts.TupleTypeReference).target;
  return tuple.elementFlags.every((flag) => (flag & ts.ElementFlags.Required) !== 0) ? tuple.elementFlags.length : null;
}

function typeOf(fn: FnEntity, all: readonly Source[], source: Source, position: number): TyId {
  const { cx, owner } = fn;
  const { types } = cx;
  const expected = expectedOf(fn)?.params[position - (all[0]?.kind === "receiver" ? 1 : 0)] ?? null;
  switch (source.kind) {
    case "receiver":
      return instanceType(owner ?? bug("a method belongs to a class"), cx);
    case "unused":
      return expected ?? types.error;
    case "element": {
      if (expected !== null) return expected;
      const tuple = restType(cx, source.node);
      const ty = types.get(tuple);
      return ty.kind === "tuple" ? (ty.elems[source.index] ?? types.error) : ty.kind === "fixed" ? ty.elem : types.error;
    }
    case "written": {
      const { node } = source;
      const written = node.type === undefined ? null : cx.lowerTypeNode(node.type);
      if (written === null && expected !== null) return expected;
      if (written === null && node.initializer !== undefined) {
        // The checker's type does not say which number type a default such as `1` has.
        makeUpTo(fn, all, position);
        const value = widenInferred(cx, synth(cx, node.initializer));
        fn.params.fallbacks.set(position, value);
        return types.option(value.ty);
      }
      const ty = written ?? getterType(fn) ?? cx.lowerType(cx.tsType(node), node);
      if (node.dotDotDotToken !== undefined && types.get(ty).kind === "param") {
        cx.unsupported(node, `a rest parameter of the type \`${cx.program.typeText(ty)}\``, `each call would make a tuple type of its own: write the type of an array, such as \`...${node.name.getText()}: readonly T[]\``);
        return types.error;
      }
      // Callers that see only the expected type never leave the argument out.
      return isOptional(node) && ty !== expected ? types.option(ty) : ty;
    }
    default:
      return unreachable(source, "parameter source");
  }
}

/**
 * What the getter of the property yields, for a setter without an annotation: for the
 * checker it is the type of the parameter, and only the getter says which number type it is.
 * Null for any other function.
 */
function getterType(fn: FnEntity): TyId | null {
  const { cx, node } = fn;
  if (node === null || !ts.isSetAccessorDeclaration(node)) return null;
  const symbol = cx.checker.getSymbolAtLocation(node.name);
  const property = symbol === undefined ? undefined : cx.program.entities.get(symbol);
  if (property?.kind !== "accessor" || property.getter === null) return null;
  const { typeParams, ret } = signatureOf(property.getter, node);
  // Each accessor of a generic class has its own copy of the type parameters of the class.
  const own = openTypeParams(fn).map((def) => cx.types.param(def));
  return cx.types.substitute(ret, new Map(typeParams.flatMap((def, i) => (own[i] === undefined ? [] : [[def, own[i]] as const]))));
}

function restType(cx: FnContext, node: ts.ParameterDeclaration): TyId {
  return node.type === undefined ? cx.lowerType(cx.tsType(node), node) : cx.lowerTypeNode(node.type);
}

function isOptional(node: ts.ParameterDeclaration): boolean {
  return node.questionToken !== undefined || node.initializer !== undefined;
}

// ------------------------------------------------------------------------------------
// Locals and statements
// ------------------------------------------------------------------------------------

/** Makes the parameters before `end` whose types are known. */
function makeUpTo(fn: FnEntity, all: readonly Source[], end: number): void {
  const { made, types } = fn.params;
  while (made.length < end) {
    const position = made.length;
    const source = all[position];
    const ty = types[position];
    if (source === undefined || ty === undefined) return bug(`parameter ${position} of ${fn.name} has no type`);
    made.push(makeParameter(fn, source, ty, position));
  }
}

function makeParameter(fn: FnEntity, source: Source, ty: TyId, position: number): ParamDraft {
  const { cx } = fn;
  const at = source.kind === "written" || source.kind === "element" ? source.node : (fn.node ?? fn.owner?.node ?? bug(`${fn.name} has no syntax`));
  const span = cx.span(at);
  const unnamed = (name: string, mutable = false): LocalId => cx.local({ name, ty, mutable, origin: "param", span });
  switch (source.kind) {
    case "receiver":
      cx.receiver = unnamed("this");
      return { param: { local: cx.receiver, span }, stmts: [] };
    case "unused":
      return { param: { local: unnamed(`unused${position}`), span }, stmts: [] };
    case "element": {
      const local = unnamed(`${nameOf(source.node, position)}${source.index}`);
      const isLast = source.index === source.count - 1;
      const { stmts } = cx.collect(() => (isLast ? gather(fn, source.node, local, source.count) : undefined));
      return { param: { local, span }, stmts };
    }
    case "written": {
      const { node } = source;
      const { name } = node;
      // `x?: T`, a parameter without a default, and a default that no caller selects.
      if (node.initializer === undefined || cx.types.get(ty).kind !== "option" || !canBe(cx, ty, "undefined")) {
        if (ts.isIdentifier(name)) return { param: { local: bindLocal(cx, name, { ty, mutable: true, origin: "param" }), span }, stmts: [] };
        const local = unnamed(nameOf(node, position));
        return { param: { local, span }, stmts: cx.collect(() => bindPattern(cx, name, cx.hir.localRef(local, span), { kind: "bind", mutable: true })).stmts };
      }
      const local = unnamed(nameOf(node, position), true);
      const { initializer } = node;
      return { param: { local, span }, stmts: cx.collect(() => applyDefault(fn, node, initializer, local, position)).stmts };
    }
    default:
      return unreachable(source, "parameter source");
  }
}

/** The names in HIR are for its readers; a pattern has none. */
function nameOf({ name }: ts.ParameterDeclaration, position: number): string {
  return ts.isIdentifier(name) ? name.text : `param${position}`;
}

/** The default in place of `undefined`, and the name for the value the parameter then has. `null` selects no default. */
function applyDefault(fn: FnEntity, node: ts.ParameterDeclaration, initializer: ts.Expression, local: LocalId, position: number): void {
  const { cx } = fn;
  const { hir, types } = cx;
  const span = cx.span(node);
  const option = types.get(hir.localInfo(local).ty);
  const inner = option.kind === "option" ? option.inner : bug("a parameter with a default is an option");
  // The name can hold `undefined` when its declared type allows it or its default can be absent.
  const declared = node.type === undefined ? null : cx.lowerTypeNode(node.type);
  const canBeAbsent = declared !== null && canBe(cx, declared, "undefined");
  const isNullable = isOpen(cx, inner) || canBe(cx, inner, "null");
  const into = isNullable && declared !== null ? declared : inner;
  const value: HirExpr = fn.params.fallbacks.get(position) ?? (canBeAbsent && !isNullable ? fallbackOf(cx, lowerExpr(cx, initializer, declared), declared, initializer) : check(cx, initializer, into));
  const isOption = canBe(cx, declared ?? value.ty, "undefined");
  if (value.ty === types.error) cx.emit(hir.exprStmt(value));
  else if (isNullable) {
    const stored = hir.assign(hir.localRef(local, span), "set", coerceTo(cx, value, hir.localInfo(local).ty, initializer), span);
    cx.emit(hir.stmt("if", { cond: testAbsence(cx, hir.localRef(local, span), "undefined", span), then: hir.block([hir.exprStmt(stored)], span), else: null }, span));
  } else cx.emit(hir.exprStmt(hir.assign(hir.localRef(local, span), "coalesce", value, span)));
  if (isOption && ts.isIdentifier(node.name)) return nameLocal(cx, node.name, local);
  const held = hir.narrow("some", "flow", hir.localRef(local, span), inner);
  if (!ts.isIdentifier(node.name)) return bindPattern(cx, node.name, held, { kind: "bind", mutable: true });
  cx.emit(hir.let(bindLocal(cx, node.name, { ty: inner, mutable: true, origin: "let" }), held, span));
}

/** The tuple a rest parameter names, from its elements. `last` is the local of the last one. */
function gather(fn: FnEntity, node: ts.ParameterDeclaration, last: LocalId, count: number): void {
  const { cx, params } = fn;
  const { hir, types } = cx;
  const span = cx.span(node);
  const locals = [...params.made.slice(params.made.length - (count - 1)).map(({ param }) => param.local), last];
  const elems = locals.map((local) => hir.localRef(local, span));
  const ty = types.tuple(elems.map((elem) => elem.ty));
  const isFixed = types.get(ty).kind === "fixed";
  const value = isFixed ? hir.expr("array", { parts: elems.map((elem) => ({ kind: "item", value: elem })) }, ty, span) : hir.expr("tuple", { elems }, ty, span);
  bindPattern(cx, node.name, value, { kind: "bind", mutable: true });
}
