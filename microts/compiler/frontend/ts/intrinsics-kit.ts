// A call of a library function while it becomes an intrinsic.
//
// The arguments of a library function have the types of the intrinsic and not those of the
// declaration: an index is any integer where the declaration says `number`. An argument
// that was reported makes the whole call an error.
import ts from "typescript";
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import { coerceTo, integerOf } from "./coerce.ts";
import { FnContext } from "./context.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import { atSequence, intrinsic, isError, isFunctionSyntax, isNumberType, isTextType, presentType, skipParens, toText } from "./exprs-kit.ts";
import { builtinFunction } from "./intrinsics-convert.ts";
import { lowerLambda } from "./lambdas.ts";
import { constraintOf } from "./members.ts";
import { constantOf, isOpenNumber, lowerConstant } from "./numeric.ts";
import { asObjectPlace } from "./places.ts";

export type Handler = (call: LibraryCall) => HirExpr;

/** The operations that add or remove elements of their first argument. */
const CHANGES_LENGTH: ReadonlySet<IntrinsicId> = new Set<IntrinsicId>([
  "arr.push",
  "arr.unshift",
  "arr.insert",
  "arr.pop",
  "arr.shift",
  "arr.removeAt",
  "arr.removeRange",
  "arr.splice",
  "arr.clear",
  "arr.truncate",
]);

export class LibraryCall {
  readonly span: Span;

  constructor(
    readonly cx: FnContext,
    readonly node: ts.CallExpression | ts.NewExpression,
    readonly args: readonly ts.Expression[],
    readonly expected: TyId | null,
    /** The object of a method call: its syntax, and its value where that is lowered. */
    private readonly receiver: { readonly node: ts.Expression; readonly value: HirExpr | null } | null,
  ) {
    this.span = cx.span(node);
  }

  /** The same call with other arguments. */
  withArguments(args: readonly ts.Expression[]): LibraryCall {
    return new LibraryCall(this.cx, this.node, args, this.expected, this.receiver);
  }

  get isDropped(): boolean {
    return this.expected === this.cx.types.unit;
  }

  /** The syntax of the object a method is called on. */
  get objectNode(): ts.Expression {
    return this.receiver?.node ?? this.node;
  }

  object(): HirExpr {
    return atSequence(this.cx, this.receiver?.value ?? synth(this.cx, this.objectNode));
  }

  /** The object as the place the operation changes. Runs inside `cx.sequence`. */
  target(): HirExpr {
    return asObjectPlace(this.cx, this.object(), this.objectNode);
  }

  /** Argument `i` as the place the operation changes. */
  targetAt(i: number): HirExpr {
    const node = this.args[i];
    return node === undefined ? this.missing() : asObjectPlace(this.cx, synth(this.cx, node), node);
  }

  /** The operation, or the argument that was reported. */
  make(op: IntrinsicId, args: readonly HirExpr[], ty: TyId): HirExpr {
    const failed = args.find((arg) => isError(this.cx, arg));
    return failed ?? this.ofFixedLength(op, args) ?? intrinsic(this.cx, op, args, ty, this.span);
  }

  /** The report for an operation that changes the length of a tuple; null for every other one. */
  private ofFixedLength(op: IntrinsicId, [array]: readonly HirExpr[]): HirExpr | null {
    const { program, types } = this.cx;
    const ty = array === undefined ? null : types.get(constraintOf(this.cx, array.ty));
    if (ty?.kind !== "fixed" || !CHANGES_LENGTH.has(op)) return null;
    const list = program.typeText(types.array(ty.elem));
    return this.reject("a change of the length of a tuple", `the value has ${ty.len} elements in every run: give the variable it comes from the type of an array, \`: ${list}\``, this.receiver?.node ?? this.args[0] ?? this.node);
  }

  reject(what: string, help?: string, at: ts.Node = this.node): HirExpr {
    return this.cx.unsupported(at, what, help);
  }

  int(value: number): HirExpr {
    return this.cx.hir.int(BigInt(value), this.cx.types.i32, this.span);
  }

  value(i: number, ty: TyId): HirExpr {
    const node = this.args[i];
    return node === undefined ? this.missing() : ty === this.cx.types.error ? synth(this.cx, node) : check(this.cx, node, ty);
  }

  /** An argument of any type. */
  any(i: number, hint: TyId | null = null): HirExpr {
    const node = this.args[i];
    return node === undefined ? this.missing() : lowerExpr(this.cx, node, hint);
  }

