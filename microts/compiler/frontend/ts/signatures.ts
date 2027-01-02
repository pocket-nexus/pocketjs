// Functions as definitions: declared when their scope is entered, signed when first asked
// about, and given their body when their statement is reached or their result type needs it.
import ts from "typescript";
import type { HirFnBody, HirFnSignature } from "../../hir/builder.ts";
import type { HirExpr, HirFnRole } from "../../hir/nodes.ts";
import { assert, bug } from "../../support/assert.ts";
import type { DefId, TyId } from "../../support/ids.ts";
import { FnContext, type ModuleContext } from "./context.ts";
import type { ClassEntity, ExpectedFn, FnEntity, FunctionNode } from "./entities.ts";
import { lowerFunctionBody } from "./lambdas.ts";
import { parameterTypes } from "./params.ts";

export interface FunctionSpec {
  readonly name: string;
  readonly node: FunctionNode | null;
  /** Where the function is declared; for a generated constructor the class. */
  readonly at: ts.Node;
  readonly role: HirFnRole;
  /** The function around the declaration for "lambda" and "thunk"; null for every role at module level. */
  readonly parent: FnContext | null;
  readonly exported?: boolean;
  readonly owner?: ClassEntity | null;
  readonly annotation?: ts.TypeNode | null;
  readonly expected?: ExpectedFn | null;
  /** Default: those the node declares. */
  readonly typeParams?: readonly ts.TypeParameterDeclaration[];
}

/** Makes the definition. Nothing of the function is lowered and no type is asked for. */
export function declareFunction(module: ModuleContext, spec: FunctionSpec): FnEntity {
  const { program } = module;
  const { name, node, role, parent } = spec;
  const isLambda = role === "lambda" || role === "thunk";
  assert(isLambda === (parent !== null), `${name}: a function of role "${role}" ${isLambda ? "has" : "has no"} function around it`);
  const def = program.hir.declareFn({
    name,
    module: module.id,
    span: program.span(spec.at),
    role,
    parent: parent?.def ?? null,
    async: node !== null && hasModifier(node, ts.SyntaxKind.AsyncKeyword),
    exported: spec.exported ?? false,
    ...(node !== null && ts.isGetAccessorDeclaration(node) ? { getter: true } : {}),
  });
  const entity: FnEntity = {
    kind: "function",
    name,
    def,
    role,
    node,
    form: isLambda ? "lambda" : "fnRef",
    cx: new FnContext(module, { def, role, parent, inheritsThis: role === "thunk" || (node !== null && ts.isArrowFunction(node)) }),
    owner: spec.owner ?? null,
    annotation: spec.annotation ?? null,
    expected: spec.expected ?? null,
    typeParamNodes: spec.typeParams ?? node?.typeParameters ?? [],
    typeParams: null,
    paramTypes: null,
    params: { types: [], made: [], fallbacks: new Map(), running: false },
    signature: null,
    body: "waiting",
    cyclic: false,
  };
  if (node !== null) program.functions.set(node, entity);
  // The name of a function expression is visible inside it, whatever the function is bound to.
  const own = node !== null && ts.isFunctionExpression(node) && node.name !== undefined ? program.checker.getSymbolAtLocation(node.name) : undefined;
  if (own !== undefined) program.entities.set(own, entity);
  return entity;
}

/**
 * The signature. For a function that does not declare its result type this lowers the
 * body, unless that is under way: then the function is recursive, and the result is the
 * type the checker found, if that does not leave the kind of a number open. `at` is the
 * reference that asks.
 */
export function signatureOf(fn: FnEntity, at: ts.Node): HirFnSignature {
  if (fn.signature !== null) return fn.signature;
  const typeParams = openTypeParams(fn);
  const ret = declaredResult(fn);
  if (ret !== null) {
    const params = paramTypesOf(fn);
    // The default of a parameter can have asked for this signature in the meantime.
    return fn.signature ?? sign(fn, { typeParams, params, ret });
  }
  if (fn.body === "running") {
    const assumed = assumedResult(fn, at);
    fn.cx.result.ty = assumed;
    return fn.signature ?? sign(fn, { typeParams, params: paramTypesOf(fn), ret: assumed });
  }
  defineFunction(fn);
  return fn.signature ?? bug(`${fn.name} was defined without a signature`);
}

/** Gives the function its body. Asking again does nothing. */
export function defineFunction(fn: FnEntity): void {
  if (fn.body !== "waiting") return;
  fn.body = "running";
  const typeParams = openTypeParams(fn);
  fn.cx.result.ty = fn.signature?.ret ?? declaredResult(fn);
  if (fn.cx.result.ty !== null) {
    const params = paramTypesOf(fn);
    // The default of a parameter can have asked for the signature in the meantime.
    if (fn.signature === null) sign(fn, { typeParams, params, ret: fn.cx.result.ty });
  }
  const body = fn.role === "sfc-setup" ? dialectBody(fn) : { ...lowerFunctionBody(fn), vue: null };
  const { ty } = fn.cx.result;
  assert(ty !== null, `the body of ${fn.name} left its result type open`);
  if (fn.signature === null) sign(fn, { typeParams, params: paramTypesOf(fn), ret: ty });
  fn.cx.hir.defineFn(fn.def, body);
  fn.body = "done";
}

function dialectBody(fn: FnEntity): HirFnBody {
  const { hooks } = fn.cx.program;
  return hooks === null ? bug(`${fn.name} has a role of a dialect and there is none`) : hooks.body(fn);
}

