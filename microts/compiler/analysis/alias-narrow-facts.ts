// What the outcome of a test says about the places in it. A fact is the set of values a
// place has; a test that this file does not read gives none, which is always true.

import { isIntrinsicId, intrinsicInfo } from "../hir/intrinsics.ts";
import type { HirCoerceExpr, HirCoerceKind, HirExpr, HirFieldExpr, HirLiteralExpr, HirNarrowExpr } from "../hir/nodes.ts";
import { walkExpr } from "../hir/visit.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { runsCode } from "./alias-build-exprs.ts";
import type { Context } from "./alias-context.ts";
import { absentIn, ALL, type Atom, complement, includes, isNone, isWithin, join, meet, only, PRESENT, type Values, valuesLeft, valuesOfType } from "./alias-narrow-values.ts";
import { isAtOrBelow, type Place, type Places } from "./alias-narrow-places.ts";

export type Facts = ReadonlyMap<Place, Values>;

const NOTHING: Facts = new Map();
const TRUE = only([true]);
const FALSE = only([false]);
/**
 * How many functions a test may be spread over: a predicate that calls a predicate that calls
 * another one. A call below the last one gives no fact, so after a write a test through it
 * does not narrow again, and the use at the narrowed type is rejected. Each level reads the
 * bodies of the functions below it once per call, and a predicate that calls itself ends here.
 */
const DEPTH = 3;

/**
 * The facts that hold when the condition was true (`holds`) or false. Null when it cannot be.
 * A condition whose evaluation can write says nothing: what it tested may be gone.
 */
export function factsOfTest(context: Context, places: Places, cond: HirExpr, holds: boolean): Facts | null {
  return canWrite(context, cond) ? NOTHING : new Reader(context, places, DEPTH).valueIn(cond, holds ? TRUE : FALSE);
}

/** The facts that hold when the value of the expression is in the set. */
export function factsOfValue(context: Context, places: Places, expr: HirExpr, values: Values): Facts | null {
  return canWrite(context, expr) ? NOTHING : new Reader(context, places, DEPTH).valueIn(expr, values);
}

/** The values of the labels of a `switch`. Null when one of them is no constant. */
export function valuesOfLabels(types: TypeInterner, labels: readonly HirExpr[]): Values | null {
  const atoms: Atom[] = [];
  for (const label of labels) {
    const constant = constantOf(types, label);
    if (constant === null) return null;
    atoms.push(constant.atom);
  }
  return only(atoms);
}

/** What the expression can yield, from its form and its type. */
export function valuesOf(context: Context, expr: HirExpr): Values {
  const constant = constantOf(context.types, expr);
  if (constant !== null) return only([constant.atom]);
  if (expr.kind === "coerce" && expr.how === "variant-to-union") return only([tagOf(context, expr)]);
  if (expr.kind === "coerce" && keepsValue(expr.how)) return valuesOf(context, expr.value);
  if (expr.kind === "narrow") return meet(valuesOf(context, expr.value), valuesLeft(context.types, expr));
  if (expr.kind === "seq") return valuesOf(context, expr.value);
  if (expr.kind === "object") return PRESENT;
  return valuesOfType(context.types, expr.ty);
}

/** The discriminant of a member that becomes a value of its union. */
function tagOf({ types, paths }: Context, { ty, value }: HirCoerceExpr): Atom {
  const to = types.get(paths.strip(ty));
  const from = types.get(paths.strip(value.ty));
  const member = to.kind === "union" && from.kind === "object" ? types.unionDef(to.def).variants.find(({ shape }) => shape === from.shape) : undefined;
  return (member ?? bug("a conversion to a union starts at none of its members")).tag;
}

/** A place whose value an expression has, when that is one of the values. */
export interface Source {
  readonly place: Place;
  readonly keep: Values;
}

