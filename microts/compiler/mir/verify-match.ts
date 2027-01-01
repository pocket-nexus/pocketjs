// The patterns of a `match` and an `unwrap`: what they fit, the parts they bind, and
// whether those of a match cover every value.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MatchArm, MatchBind, MatchPattern, MirConst, MirFn, MirStmt, NominalTypes } from "./nodes.ts";
import { constsEqual, unionMember } from "./place.ts";
import { constProblem } from "./verify-const.ts";
import type { VerifyContext } from "./verify-report.ts";

type MatchStmt = Extract<MirStmt, { readonly kind: "match" }>;
type UnwrapStmt = Extract<MirStmt, { readonly kind: "unwrap" }>;

/** Gives the variants of a nominal type. */
export interface VariantTables {
  readonly types: TypeInterner;
  readonly nominal: NominalTypes;
}

/**
 * Whether some arm runs for every value of the scrutinee. Without tables only the
 * patterns themselves decide: a default, both cases of an option, both booleans. False
 * is the safe answer.
 */
export function coversEveryValue({ arms, scrutinee }: Pick<MatchStmt, "arms" | "scrutinee">, tables?: VariantTables): boolean {
  const has = (kind: MatchPattern["kind"]) => arms.some((arm) => arm.pattern.kind === kind);
  if (has("default") || (has("some") && has("none"))) return true;
  const constants = arms.flatMap(({ pattern }) => (pattern.kind === "const" ? pattern.values : []));
  const hasConstant = (value: MirConst) => constants.some((other) => constsEqual(value, other));
  if (hasConstant({ kind: "bool", value: true }) && hasConstant({ kind: "bool", value: false })) return true;
  if (tables === undefined) return false;

  const ty = tables.types.get(scrutinee.ty);
  if (ty.kind === "enum") return tables.types.enumDef(ty.def).variants.every((_, variant) => hasConstant({ kind: "enum", variant }));
  const variants = variantNames(tables, scrutinee.ty);
  return variants !== undefined && variants.every((name) => arms.some(({ pattern }) => pattern.kind === "variant" && pattern.name === name));
}

/** The variant names of a union or sum; undefined for any other type. */
function variantNames({ types, nominal }: VariantTables, id: TyId): readonly string[] | undefined {
  const ty = types.get(id);
  if (ty.kind === "sum") return nominal.sums.get(ty.def).variants.map((variant) => variant.name);
  return ty.kind === "union" ? nominal.unions.get(ty.def).variantNames : undefined;
}

export function checkMatch(cx: VerifyContext, fn: MirFn, stmt: MatchStmt): void {
  const { arms, scrutinee } = stmt;
  arms.forEach((arm, i) => {
    if (arm.pattern.kind === "default" && i !== arms.length - 1) cx.report("match-default", "an arm follows the default arm", fn, stmt);
    checkPattern(cx, fn, stmt, scrutinee.ty, arm.pattern, arm.binds);
  });
  checkDistinct(cx, fn, stmt, arms);
  if (stmt.exhaustive && !coversEveryValue(stmt, { types: cx.types, nominal: cx.program.types })) {
    cx.report("match-exhaustive", `the arms of an exhaustive match do not cover every value of ${cx.show(scrutinee.ty)}`, fn, stmt);
  }
}

export function checkUnwrap(cx: VerifyContext, fn: MirFn, stmt: UnwrapStmt): void {
  const { pattern, place, binds } = stmt;
  if (pattern.kind === "some" || pattern.kind === "variant") checkPattern(cx, fn, stmt, place.ty, pattern, binds);
  else cx.report("unwrap-pattern", `an unwrap with the pattern "${pattern.kind}", which has no payload`, fn, stmt);
}

