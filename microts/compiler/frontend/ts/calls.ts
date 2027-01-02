// Calls of functions, methods, accessors and constructors.
import ts from "typescript";
import type { HirFnSignature } from "../../hir/builder.ts";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { type Arguments, assemble, hasRest, inOrder, lowerSlots, type Passed, patternOf, slotsOf } from "./calls-args.ts";
import { Inference } from "./calls-generic.ts";
import { coerceTo } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { synth } from "./dispatch.ts";
import type { AccessorEntity, FnEntity } from "./entities.ts";
import { isError, skipParens } from "./exprs-kit.ts";
import { readMember } from "./exprs-members.ts";
import { builtinCall, builtinNew, lowerIntrinsicCall } from "./intrinsics.ts";
import { libraryAlternative } from "./library-help.ts";
import { isForeignApi, resolve } from "./resolve.ts";
import { functionRef, signatureOf } from "./signatures.ts";

export function lowerCall(cx: FnContext, node: ts.CallExpression, expected: TyId | null): HirExpr {
  return lowerCallOn(cx, node, null, expected);
}

/** A call whose receiver may be lowered: in `a?.f(x)` it is the value behind `?.`. */
export function lowerCallOn(cx: FnContext, node: ts.CallExpression, receiver: HirExpr | null, expected: TyId | null): HirExpr {
  const callee = skipParens(node.expression);
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return cx.unsupported(node, "`import(…)`", "import the module at the top of the file");
  if (callee.kind === ts.SyntaxKind.SuperKeyword) return cx.unsupported(node, "`super`", "write the class without a base class");
  const builtin = builtinCall(cx, node, callee, receiver, expected);
  if (builtin !== null) return builtin;

  const to = resolve(cx, callee);
  switch (to.kind) {
    case "rejected":
      return cx.poisoned(node);
    case "wellKnown": {
      if (isForeignApi(cx, to.api, node.expression)) return cx.poisoned(node);
      const call = lowerIntrinsicCall(cx, node, to, expected) ?? cx.program.hooks?.call(cx, node, to.api, expected) ?? null;
      return call ?? cx.unsupported(node, `the call of ${callee.getText()}`);
    }
    case "library":
      return cx.unsupported(node, `the call of ${callee.getText()}`, libraryAlternative(cx, callee));
    case "function": {
      if (to.fn.role !== "method") return callFunction(cx, node, to.fn, null, expected);
      if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return cx.unsupported(node, "a method without its object");
      const object = receiver ?? synth(cx, callee.expression);
      return isError(cx, object) ? object : callFunction(cx, node, to.fn, object, expected);
    }
    default: {
      // Everything else is called as the value it is.
      const isMember = receiver !== null && (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee));
      return callValue(cx, node, isMember ? readMember(cx, receiver, callee) : synth(cx, node.expression));
    }
  }
}

/** A call of a value of a function type, or of a newtype over one. */
export function callValue(cx: FnContext, node: ts.CallExpression, callee: HirExpr): HirExpr {
  const { types, hir } = cx;
  const fn = types.get(callee.ty);
  if (fn.kind === "error") return callee;
  if (fn.kind === "newtype") return callValue(cx, node, hir.coerce("newtype-unwrap", callee, types.newtype(fn.def).base));
  if (fn.kind !== "fn") return cx.unsupported(node, `a call of a value of type ${cx.program.typeText(callee.ty)}`);
  return cx.sequence(cx.span(node), () => {
    const passed = passArguments(cx, node.arguments, fn.params, callee, node);
    return passed === null ? cx.poisoned(node) : hir.call(passed.first ?? callee, passed.values, cx.span(node));
  });
}

/**
 * The complete arguments for the parameter types of a signature: `none` for an omitted
 * one, one array for a rest parameter. Null after a report when an argument cannot be
 * passed. Runs inside `cx.sequence`.
 */
export function lowerArguments(cx: FnContext, args: readonly ts.Expression[], params: HirFnSignature["params"], at: ts.CallExpression | ts.NewExpression): readonly HirExpr[] | null {
  return passArguments(cx, args, params, null, at)?.values ?? null;
}

/** The same with the callee or the receiver, which is evaluated before the arguments. */
function passArguments(cx: FnContext, args: readonly ts.Expression[], params: HirFnSignature["params"], first: HirExpr | null, at: ts.CallExpression | ts.NewExpression): Passed | null {
  const call: Arguments = { params, hasRest: hasRest(cx, cx.checker.getResolvedSignature(at)) };
  const slots = slotsOf(cx, args, call, at);
  if (slots === null) return null;
  const values = lowerSlots(cx, slots, (slot) => patternOf(cx, slot, params));
  if (values === null) return null;
  const passed = inOrder(cx, slots, { first, values });
  const complete = assemble(cx, call, slots, passed.values, at);
  return complete === null ? null : { first: passed.first, values: complete };
}