/** The places an expression can take its value from. The checker gives the expression the type it has found for them. */
export function sourcesOf(context: Context, places: Places, expr: HirExpr): readonly Source[] {
  const { types } = context;
  const from = (inner: HirExpr, keep: Values = ALL): readonly Source[] => sourcesOf(context, places, inner).map((source) => ({ place: source.place, keep: meet(source.keep, keep) }));
  switch (expr.kind) {
    case "narrow":
      return expr.how === "map-array" ? [] : from(expr.value, valuesLeft(context.types, expr));
    case "coerce":
      if (expr.how === "variant-to-union") return from(expr.value, only([tagOf(context, expr)]));
      return keepsValue(expr.how) ? from(expr.value) : [];
    case "cond":
      return [...from(expr.then), ...from(expr.else)];
    case "logical":
      return [...from(expr.left, expr.op === "coalesce" ? complement(absentIn(types, expr.left.ty)) : ALL), ...from(expr.right)];
    case "seq":
      return from(expr.value);
    case "optChain":
      return [...from(expr.base, absentIn(types, expr.base.ty)), ...from(expr.body)];
    case "assign":
      return expr.op === "set" ? from(expr.value) : expr.op === "coalesce" ? [...from(expr.place, PRESENT), ...from(expr.value)] : [];
    default: {
      // Every other expression is a place itself or makes a new value.
      const place = places.of(expr);
      return place === null ? [] : [{ place, keep: valuesOfType(context.types, expr.ty) }];
    }
  }
}

/** The value of JavaScript is the same one after the conversion. */
export function keepsValue(how: HirCoerceKind): boolean {
  switch (how) {
    case "some":
    case "int-widen":
    case "int-to-float":
    case "enum-widen":
    case "enum-to-str":
    case "enum-to-int":
    case "newtype-wrap":
    case "newtype-unwrap":
    case "fixed-to-array":
    case "cap-to-plain":
    case "plain-to-cap":
    case "widen-object":
    case "variant-to-union":
    case "union-widen":
    case "to-constraint":
    case "map-option":
    case "map-array":
    case "map-fixed":
    case "map-tuple":
      return true;
    case "float-widen":
    case "to-view":
    case "from-never":
      return false;
    default:
      return unreachable(how, "conversion");
  }
}

class Reader {
  constructor(
    private readonly context: Context,
    private readonly places: Places,
    private readonly depth: number,
  ) {}

  /** The facts that hold when the value of `expr` is in the set; null when it cannot be. */
  valueIn(expr: HirExpr, values: Values): Facts | null {
    if (isNone(meet(valuesOf(this.context, expr), values))) return null;
    const place = this.places.of(expr);
    if (place !== null && expr.kind !== "narrow") return both(new Map([[place, values]]), this.ofObject(expr, values));
    switch (expr.kind) {
      case "narrow":
        return this.valueIn(expr.value, this.beforeNarrowing(expr, values));
      case "coerce":
        return keepsValue(expr.how) ? this.valueIn(expr.value, values) : NOTHING;
      case "unary":
      case "binary":
        return this.ofBoolean(expr, values);
      case "logical":
        return this.ofLogical(expr.op, expr.left, expr.right, values);
      case "cond":
        return either(both(this.valueIn(expr.cond, TRUE), this.valueIn(expr.then, values)), both(this.valueIn(expr.cond, FALSE), this.valueIn(expr.else, values)));
      case "optChain":
        return this.ofChain(expr.base, expr.binder, expr.body, values);
      case "seq": {
        // A temporary of the sequence holds the value of the place it was made from.
        let facts = this.valueIn(expr.value, values);
        for (const stmt of expr.stmts.toReversed()) if (stmt.kind === "let" && stmt.init !== null && !this.context.isAssigned(stmt.local)) facts = this.alsoFor(facts, this.places.local(stmt.local), this.places.of(stmt.init));
        return facts;
      }
      case "call":
        return this.ofPredicate(expr.id, expr.args, values);
      default:
        // The value says nothing about a place. No fact is always true.
        return NOTHING;
    }
  }