  /** A length, a position or a count: an integer of any type. */
  integer(i: number): HirExpr {
    const { cx } = this;
    const node = this.args[i];
    if (node === undefined) return this.missing();
    const constant = constantOf(node);
    if (constant !== null) return lowerConstant(cx, node, constant, cx.types.i32);
    const value = isOpenNumber(node) ? lowerExpr(cx, node, cx.types.i32) : synth(cx, node);
    if (isError(cx, value)) return value;
    const number = integerOf(cx, value);
    if (number !== null) return number;
    const isAbsentNumber = isNumberType(cx, presentType(cx, value.ty));
    cx.error("MT2007", node, `the argument is ${cx.program.typeText(value.ty)}, and the function takes an integer here`, {
      help: isAbsentNumber ? `give the value it has when \`${node.getText()}\` is absent: \`${node.getText()} ?? …\`` : "convert it: `i32(…)`",
    });
    return cx.poisoned(node);
  }

  /** The integers from position `i` on that are written. */
  integers(i: number, count: number): readonly HirExpr[] {
    return Array.from({ length: Math.min(count, Math.max(0, this.args.length - i)) }, (_, at) => this.integer(i + at));
  }

  text(i: number): HirExpr {
    const { cx } = this;
    const node = this.args[i];
    if (node === undefined) return this.missing();
    return this.asText(lowerExpr(cx, node, cx.types.str), node);
  }

  asText(value: HirExpr, at: ts.Node): HirExpr {
    const { cx } = this;
    if (isError(cx, value) || isTextType(cx, value.ty)) return toText(cx, value);
    if (constraintOf(cx, value.ty) === cx.types.str) return value;
    return this.reject(`a value of type ${cx.program.typeText(value.ty)} as an argument of this function`, "pass a string", at);
  }

  /**
   * A function the operation calls with values of the types `params`. It may take the first
   * of them only. `ret` is null where the result of the function decides that of the call.
   */
  callback(i: number, params: readonly (TyId | null)[], ret: TyId | null): HirExpr {
    const { cx } = this;
    const { types } = cx;
    const argument = this.args[i];
    if (argument === undefined) return this.missing();
    const node = skipParens(argument);
    if (isFunctionSyntax(node)) {
      const isRest = node.parameters.some((param) => param.dotDotDotToken !== undefined);
      return lowerLambda(cx, node, { params: isRest ? params : params.slice(0, node.parameters.length), ret });
    }
    const known = params.flatMap((param) => param ?? []);
    const [first] = known;
    const builtin = first === undefined ? null : builtinFunction(cx, node, first, ret);
    if (builtin !== null) return builtin;
    const value = lowerExpr(cx, node, ret === null ? null : types.fn(known, ret));
    const fn = types.get(value.ty);
    if (fn.kind !== "fn") return isError(cx, value) ? value : this.reject(`a value of type ${cx.program.typeText(value.ty)} as a callback`, "pass a function", node);
    const isPrefix = !fn.async && fn.params.length <= known.length && fn.params.every((param, at) => param === known[at]);
    if (isPrefix && (ret === null || fn.ret === ret)) return value;
    return coerceTo(cx, value, types.fn(known.slice(0, fn.params.length), ret ?? fn.ret), node);
  }

  private missing(): HirExpr {
    return this.reject("a call without an argument the function needs");
  }
}

/** A function the source does not write: a lambda of `params` whose body is what `build` makes. */
export function makeLambda(cx: FnContext, name: string, params: readonly TyId[], at: ts.Node, build: (inner: FnContext, args: readonly HirExpr[]) => HirExpr): HirExpr {
  const { hir, module } = cx;
  const span = cx.span(at);
  const def = hir.declareFn({ name, module: module.id, span, role: "lambda", parent: cx.def, async: false, exported: false });
  const inner = new FnContext(module, { def, role: "lambda", parent: cx, inheritsThis: true });
  const locals = params.map((ty, i) => inner.local({ name: `arg${i}`, ty, mutable: false, origin: "param", span }));
  const { stmts, value } = inner.collect(() => build(inner, locals.map((local) => hir.localRef(local, span))));
  hir.setSignature(def, { typeParams: [], params, ret: value.ty });
  hir.defineFn(def, { params: locals.map((local) => ({ local, span })), body: hir.block([...stmts, hir.return(value, span)], span), vue: null });
  return hir.lambda(def, span);
}