/**
 * A reference to the function as a value or a callee: `fnRef` or `lambda`. A generic
 * function needs its type arguments, which `calls.ts` determines.
 */
export function functionRef(cx: FnContext, fn: FnEntity, at: ts.Node, typeArgs: readonly TyId[] = []): HirExpr {
  const signature = signatureOf(fn, at);
  assert(signature.typeParams.length === typeArgs.length, `${fn.name} is referenced with ${typeArgs.length} type arguments and has ${signature.typeParams.length}`);
  const span = cx.span(at);
  return fn.form === "fnRef" ? cx.hir.fnRef(fn.def, span, typeArgs) : cx.hir.lambda(fn.def, span, typeArgs);
}

export function hasModifier(node: ts.Node, kind: ts.ModifierSyntaxKind): boolean {
  return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;
}

function sign(fn: FnEntity, signature: HirFnSignature): HirFnSignature {
  fn.signature = signature;
  fn.cx.hir.setSignature(fn.def, signature);
  return signature;
}

/**
 * Defines the type parameters and puts them in scope. Every entry into the context of a
 * function comes after this: `signatureOf` and `defineFunction` do it. A constraint can refer to the parameters before it.
 */
export function openTypeParams(fn: FnEntity): readonly DefId[] {
  if (fn.typeParams !== null) return fn.typeParams;
  const { cx } = fn;
  const { program } = cx;
  const outer = cx.parent?.typeScope ?? null;
  const defs: DefId[] = [];
  const bound = new Map<ts.Symbol, DefId>();
  fn.typeParams = defs;
  for (const node of fn.typeParamNodes) {
    const symbol = cx.checker.getSymbolAtLocation(node.name) ?? bug(`the type parameter ${node.name.text} has no symbol`);
    const constraint = node.constraint === undefined ? null : cx.lowerTypeNode(node.constraint);
    const def = cx.hir.typeParam({ name: node.name.text, span: cx.span(node), owner: fn.def, constraint });
    program.typeParamNames.set(def, node.name.text);
    bound.set(symbol, def);
    defs.push(def);
    // A scope keeps the types lowered in it, so each parameter opens a new one.
    cx.typeScope = program.lowering.openScope(new Map(bound), outer);
  }
  return defs;
}

/** The result type the source states, or null. */
function declaredResult(fn: FnEntity): TyId | null {
  const { cx, node, annotation, owner } = fn;
  if (fn.role === "constructor") return owner === null ? bug("a constructor belongs to a class") : instanceType(owner, cx);
  const isAsync = node !== null && hasModifier(node, ts.SyntaxKind.AsyncKeyword);
  if (node !== null && node.type !== undefined) {
    const ty = cx.lowerTypeNode(node.type);
    const written = cx.types.get(ty);
    // A function that is not `async` and returns a promise passes a task on.
    return isAsync && written.kind === "task" ? written.result : ty;
  }
  if (node !== null && ts.isSetAccessorDeclaration(node)) return cx.types.unit;
  if (annotation === null) return fn.expected?.ret ?? null;
  const ty = cx.types.get(cx.lowerTypeNode(annotation));
  if (ty.kind !== "fn") return cx.types.error;
  return ty.async && !isAsync ? cx.types.task(ty.ret) : ty.ret;
}

/** The function type the position or the annotation of the function gives it; null where neither says anything. */
export function expectedOf(fn: FnEntity): ExpectedFn | null {
  if (fn.annotation === null) return fn.expected;
  const ty = fn.cx.types.get(fn.cx.lowerTypeNode(fn.annotation));
  return ty.kind === "fn" ? ty : null;
}

/** The types of all parameters, the receiver first. */
export function paramTypesOf(fn: FnEntity): readonly TyId[] {
  fn.paramTypes ??= parameterTypes(fn);
  return fn.paramTypes;
}

/** The type of the instances of a class, in the scope of one of its functions. */
export function instanceType(cls: ClassEntity, cx: FnContext): TyId {
  return cx.inScope((lowering) => lowering.lowerDeclaredTypeOf(cls.node));
}

function assumedResult(fn: FnEntity, at: ts.Node): TyId {
  const { cx, node } = fn;
  const signature = node === null ? undefined : cx.checker.getSignatureFromDeclaration(node);
  if (signature === undefined) return bug(`${fn.name} has no signature`);
  // The literals of a result are values, not its type: `true` in one branch is a `boolean`.
  const type = widenScalars(cx.checker.getReturnTypeOfSignature(signature), cx.checker);
  const decided = cx.inScope((lowering) => lowering.lowerDecided(type));
  if (decided !== null) {
    const ty = cx.types.get(decided);
    return ty.kind === "task" && node !== null && hasModifier(node, ts.SyntaxKind.AsyncKeyword) ? ty.result : decided;
  }
  if (!fn.cyclic) {
    fn.cyclic = true;
    cx.error("MT2009", at, `the result type of ${fn.name} depends on this call of it`, {
      labels: [{ span: cx.span(node?.name ?? node ?? at), message: `${fn.name} has no result type` }],
      help: `annotate the result of ${fn.name}, for example \`: i32\``,
    });
  }
  return cx.types.error;
}

function widenScalars(type: ts.Type, checker: ts.TypeChecker): ts.Type {
  const members = type.isUnion() ? type.types : [type];
  const isText = members.every((member) => (member.flags & ts.TypeFlags.StringLiteral) !== 0);
  return isText ? type : checker.getBaseTypeOfLiteralType(type);
}