function checkPattern(cx: VerifyContext, fn: MirFn, stmt: MirStmt, scrutinee: TyId, pattern: MatchPattern, binds: readonly MatchBind[]): void {
  const problem = patternProblem(cx, pattern, scrutinee);
  if (problem !== null) return cx.report("match-pattern", problem, fn, stmt);
  // Two locals with one part would be two owners of it, or two names.
  const again = binds.find(({ field }, i) => binds.findIndex((other) => other.field === field) !== i);
  if (again !== undefined) cx.report("match-bind", `${again.field === null ? "the payload" : `the field "${again.field}"`} is bound twice`, fn, stmt);
  for (const { field, local } of binds) {
    const part = boundPart(cx, scrutinee, pattern, field);
    const { ty } = fn.locals.get(local);
    if (part === undefined) cx.report("match-bind", `the local _${local} binds ${field === null ? "a payload" : `the field "${field}"`}, which the pattern does not have`, fn, stmt);
    else if (part !== ty) cx.report("match-bind", `the local _${local} has the type ${cx.show(ty)}, the part it binds ${cx.show(part)}`, fn, stmt);
  }
}

/** The type of the part a bind names, for a pattern that fits the scrutinee; undefined when the pattern has no such part. */
function boundPart({ types, program }: VerifyContext, scrutinee: TyId, pattern: MatchPattern, field: string | null): TyId | undefined {
  const ty = types.get(scrutinee);
  switch (pattern.kind) {
    case "some":
      return field === null && ty.kind === "option" ? ty.inner : undefined;
    case "variant": {
      if (ty.kind === "union") return field === null ? unionMember(types, program.types, ty.def, pattern.name) : undefined;
      if (ty.kind !== "sum") return undefined;
      const variant = program.types.sums.get(ty.def).variants.find(({ name }) => name === pattern.name);
      return variant?.fields.find(({ name }) => name === field)?.ty;
    }
    case "none":
    case "const":
    case "default":
      return undefined;
    default:
      return unreachable(pattern, "pattern");
  }
}

function patternProblem(cx: VerifyContext, pattern: MatchPattern, scrutinee: TyId): string | null {
  const ty = cx.types.get(scrutinee);
  switch (pattern.kind) {
    case "default":
      return null;
    case "some":
    case "none":
      return ty.kind === "option" ? null : `the pattern "${pattern.kind}" does not fit the type ${cx.show(scrutinee)}`;
    case "variant": {
      const names = variantNames({ types: cx.types, nominal: cx.program.types }, scrutinee);
      if (names === undefined) return `a variant pattern does not fit the type ${cx.show(scrutinee)}`;
      return names.includes(pattern.name) ? null : `the type ${cx.show(scrutinee)} has no variant "${pattern.name}"`;
    }
    case "const": {
      if (pattern.values.length === 0) return "a constant pattern has no constant";
      const matchable = ty.kind === "int" || ty.kind === "usize" || ty.kind === "str" || ty.kind === "bool" || ty.kind === "enum";
      if (!matchable) return `a constant pattern does not fit the type ${cx.show(scrutinee)}`;
      for (const value of pattern.values) {
        const problem = constProblem(cx, value, scrutinee);
        if (problem !== null) return problem;
      }
      return null;
    }
    default:
      return unreachable(pattern, "pattern");
  }
}

function checkDistinct(cx: VerifyContext, fn: MirFn, stmt: MirStmt, arms: readonly MatchArm[]): void {
  const twice = (what: string) => cx.report("match-duplicate", `two patterns select ${what}`, fn, stmt);
  const cases = new Set<string>();
  const constants: MirConst[] = [];
  for (const { pattern } of arms) {
    switch (pattern.kind) {
      case "variant":
        if (cases.has(pattern.name)) twice(`the variant "${pattern.name}"`);
        cases.add(pattern.name);
        break;
      // An option has no named variants, so these two words cannot meet a variant name.
      case "some":
      case "none":
        if (cases.has(pattern.kind)) twice(`the case "${pattern.kind}"`);
        cases.add(pattern.kind);
        break;
      case "const":
        for (const value of pattern.values) {
          if (constants.some((other) => constsEqual(value, other))) twice("one constant");
          constants.push(value);
        }
        break;
      case "default":
        break;
      default:
        return unreachable(pattern, "pattern");
    }
  }
}