/** A call of a function of the program. `receiver` is argument 0 of a method. */
function callFunction(cx: FnContext, node: ts.CallExpression | ts.NewExpression, fn: FnEntity, receiver: HirExpr | null, expected: TyId | null): HirExpr {
  const { hir } = cx;
  const span = cx.span(node);
  const args = node.arguments ?? [];
  return cx.sequence(span, () => {
    const { typeParams, params, ret } = signatureOf(fn, node.expression);
    const own = receiver === null ? params : params.slice(1);
    const [self] = receiver === null ? [] : params;
    if (typeParams.length === 0) {
      const passed = passArguments(cx, args, own, receiver === null || self === undefined ? null : coerceTo(cx, receiver, self, node), node);
      if (passed === null) return cx.poisoned(node);
      return hir.call(functionRef(cx, fn, node.expression), [...(passed.first === null ? [] : [passed.first]), ...passed.values], span);
    }
    const call: Arguments = { params: own, hasRest: hasRest(cx, cx.checker.getResolvedSignature(node)) };
    const slots = slotsOf(cx, args, call, node);
    if (slots === null) return cx.poisoned(node);
    const inference = new Inference(cx, fn, typeParams);
    if (receiver !== null && self !== undefined) inference.unify(self, receiver.ty);
    const values = inference.lowerArguments(slots, { patterns: slots.map((slot) => patternOf(cx, slot, own)), ret, expected, node });
    const typeArgs = values === null ? null : inference.typeArgs(node);
    if (values === null || typeArgs === null) return cx.poisoned(node);
    const passed = inOrder(cx, slots, { first: receiver === null || self === undefined ? null : coerceTo(cx, receiver, inference.apply(self), node), values });
    const complete = assemble(cx, { ...call, params: own.map((param) => inference.apply(param)) }, slots, passed.values, node);
    return complete === null ? cx.poisoned(node) : hir.call(functionRef(cx, fn, node.expression, typeArgs), [...(passed.first === null ? [] : [passed.first]), ...complete], span);
  });
}

export function lowerNew(cx: FnContext, node: ts.NewExpression, expected: TyId | null): HirExpr {
  const builtin = builtinNew(cx, node, expected);
  if (builtin !== null) return builtin;
  const to = resolve(cx, skipParens(node.expression));
  if (to.kind === "rejected") return cx.poisoned(node);
  if (to.kind === "class" && to.cls.ctor !== null) return callFunction(cx, node, to.cls.ctor, null, expected);
  // The type of a `Map` or a `Date` is reported with the reason.
  if (to.kind !== "class" && cx.lowerType(cx.tsType(node), node) === cx.types.error) return cx.poisoned(node);
  return cx.unsupported(node, `\`new ${node.expression.getText()}\``, "name a class of the program");
}

// ------------------------------------------------------------------------------------
// Accessors
// ------------------------------------------------------------------------------------

export function isStaticAccessor({ getter, setter }: AccessorEntity): boolean {
  return (getter ?? setter)?.role !== "method";
}

/** The type a setter takes, or the getter yields. Null where it depends on the type arguments of the instance. */
export function accessorType(cx: FnContext, { getter, setter }: AccessorEntity, at: ts.Node): TyId | null {
  const fn = setter ?? getter;
  if (fn === null) return cx.types.error;
  const { typeParams, params, ret } = signatureOf(fn, at);
  if (typeParams.length > 0) return null;
  return setter === null ? ret : (params.at(-1) ?? null);
}

/** `object.name` for a property with accessors, and `object.name = value` with `set`. A static accessor has no receiver. */
export function callAccessor(cx: FnContext, accessor: AccessorEntity, node: ts.Node, use: "get" | { readonly set: HirExpr }, receiver: HirExpr | null): HirExpr {
  const { hir } = cx;
  const fn = use === "get" ? accessor.getter : accessor.setter;
  if (fn === null) return cx.unsupported(node, `${use === "get" ? "reading" : "writing"} the property ${accessor.name}, which has no ${use === "get" ? "getter" : "setter"},`);
  if (use !== "get" && isError(cx, use.set)) return use.set;
  const object = isStaticAccessor(accessor) ? null : receiver;
  if (object !== null && isError(cx, object)) return object;
  const { typeParams, params } = signatureOf(fn, node);
  const inference = new Inference(cx, fn, typeParams);
  const given = [...(object === null ? [] : [object]), ...(use === "get" ? [] : [use.set])];
  params.forEach((param, i) => inference.unify(param, given[i]?.ty ?? cx.types.error));
  const typeArgs = inference.typeArgs(node);
  if (typeArgs === null) return cx.poisoned(node);
  const args = given.map((value, i) => coerceTo(cx, value, inference.apply(params[i] ?? value.ty), node));
  return args.find((arg) => isError(cx, arg)) ?? hir.call(functionRef(cx, fn, node, typeArgs), args, cx.span(node));
}
