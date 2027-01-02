// The type arguments of a generic call.
//
// The checker finds them where the types of the arguments say all. It knows no kinds of
// numbers, so a type argument with a number in it is found again, by comparing the types
// of the parameters with those of the lowered arguments.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { DefId, TyId } from "../../support/ids.ts";
import { absencesOf, presentPart, withAbsences } from "../../types/absence.ts";
import type { FieldDef } from "../../types/defs.ts";
import type { Slot } from "./calls-args.ts";
import { changesNumber } from "./coerce-join.ts";
import { coerceTo, widenInferred } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr } from "./dispatch.ts";
import type { ExpectedFn, FnEntity } from "./entities.ts";
import { isError, isFunctionSyntax, presentType, skipParens } from "./exprs-kit.ts";
import { lowerLambda } from "./lambdas.ts";
import { isOpenNumber } from "./numeric.ts";
import { functionRef, signatureOf } from "./signatures.ts";
import { literalsOf } from "./types-literal.ts";

interface GenericArguments {
  /** The type each argument has to have, in terms of the type parameters. */
  readonly patterns: readonly TyId[];
  readonly ret: TyId;
  readonly expected: TyId | null;
  readonly node: ts.CallExpression | ts.NewExpression;
}

export class Inference {
  private readonly found = new Map<DefId, TyId>();
  private readonly open: ReadonlySet<DefId>;

  /** `params` are the type parameters of `fn`: those of its class, then its own. */
  constructor(
    private readonly cx: FnContext,
    private readonly fn: FnEntity,
    private readonly params: readonly DefId[],
  ) {
    this.open = new Set(params);
  }

  /** The type with the type arguments that are known in place of their parameters. */
  apply(ty: TyId): TyId {
    return this.cx.types.substitute(ty, this.found);
  }

  /** The type arguments in order. Null after a report when one is not determined. */
  typeArgs(at: ts.Node): readonly TyId[] | null {
    const missing = this.params.findIndex((param) => !this.found.has(param));
    if (missing < 0) return this.keepsNumbers(at) ? this.params.flatMap((param) => this.found.get(param) ?? []) : null;
    const name = this.fn.typeParamNodes[missing]?.name.text ?? "?";
    this.cx.error("MT2005", at, `the type argument ${name} of ${this.fn.name} is not determined by this use`, { help: `write it: \`${this.fn.name}<…>(…)\`` });
    return null;
  }

  /**
   * Whether each type argument has the number types of its constraint, by which the body reads
   * the value. For the checker all of them are `number`. Reports the first that differs.
   */
  private keepsNumbers(at: ts.Node): boolean {
    const { cx, params, fn } = this;
    const wrong = params.findIndex((param, i) => {
      const bound = this.boundOf(i);
      return bound !== null && changesNumber(cx.types, this.found.get(param) ?? bound, this.apply(bound));
    });
    const [param, bound] = [params[wrong], this.boundOf(wrong)];
    if (param === undefined || bound === null) return true;
    const name = fn.typeParamNodes[wrong]?.name.text ?? "?";
    const given = cx.program.typeText(this.found.get(param) ?? bound);
    cx.error("MT2007", at, `the type argument ${name} of ${fn.name} is ${given}, and its constraint ${cx.program.typeText(this.apply(bound))} has another number type`, {
      help: "give the numbers in both types one number type",
    });
    return false;
  }

  /** The constraint of the type parameter at a position. */
  private boundOf(position: number): TyId | null {
    const constraint = this.fn.typeParamNodes[position]?.constraint;
    return constraint === undefined ? null : this.fn.cx.lowerTypeNode(constraint);
  }

  /**
   * Lowers the arguments of a call and finds the type arguments on the way. An argument
   * that has a type of its own says more than a literal, and a function says what its
   * result is once the types of its parameters are known. Null after a report.
   */
  lowerArguments(slots: readonly Slot[], { patterns, ret, expected, node }: GenericArguments): readonly HirExpr[] | null {
    const { cx } = this;
    this.takeWritten(node);
    const values = new Map<Slot, HirExpr>();
    const each = (select: (slot: Slot) => boolean): void => {
      slots.forEach((slot, i) => {
        if (values.has(slot) || !select(slot)) return;
        const pattern = patterns[i] ?? cx.types.error;
        const value = slot.value ?? this.lowerArgument(slot.node, pattern);
        values.set(slot, value);
        this.unify(pattern, widenInferred(cx, value).ty);
      });
    };
    const isFunction = ({ node }: Slot): boolean => isFunctionSyntax(skipParens(node));
    each((slot) => !isFunction(slot) && !isOpenNumber(slot.node));
    if (expected !== null && expected !== cx.types.unit) this.unify(ret, expected);
    each((slot) => !isFunction(slot));
    each(() => true);
    const out = slots.map((slot, i) => {
      const value = values.get(slot) ?? cx.poisoned(slot.node);
      const pattern = patterns[i] ?? cx.types.error;
      return isError(cx, value) || this.isOpen(pattern) ? value : coerceTo(cx, value, this.apply(pattern), slot.node);
    });
    return out.some((value) => isError(cx, value)) ? null : out;
  }