  private ofBoolean(expr: Extract<HirExpr, { readonly kind: "unary" | "binary" }>, values: Values): Facts | null {
    const holds = includes(values, true);
    // Both outcomes are possible, or the operator does not test.
    if (holds === includes(values, false)) return NOTHING;
    if (expr.kind === "unary") {
      if (expr.op === "not") return this.valueIn(expr.operand, holds ? FALSE : TRUE);
      const tested = expr.op === "isSome" ? PRESENT : expr.op === "isNull" ? only([null]) : expr.op === "isUndefined" ? only([undefined]) : null;
      return tested === null ? NOTHING : this.valueIn(expr.operand, holds ? tested : complement(tested));
    }
    if (expr.op !== "eq" && expr.op !== "ne") return NOTHING;
    const { left, right } = expr;
    const [a, b] = [valuesOf(this.context, left), valuesOf(this.context, right)];
    if ((expr.op === "eq") === holds) return both(this.valueIn(left, b), this.valueIn(right, a));
    // Two values differ: that excludes a value from one side when the other side has no other one.
    return both(isSingle(b) ? this.valueIn(left, complement(b)) : NOTHING, isSingle(a) ? this.valueIn(right, complement(a)) : NOTHING);
  }

  private ofLogical(op: "and" | "or" | "coalesce", left: HirExpr, right: HirExpr, values: Values): Facts | null {
    const [kept, passed] = op === "and" ? [FALSE, TRUE] : op === "or" ? [TRUE, FALSE] : [complement(this.absent(left)), this.absent(left)];
    return either(this.valueIn(left, meet(kept, values)), both(this.valueIn(left, passed), this.valueIn(right, values)));
  }

  /** `base?.body`. Where the base is absent, the places below it do not exist, and every fact about them is true. */
  private ofChain(base: HirExpr, binder: LocalId, body: HirExpr, values: Values): Facts | null {
    const name = this.places.local(binder);
    const place = this.places.of(base);
    const present = both(this.presence(base, true), this.alsoFor(this.valueIn(body, values), name, place));
    const absent = includes(values, undefined) ? this.presence(base, false) : null;
    if (present === null || absent === null) return present ?? absent;
    const out = new Map(either(present, absent) ?? NOTHING);
    for (const [at, fact] of present) if (isAtOrBelow(at, name) || (place !== null && at !== place && isAtOrBelow(at, place))) out.set(at, fact);
    return out;
  }

  private absent(expr: HirExpr): Values {
    return absentIn(this.context.types, expr.ty);
  }

  private presence(expr: HirExpr, isPresent: boolean): Facts | null {
    return this.valueIn(expr, isPresent ? complement(this.absent(expr)) : this.absent(expr));
  }

  /** The facts about `name` also hold for the place whose value it has. */
  private alsoFor(facts: Facts | null, name: Place, place: Place | null): Facts | null {
    if (facts === null || place === null) return facts;
    let out: Facts | null = facts;
    for (const [at, values] of facts) {
      const same = this.places.rebased(at, name, place);
      if (same !== null) out = both(out, new Map([[same, values]]));
    }
    return out;
  }

  /** A call of a function that is one expression: the expression with the arguments in the place of the parameters. */
  private ofPredicate(call: HirExpr["id"], args: readonly HirExpr[], values: Values): Facts | null {
    const test = this.depth === 0 ? null : bodyOf(this.context, call);
    if (test === null) return NOTHING;
    const inside = new Reader(this.context, this.places, this.depth - 1).valueIn(test.value, values);
    if (inside === null) return null;
    let out: Facts | null = NOTHING;
    for (const [at, fact] of inside) {
      const index = test.params.findIndex((param) => isAtOrBelow(at, this.places.local(param)));
      const [param, arg] = [test.params[index], args[index]];
      if (index < 0) out = both(out, new Map([[at, fact]]));
      else if (param !== undefined && arg !== undefined) {
        const place = this.places.of(arg);
        const same = place === null ? null : this.places.rebased(at, this.places.local(param), place);
        if (same !== null) out = both(out, new Map([[same, fact]]));
      }
    }
    return out;
  }

  /** The value of a property tells which members of a union the object can be. */
  private ofObject(expr: HirExpr, values: Values): Facts | null {
    return expr.kind === "field" ? this.ofMember(expr, values) : NOTHING;
  }

