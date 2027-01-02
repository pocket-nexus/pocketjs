/**
 * `switch`. The labels are constants, and the clauses are tried in the order of the source
 * with the `default` clause last.
 *
 * Without fallthrough each clause is one arm of a `match`. Values MIR cannot match (floats,
 * options) are compared one after the other. A clause that control enters from the one
 * before it follows that clause in the output: the selection is a jump out of a block that
 * ends where the clause starts.
 *
 *   'c: { 'b: { 'a: { match x { 1 => break 'a, 2 => break 'b, _ => break 'c } } A } B }
 */

import type { HirExpr, HirStmt, HirSwitchClause, HirSwitchStmt } from "../hir/nodes.ts";
import { walkBlock } from "../hir/visit.ts";
import { op, rv } from "../mir/construct.ts";
import type { ArmSpec } from "../mir/fn-builder.ts";
import type { MirConst, Operand, Place } from "../mir/nodes.ts";
import { constsEqual } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import type { LabelId, LocalId } from "../support/ids.ts";
import { operandValue, plainPlace, type PlaceRef } from "./binding.ts";
import { literalsOf, placeOfValue } from "./coerce-parts.ts";
import type { FnCx } from "./context.ts";
import { lowerExpr, lowerInto } from "./expr.ts";
import { equalsLabel, insideNewtypes, isDiscriminant, literalOf, memberTagged } from "./expr-operators.ts";
import { lowerReadObject, variantNames } from "./place.ts";
import { lowerScope, lowerStmt } from "./stmt.ts";
import { readTarget, refOf } from "./targets.ts";
import { unsupported } from "./unsupported.ts";

/** `names` are the labels in front of the statement. */
export function lowerSwitch(cx: FnCx, stmt: HirSwitchStmt, names: readonly string[]): void {
  const { f } = cx;
  const select = selection(cx, stmt);
  declareShared(cx, stmt.clauses);
  const body = (end: LabelId | null): void =>
    // A `switch` without a jump to its end has no use for the label.
    cx.withJump({ names, break: end ?? f.newLabel(), continue: null, unlabelled: true }, () => {
      if (stmt.clauses.slice(0, -1).some(({ fallsThrough }) => fallsThrough)) inSequence(cx, stmt.clauses, select, end ?? bug("clauses in sequence have an end"));
      else select((clause) => lowerClause(cx, stmt.clauses, clause), null);
    });
  const needsEnd = stmt.clauses.some((clause, i) => (clause.fallsThrough && i < stmt.clauses.length - 1) || leaves(clause, names));
  if (needsEnd) f.block(body);
  else body(null);
}

/**
 * Writes the test of the value. `enter` runs once per clause, on the path where the clause is
 * selected; `none` runs where no clause is.
 */
type Selection = (enter: (clause: number) => void, none: (() => void) | null) => void;

// ------------------------------------------------------------------------------------
// The clauses
// ------------------------------------------------------------------------------------

/** The statements of a clause without the `break` that ends it. */
function statementsOf({ body }: HirSwitchClause): readonly HirStmt[] {
  const last = body.stmts.at(-1);
  return last?.kind === "break" && last.label === null ? body.stmts.slice(0, -1) : body.stmts;
}

function lowerClause(cx: FnCx, clauses: readonly HirSwitchClause[], index: number): void {
  const clause = clauses[index] ?? bug("a switch without the clause");
  const shared = sharedLocals(clauses);
  const stmts = statementsOf(clause);
  lowerScope(cx, stmts.filter((stmt) => stmt.kind !== "let" || !shared.has(stmt.local)), () => {
    for (const stmt of stmts) {
      if (stmt.kind === "let" && shared.has(stmt.local)) initShared(cx, stmt.local, stmt.init);
      else lowerStmt(cx, stmt);
    }
  });
}