  private lowerArgument(node: ts.Expression, pattern: TyId): HirExpr {
    const { cx } = this;
    if (!this.isOpen(pattern)) return lowerExpr(cx, node, this.apply(pattern));
    const fn = skipParens(node);
    return isFunctionSyntax(fn) ? lowerLambda(cx, fn, this.expectedFn(pattern)) : lowerExpr(cx, node, null);
  }

  /** What is known of the function type an argument has to have. */
  private expectedFn(pattern: TyId): ExpectedFn | null {
    const ty = this.cx.types.get(pattern);
    if (ty.kind === "option") return this.expectedFn(ty.inner);
    if (ty.kind !== "fn") return null;
    const known = (part: TyId): TyId | null => (this.isOpen(part) ? null : this.apply(part));
    return { params: ty.params.map(known), ret: known(ty.ret) };
  }

  private isOpen(ty: TyId): boolean {
    for (const param of this.cx.types.paramsOf(ty)) if (this.open.has(param) && !this.found.has(param)) return true;
    return false;
  }

  /** The type arguments in the source, and those the checker finds without a number in question. */
  private takeWritten(node: ts.CallExpression | ts.NewExpression): void {
    const { cx, params } = this;
    const written = node.typeArguments ?? [];
    // The last parameters are those of the function; the ones before them belong to the class of a method.
    const first = (count: number): number => params.length - count;
    written.forEach((argument, i) => this.bind(params[first(written.length) + i], cx.lowerTypeNode(argument)));
    const signature = cx.checker.getResolvedSignature(node);
    const resolved = (signature && cx.checker.getTypeArgumentsForResolvedSignature(signature)) ?? [];
    resolved.forEach((argument, i) => {
      const at = first(resolved.length) + i;
      const param = params[at];
      if (param === undefined || this.found.has(param)) return;
      const constraint = this.fn.typeParamNodes[at]?.constraint;
      const ty = this.decide(argument, constraint) ?? (constraint === undefined ? null : this.fromBound(argument, constraint, this.boundOf(at)));
      if (ty !== null && !this.isOpen(ty)) this.bind(param, ty);
    });
  }

