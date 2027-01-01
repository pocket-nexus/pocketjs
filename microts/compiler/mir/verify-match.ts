// The patterns of a `match`: what they fit, and whether they cover every value.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MatchArm, MatchPattern, MirConst, MirFn, MirStmt, NominalTypes } from "./nodes.ts";
import { constsEqual } from "./place.ts";
import { constProblem } from "./verify-const.ts";
import type { VerifyContext } from "./verify-report.ts";

type MatchStmt = Extract<MirStmt, { readonly kind: "match" }>;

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
    const problem = patternProblem(cx, arm.pattern, scrutinee.ty);
    if (problem !== null) cx.report("match-pattern", problem, fn, stmt);
  });
  checkDistinct(cx, fn, stmt, arms);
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