/** The clauses one after the other. The selection jumps to the start of one. */
function inSequence(cx: FnCx, clauses: readonly HirSwitchClause[], select: Selection, end: LabelId): void {
  const { f } = cx;
  const starts: LabelId[] = [];
  const upTo = (index: number): void => {
    if (index < 0) {
      return select((clause) => f.break_(starts[clause] ?? bug("a clause without a start")), () => f.break_(end));
    }
    f.block((start) => {
      starts[index] = start;
      upTo(index - 1);
    });
    lowerClause(cx, clauses, index);
    const clause = clauses[index];
    const last = clause?.body.stmts.at(-1);
    if (last?.kind === "break" && last.label === null && index < clauses.length - 1) f.break_(end);
  };
  upTo(clauses.length - 1);
}

/** Whether a `break` in the clause, other than the one that ends it, means the statement. */
function leaves(clause: HirSwitchClause, names: readonly string[]): boolean {
  let found = false;
  let depth = 0;
  const catches = ({ kind }: HirStmt) => kind === "while" || kind === "doWhile" || kind === "for" || kind === "forOf" || kind === "switch";
  walkBlock({ stmts: statementsOf(clause), span: clause.span }, {
    enterStmt: (stmt) => {
      if (stmt.kind === "break") found ||= stmt.label === null ? depth === 0 : names.includes(stmt.label);
      if (catches(stmt)) depth++;
    },
    leaveStmt: (stmt) => {
      if (catches(stmt)) depth--;
    },
  });
  return found;
}

// ------------------------------------------------------------------------------------
// Variables that several clauses use
// ------------------------------------------------------------------------------------

/** The clauses are one scope of the source: a clause can use a variable an earlier one declares. */
function sharedLocals(clauses: readonly HirSwitchClause[]): ReadonlySet<LocalId> {
  const declared = new Map<LocalId, number>();
  clauses.forEach(({ body }, i) => {
    for (const stmt of body.stmts) if (stmt.kind === "let") declared.set(stmt.local, i);
  });
  const shared = new Set<LocalId>();
  clauses.forEach(({ body }, i) =>
    walkBlock(body, {
      enterExpr: (expr) => {
        if (expr.kind === "local" && (declared.get(expr.local) ?? i) !== i) shared.add(expr.local);
      },
    }),
  );
  return shared;
}

function declareShared(cx: FnCx, clauses: readonly HirSwitchClause[]): void {
  const { alias, closures } = cx.shared;
  for (const local of sharedLocals(clauses)) {
    if (closures.staticLocal(local) !== null || closures.isPromoted(local)) continue;
    if (alias.local(local).kind === "alias") return unsupported("a name of an object that is declared in one clause of a switch and used in another");
    cx.declare(local, null);
  }
}

function initShared(cx: FnCx, local: LocalId, init: HirExpr | null): void {
  const binding = cx.lookup(local);
  if (init === null || binding.kind !== "target") return;
  lowerInto(cx, init, binding.base);
}

// ------------------------------------------------------------------------------------
// The selection
// ------------------------------------------------------------------------------------

/** Evaluates the value of the statement, now. */
function selection(cx: FnCx, stmt: HirSwitchStmt): Selection {
  const byMember = selectMember(cx, stmt);
  if (byMember !== null) return byMember;
  const ref = refOf(cx, operandValue(lowerExpr(cx, stmt.scrutinee)));
  const inner = ref.kind === "target" ? insideNewtypes(cx, ref) : ref;
  const { kind } = cx.shared.types.get(inner.ty);
  const isMatchable = kind === "int" || kind === "usize" || kind === "str" || kind === "bool" || kind === "enum";
  if (inner.kind !== "target" || inner.steps.length > 0 || !isMatchable) return selectInTurn(cx, stmt, ref);
  return selectConstant(cx, stmt, inner.base);
}

/** The arm for the values no label names; null when there is nothing to do for them. */
function otherwise(cx: FnCx, { clauses, exhaustive }: HirSwitchStmt, covered: boolean, enter: (clause: number) => void, none: (() => void) | null): ArmSpec | null {
  const fallback = clauses.findIndex(({ isDefault }) => isDefault);
  const pattern = { kind: "default" } as const;
  if (fallback >= 0) return { pattern, body: () => enter(fallback) };
  if (covered) return null;
  // The checker has shown that the labels name every value.
  if (exhaustive) return { pattern, body: () => cx.f.trap("unreachable") };
  return none === null ? null : { pattern, body: none };
}