  /** The type argument the checker found, when it is complete. A literal stands for the type it is a value of. */
  private decide(argument: ts.Type, constraint: ts.TypeNode | undefined): TyId | null {
    const { cx } = this;
    const { checker } = cx;
    const parts = argument.isUnion() ? argument.types : [argument];
    if (parts.some((part) => (part.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any | ts.TypeFlags.Never)) !== 0)) return null;
    const decided = cx.inScope((lowering) => {
      const bound = constraint === undefined ? null : lowering.lowerDecided(checker.getTypeFromTypeNode(constraint));
      const isLiteral = parts.every((part) => part.isLiteral() || (part.flags & ts.TypeFlags.BooleanLiteral) !== 0);
      // An instance for the constraint covers the literal and has its representation.
      if (isLiteral && bound !== null && literalsOf(cx.types, bound) !== null) return bound;
      return lowering.lowerDecided(isLiteral ? checker.getBaseTypeOfLiteralType(argument) : argument);
    });
    return decided;
  }

  /**
   * A type argument with plain numbers that the constraint has too: the constraint says which
   * number types they are. It is the constraint itself, or the type of an object literal with
   * more properties. Null where a number is in neither.
   */
  private fromBound(argument: ts.Type, constraint: ts.TypeNode, bound: TyId | null): TyId | null {
    const { cx } = this;
    const { checker, types } = cx;
    if (bound === null) return null;
    if (checker.isTypeAssignableTo(checker.getTypeFromTypeNode(constraint), checker.getBaseTypeOfLiteralType(argument))) return bound;
    const wanted = types.get(bound);
    const isLiteral = ((argument.getSymbol()?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral) !== 0;
    if (wanted.kind !== "object" || !isLiteral) return null;
    const fields: FieldDef[] = [];
    for (const property of checker.getPropertiesOfType(argument)) {
      const known = types.fieldOf(wanted.shape, property.name);
      const ty = known?.ty ?? cx.inScope((lowering) => lowering.lowerDecided(checker.getTypeOfSymbol(property)));
      if (ty === null) return null;
      fields.push({ name: property.name, ty, optional: (property.flags & ts.SymbolFlags.Optional) !== 0, readonly: false });
    }
    return types.object(types.internShape(fields));
  }

  private bind(param: DefId | undefined, ty: TyId): void {
    const { types } = this.cx;
    if (param === undefined || ty === types.error || ty === types.never || this.found.has(param) || !this.open.has(param)) return;
    this.found.set(param, ty);
  }

  /** Finds the type parameters in `pattern` that make it `actual`, as far as their structures agree. */
  unify(pattern: TyId, actual: TyId): void {
    this.match(pattern, actual, new Set());
  }

  private match(pattern: TyId, actual: TyId, seen: Set<TyId>): void {
    const { types } = this.cx;
    if (pattern === actual && !this.isOpen(pattern)) return;
    if (!this.isOpen(pattern)) return;
    const wanted = types.get(pattern);
    const given = types.get(actual);
    if (wanted.kind === "param") return this.bind(wanted.def, actual);
    // `first<T>(xs: readonly T[])` takes an array of a newtype as an array.
    if (given.kind === "newtype" && wanted.kind !== "newtype" && wanted.kind !== "option") return this.match(pattern, types.newtype(given.def).base, seen);
    // A type that contains itself is compared once.
    if (seen.has(pattern)) return;
    seen.add(pattern);
    const all = (patterns: readonly TyId[], actuals: readonly TyId[]): void => {
      patterns.forEach((part, i) => {
        const other = actuals[i];
        if (other !== undefined) this.match(part, other, seen);
      });
    };
    if (wanted.kind === "option") {
      // The absent values the pattern names are its own; an argument for the parameter below it has the others.
      const own = absencesOf(types, pattern);
      const others = absencesOf(types, actual).filter((absent) => !own.includes(absent));
      this.match(presentPart(types, pattern), withAbsences(types, presentPart(types, actual), others), seen);
    }
    else if (wanted.kind === "fn" && given.kind === "fn") all([...wanted.params, wanted.ret], [...given.params.slice(0, wanted.params.length), ...wanted.params.slice(given.params.length).map(() => types.never), given.ret]);
    else if (wanted.kind === "tuple" && given.kind === "tuple") all(wanted.elems, given.elems);
    else if (wanted.kind === "tuple" && given.kind === "fixed") all(wanted.elems, wanted.elems.map(() => given.elem));
    else if (wanted.kind === "cap") this.match(wanted.inner, given.kind === "cap" ? given.inner : actual, seen);
    else if (wanted.kind === "cell" && given.kind === "cell") this.match(wanted.inner, given.inner, seen);
    else if (wanted.kind === "task" && given.kind === "task") this.match(wanted.result, given.result, seen);
    else if (wanted.kind === "object" && given.kind === "object") {
      if (types.isSameDeclaration(wanted.shape, given.shape)) all(types.shapeDecl(wanted.shape)?.args ?? [], types.shapeDecl(given.shape)?.args ?? []);
      for (const field of types.shape(wanted.shape).fields) {
        const other = types.fieldOf(given.shape, field.name);
        if (other !== undefined) this.match(field.ty, other.ty, seen);
      }
    } else if (wanted.kind === "union" && given.kind === "union") {
      const others = types.unionDef(given.def).variants;
      for (const { tag, shape } of types.unionDef(wanted.def).variants) {
        const other = others.find((variant) => variant.tag === tag);
        if (other !== undefined) this.match(types.object(shape), types.object(other.shape), seen);
      }
    } else {
      const [elem, other] = [types.elementType(pattern), types.elementType(actual)];
      if (elem !== undefined && other !== undefined) this.match(elem, other, seen);
    }
  }
}

/** A generic function as a value of the function type the position asks for. */
export function inferReference(cx: FnContext, fn: FnEntity, node: ts.Expression, expected: TyId | null): HirExpr {
  const { types } = cx;
  const { typeParams, params, ret } = signatureOf(fn, node);
  const inference = new Inference(cx, fn, typeParams);
  const target = expected === null ? null : presentType(cx, expected);
  if (target !== null) inference.unify(types.fn(params, ret), target);
  const typeArgs = inference.typeArgs(node);
  return typeArgs === null ? cx.poisoned(node) : functionRef(cx, fn, node, typeArgs);
}