  private ofMember({ object, name }: HirFieldExpr, values: Values): Facts | null {
    const { types, paths } = this.context;
    const ty = types.get(paths.strip(object.ty));
    if (ty.kind !== "union") return NOTHING;
    const left = types.unionDef(ty.def).variants.filter(({ shape }) => {
      const field = types.fieldOf(shape, name);
      return field !== undefined && !isNone(meet(valuesOfType(types, types.valueType(field)), values));
    });
    return this.valueIn(object, only(left.map(({ tag }) => tag)));
  }

  /** The value before the narrowing: one outside the smaller type is a trap, or the checker has excluded it. */
  private beforeNarrowing(expr: HirNarrowExpr, values: Values): Values {
    return expr.proof !== "flow" ? meet(values, valuesLeft(this.context.types, expr)) : values;
  }
}

// ------------------------------------------------------------------------------------
// Facts together
// ------------------------------------------------------------------------------------

export function both(a: Facts | null, b: Facts | null): Facts | null {
  if (a === null || b === null) return null;
  if (a.size === 0) return b;
  const out = new Map(a);
  for (const [place, values] of b) {
    const own = out.get(place);
    out.set(place, own === undefined ? values : meet(own, values));
  }
  return out;
}

function either(a: Facts | null, b: Facts | null): Facts | null {
  if (a === null || b === null) return a ?? b;
  const out = new Map<Place, Values>();
  for (const [place, values] of a) {
    const other = b.get(place);
    const joined = other === undefined ? ALL : join(values, other);
    if (!isWithin(ALL, joined)) out.set(place, joined);
  }
  return out;
}

// ------------------------------------------------------------------------------------
// Expressions
// ------------------------------------------------------------------------------------

function constantOf(types: TypeInterner, expr: HirExpr): { readonly atom: Atom } | null {
  switch (expr.kind) {
    case "literal":
      return literalAtom(expr);
    case "enumLit":
      return { atom: types.enumDef(expr.def).variants[expr.variant] ?? bug("an enum literal has no variant") };
    case "coerce":
      return keepsValue(expr.how) ? constantOf(types, expr.value) : null;
    default:
      // Not a constant of the source. The test it is in gives no fact.
      return null;
  }
}

function literalAtom({ value: literal }: HirLiteralExpr): { readonly atom: Atom } | null {
  switch (literal.kind) {
    case "bool":
    case "str":
      return { atom: literal.value };
    case "int":
      return Number.isSafeInteger(Number(literal.value)) ? { atom: Number(literal.value) } : null;
    case "float":
      // NaN is equal to nothing.
      return Number.isNaN(literal.value) ? null : { atom: literal.value };
    case "unit":
      return { atom: undefined };
    case "none":
      return { atom: undefined };
    case "null":
      return { atom: null };
    default:
      return unreachable(literal, "literal");
  }
}

function isSingle({ isComplement, items }: Values): boolean {
  return !isComplement && items.size === 1;
}

/** The parameters and the value of a function that is one `return`. */
function bodyOf({ program, closures }: Context, call: HirExpr["id"]): { readonly params: readonly LocalId[]; readonly value: HirExpr } | null {
  const callee = closures.callee(call);
  const def = callee.kind === "direct" ? program.defs.get(callee.def) : null;
  const [stmt, ...others] = def?.kind === "fn" && !def.async ? def.body.stmts : [];
  if (def?.kind !== "fn" || stmt?.kind !== "return" || stmt.value === null || others.length > 0) return null;
  return { params: def.params.map(({ local }) => local), value: stmt.value };
}

/** Whether the evaluation can write to a place that existed before it. */
function canWrite(context: Context, expr: HirExpr): boolean {
  let found = false;
  walkExpr(expr, {
    enterExpr(at) {
      if (at.kind === "call") found ||= context.closures.targets(context.closures.callee(at.id)).some((def) => (context.summary(def)?.writes.length ?? 0) > 0);
      else if (at.kind === "intrinsic" && isIntrinsicId(at.op)) {
        const { effect, callbacks } = intrinsicInfo(at.op);
        found ||= effect !== "pure" || callbacks.length > 0;
      } else if (at.kind === "assign" || runsCode(at)) found = true;
      return !found;
    },
  });
  return found;
}