function writeMatch(cx: FnCx, scrutinee: Place, arms: readonly ArmSpec[], rest: ArmSpec | null, covered: boolean): void {
  cx.f.match(scrutinee, rest === null ? arms : [...arms, rest], { exhaustive: rest !== null || covered });
}

/** A `match` over integers, strings, `bool` or an enum. */
function selectConstant(cx: FnCx, stmt: HirSwitchStmt, scrutinee: Place): Selection {
  return (enter, none) => {
    const seen: MirConst[] = [];
    const arms = stmt.clauses.flatMap(({ tests, isDefault }, clause): ArmSpec[] => {
      const values: MirConst[] = [];
      for (const value of tests.map((test) => constantOf(cx, test))) {
        if (seen.some((other) => constsEqual(value, other))) continue;
        seen.push(value);
        values.push(value);
      }
      // A label next to `default` selects what `default` selects.
      return isDefault || values.length === 0 ? [] : [{ pattern: { kind: "const", values }, body: () => enter(clause) }];
    });
    const ty = cx.shared.types.get(scrutinee.ty);
    const covered = (ty.kind === "enum" || ty.kind === "bool") && seen.length === literalsOf(cx, scrutinee.ty).length;
    writeMatch(cx, scrutinee, arms, otherwise(cx, stmt, covered, enter, none), covered);
  };
}

/** The value of a label. */
function constantOf(cx: FnCx, test: HirExpr): MirConst {

  if (test.kind === "literal" && test.value.kind !== "null") return test.value;
  if (test.kind === "coerce" && test.how === "newtype-wrap") return constantOf(cx, test.value);
  const value = lowerExpr(cx, test);
  return value.kind === "const" ? value.value : bug("a label of a switch is a constant");
}

/** `switch (u.kind)`: a `match` over the members of the union. A pattern names one member, so a clause has one label. */
function selectMember(cx: FnCx, stmt: HirSwitchStmt): Selection | null {
  const { scrutinee, clauses } = stmt;
  if (scrutinee.kind !== "field" || !isDiscriminant(cx, scrutinee)) return null;
  const labels = clauses.map(({ tests, isDefault }) => (isDefault ? [] : tests.map((test) => literalOf(cx, test))));
  if (labels.some((tags) => tags.length > 1 || tags.includes(null))) return null;
  const union = lowerReadObject(cx, scrutinee.object);
  return (enter, none) => {
    const seen = new Set<string>();
    const arms = labels.flatMap(([tag], clause): ArmSpec[] => {
      const name = tag === undefined || tag === null ? null : memberTagged(cx, union.ty, tag);
      if (name === null || seen.has(name)) return [];
      seen.add(name);
      return [{ pattern: { kind: "variant", name }, body: () => enter(clause) }];
    });
    const covered = seen.size === variantNames(cx.shared, union.ty).length;
    const place = plainPlace(union) ?? placeOfValue(cx, readTarget(cx, union));
    writeMatch(cx, place, arms, otherwise(cx, stmt, covered, enter, none), covered);
  };
}

/** Compares the value with one label after the other. */
function selectInTurn(cx: FnCx, stmt: HirSwitchStmt, at: PlaceRef): Selection {
  const { f } = cx;
  return (enter, none) => {
    const rest = otherwise(cx, stmt, false, enter, none);
    const isAny = (tests: readonly HirExpr[]): Operand => {
      const [first, ...others] = tests;
      if (first === undefined) return f.bool(false);
      const equal = equalsLabel(cx, at, first);
      if (others.length === 0) return equal;
      const result = cx.slot(cx.shared.types.bool);
      f.if_(
        equal,
        () => f.assign(result, rv.use(f.bool(true))),
        () => f.assign(result, rv.use(isAny(others))),
      );
      return op.read(result);
    };
    const from = (clause: number): void => {
      const next = stmt.clauses[clause];
      if (next === undefined) return rest?.body();
      if (next.isDefault || next.tests.length === 0) return from(clause + 1);
      f.if_(
        isAny(next.tests),
        () => enter(clause),
        () => from(clause + 1),
      );
    };
    from(0);
  };
}
