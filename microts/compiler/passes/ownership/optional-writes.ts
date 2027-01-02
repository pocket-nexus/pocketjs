/**
 * A presence flag and a place as one reference that can be absent.
 *
 *   fn put(p: bool, out: &mut Out) {          fn put(out: &mut ?Out?) {
 *     let q = not p; if q { return 0 }          match out { some => {}, none => { return 0 } }
 *                                               unwrap some (o: &mut Out) = out
 *     out.n += 1                                o.n += 1
 *   }                                         }
 *   put(true, &mut a); put(false, &mut made)  put(&mut a); put(none)
 *
 * The flag never changes, and every use of the place is where the flag is known to be true: in
 * the block behind a test of it, or after a test whose other block ends the path. So a caller
 * that passes `false` passes a place that nothing looks at, and nothing has to be there. Every
 * call passes one of three pairs: `true` and a place, `false` and any place, or the pair the
 * caller was given itself. A callee that fills the place where the flag is false keeps both.
 */

import { unreachable } from "../../support/assert.ts";
import type { MirLocalId, TyId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { MatchArm, MatchBind, MirBlock, MirStmt, Operand } from "../../mir/nodes.ts";
import { forEachNestedBlock, forEachOperand, forEachPlace, forEachStmt, mapPlaces, rvalueOf } from "../../mir/visit.ts";
import { type Body, localPlace, newLocal, type OwnershipContext, rootLocal } from "./context.ts";
import { Edits, statements } from "./edit.ts";
import { endsPath } from "./numbering.ts";
import { argsOf, type CallSite, type Calls, groupsOf, setArgs } from "./optional.ts";

interface Pair {
  readonly body: Body;
  /** The position of the flag. The place is the next parameter. */
  readonly index: number;
  readonly flag: MirLocalId;
  readonly target: MirLocalId;
  /** The type of an option of what is at the place. */
  readonly ty: TyId;
}

export function joinPresence(cx: OwnershipContext, calls: Calls): void {
  const pairs = calls.free.flatMap((body) => pairsOf(cx, body));
  if (pairs.length === 0) return;
  const pairsIn = Map.groupBy(pairs, (pair) => pair.body.fn.id);
  const pairAt = (body: Body, flag: Operand, target: Operand): Pair | undefined =>
    pairsIn.get(body.fn.id)?.find((pair) => isWhole(flag, pair.flag) && isWhole(target, pair.target));
  const formOf = ({ index }: Pair, { body, stmt }: CallSite): "present" | "absent" | Pair | null => {
    const [flag, target] = argsOf(stmt).slice(index, index + 2);
    if (flag === undefined || target === undefined) return null;
    if (flag.kind === "const") return flag.value.kind !== "bool" ? null : flag.value.value ? "present" : "absent";
    return pairAt(body, flag, target) ?? null;
  };
  const formsOf = (pair: Pair) => calls.of(pair.body.fn.id).map((site) => formOf(pair, site));
  const handedOn = (pair: Pair) => formsOf(pair).flatMap((form) => (form === null || form === "present" || form === "absent" ? [] : [form]));
  /** The statement hands the pair on, and has no other use of the place. */
  const isHandedOn = (pair: Pair, stmt: MirStmt) => {
    const value = rvalueOf(stmt);
    if (value?.kind !== "call" || usesOfLocal(pair.body, stmt, pair.target) !== 1) return false;
    return (pairsIn.get(value.fn) ?? []).some((other) => formOf(other, { body: pair.body, stmt }) === pair);
  };
  const regions = new Map(pairs.map((pair) => [pair, regionsOf(pair, (stmt) => isHandedOn(pair, stmt))]));
  const groups = groupsOf(pairs, (pair) => (regions.get(pair) ?? null) !== null && formsOf(pair).every((form) => form !== null), handedOn);
  // Without a caller that has nothing to pass the flag and the place are as good.
  const joined = new Set(groups.filter((group) => group.some((pair) => formsOf(pair).includes("absent"))).flat());
  // The last pair first, so that the positions of the others stay.
  const ordered = [...joined].toSorted((a, b) => b.index - a.index);
  for (const pair of ordered) {
    for (const site of calls.of(pair.body.fn.id)) {
      const form = formOf(pair, site);
      const args = argsOf(site.stmt);
      const target = args[pair.index + 1];
      if (target !== undefined) setArgs(site.stmt, args.toSpliced(pair.index, 2, form === "absent" ? op.none(pair.ty) : target));
    }
  }
  for (const pair of ordered) joinPair(pair, regions.get(pair) ?? []);
  for (const body of new Set(ordered.flatMap((pair) => calls.of(pair.body.fn.id).map((site) => site.body)))) dropUnread(body);
}

/** A value local or parameter that the body never writes after its declaration. */
function isConstant({ fn, block }: Body, local: MirLocalId): boolean {
  let found = fn.locals.get(local).binding === "value";
  forEachStmt(block, (stmt) => forEachPlace(stmt, fn, ({ base }, access) => void (base.kind === "local" && base.local === local && access !== "read" && (found = false))));
  return found;
}

function pairsOf(cx: OwnershipContext, body: Body): readonly Pair[] {
  const { fn } = body;
  return fn.params.flatMap((flag, index): readonly Pair[] => {
    const target = fn.params[index + 1];
    if (target === undefined || fn.locals.get(flag).ty !== cx.types.bool || !isConstant(body, flag)) return [];
    const { binding, ty: inner, optional } = fn.locals.get(target);
    if (binding !== "mut" || optional === true || (fn.retRef?.kind === "param" && fn.retRef.local === target)) return [];
    const ty = cx.types.option(inner);
    const option = cx.types.get(ty);
    // An option of an option is one type with two absent values, and its payload not what is at the place.
    return option.kind === "option" && option.inner === inner ? [{ body, index, flag, target, ty }] : [];
  });
}

/** Statements that run only where the flag is true, and that no other region has. */
interface Region {
  readonly test: Extract<MirStmt, { readonly kind: "if" }>;
  /** A block of the test, or what follows the test in the block that has it. */
  readonly at: "then" | "else" | "rest";
  /** The block that has the test. */
  readonly around: MirBlock;
  isUsed: boolean;
}

/** The regions of the body. Null when the place is used outside of them. */
function regionsOf({ body, flag, target }: Pair, isHandedOn: (stmt: MirStmt) => boolean): readonly Region[] | null {
  const senses = sensesOf(body, flag);
  const regions: Region[] = [];
  let isFit = true;
  const open = (test: Region["test"], at: Region["at"], around: MirBlock): Region => {
    const region = { test, at, around, isUsed: false };
    regions.push(region);
    return region;
  };
  const visit = (block: MirBlock, outer: Region | null): void => {
    let region = outer;
    for (const stmt of block.stmts) {
      if (usesOfLocal(body, stmt, target) > 0) {
        if (region !== null) region.isUsed = true;
        else if (!isHandedOn(stmt)) isFit = false;
      }
      const sense = stmt.kind === "if" ? senseOf(stmt.cond, senses) : null;
      if (stmt.kind !== "if" || sense === null || region !== null) {
        for (const nested of blocksOf(stmt)) visit(nested, region);
        continue;
      }
      visit(stmt.then, sense ? open(stmt, "then", block) : null);
      if (stmt.else !== null) visit(stmt.else, sense ? null : open(stmt, "else", block));
      const other = sense ? stmt.else : stmt.then;
      if (other !== null && endsPath(other)) region = open(stmt, "rest", block);
    }
  };
  visit(body.block, null);
  return isFit ? regions : null;
}

function blocksOf(stmt: MirStmt): readonly MirBlock[] {
  const found: MirBlock[] = [];
  forEachNestedBlock(stmt, (block) => void found.push(block));
  return found;
}

function usesOfLocal({ fn }: Body, stmt: MirStmt, local: MirLocalId): number {
  let found = 0;
  forEachPlace(stmt, fn, (place) => void (rootLocal(place) === local && found++));
  return found;
}

/** The locals that say whether the flag is true, and whether they say the opposite. The flag is one of them. */
function sensesOf(body: Body, flag: MirLocalId): ReadonlyMap<MirLocalId, boolean> {
  const senses = new Map([[flag, true]]);
  for (const stmt of statements(body.block)) {
    if (stmt.kind !== "let" || stmt.value === null || (stmt.value.kind !== "use" && stmt.value.kind !== "unary")) continue;
    const sense = senseOf(stmt.value.value, senses);
    if (sense !== null && isConstant(body, stmt.local)) senses.set(stmt.local, stmt.value.kind === "unary" ? !sense : sense);
  }
  return senses;
}

function senseOf(value: Operand, senses: ReadonlyMap<MirLocalId, boolean>): boolean | null {
  const local = value.kind === "const" || value.place.proj.length > 0 ? null : rootLocal(value.place);
  return local === null ? null : (senses.get(local) ?? null);
}

function isWhole(value: Operand, local: MirLocalId): boolean {
  return value.kind !== "const" && value.place.proj.length === 0 && rootLocal(value.place) === local;
}

function joinPair({ body, flag, target, ty }: Pair, regions: readonly Region[]): void {
  const { fn, block } = body;
  const senses = [...sensesOf(body, flag).keys()];
  const held = fn.locals.get(target);
  const { name, ty: inner, span } = held;
  fn.params = fn.params.filter((param) => param !== flag);
  held.ty = ty;
  held.optional = true;
  const bind = (region: Region | undefined): MatchBind[] => {
    if (region === undefined || !region.isUsed) return [];
    const local = newLocal(fn, { name, ty: inner, span, binding: "mut" });
    for (const stmt of partOf(region)) {
      forEachStmt({ stmts: [stmt] }, (each) => mapPlaces(each, fn, (place) => (rootLocal(place) === target ? { ...place, base: { kind: "local", local } } : place)));
    }
    return [{ field: null, local }];
  };
  const edits = new Edits();
  for (const test of new Set(regions.map((region) => region.test))) {
    const of = (at: Region["at"]) => regions.find((region) => region.test === test && region.at === at);
    const isThen = of("then") !== undefined;
    const [present, absent] = isThen ? [test.then, test.else] : [test.else, test.then];
    const arms: MatchArm[] = [
      { pattern: { kind: "some" }, binds: bind(of(isThen ? "then" : "else")), body: present ?? { stmts: [] } },
      { pattern: { kind: "none" }, binds: [], body: absent ?? { stmts: [] } },
    ];
    const scrutinee = localPlace(fn, target);
    const rest = bind(of("rest"));
    const unwrap: MirStmt = { kind: "unwrap", place: scrutinee, pattern: { kind: "some" }, binds: rest, trap: "assert-present", span: test.span };
    edits.replace(test, [{ kind: "match", scrutinee, arms, exhaustive: true, span: test.span }, ...(rest.length === 0 ? [] : [unwrap])]);
  }
  edits.apply(block);
  // What is left of the place is handed on.
  forEachStmt(block, (stmt) => mapPlaces(stmt, fn, (place) => (rootLocal(place) === target ? { ...place, ty } : place)));
  for (const local of senses.toReversed()) {
    if (isRead(body, local)) continue;
    for (const stmt of statements(block)) if (stmt.kind === "let" && stmt.local === local) edits.replace(stmt, []);
    edits.apply(block);
  }
  if (isRead(body, flag)) block.stmts.unshift(...presenceOf(body, flag, target));
}

/** The statements of the region. */
function partOf({ test, at, around }: Region): readonly MirStmt[] {
  switch (at) {
    case "then":
      return test.then.stmts;
    case "else":
      return test.else?.stmts ?? [];
    case "rest":
      return around.stmts.slice(around.stmts.indexOf(test) + 1);
    default:
      return unreachable(at, "region");
  }
}

/** Gives the flag its value from the reference. */
function presenceOf({ fn }: Body, flag: MirLocalId, target: MirLocalId): readonly MirStmt[] {
  const { span, ty } = fn.locals.get(flag);
  const arm = (kind: "some" | "none"): MatchArm => ({
    pattern: { kind },
    binds: [],
    body: { stmts: [{ kind: "assign", place: localPlace(fn, flag), value: rv.use(op.constant({ kind: "bool", value: kind === "some" }, ty)), span }] },
  });
  return [{ kind: "let", local: flag, value: null, span }, { kind: "match", scrutinee: localPlace(fn, target), arms: [arm("some"), arm("none")], exhaustive: true, span }];
}

function isRead({ fn, block }: Body, local: MirLocalId): boolean {
  let found = false;
  forEachStmt(block, (stmt) => forEachOperand(stmt, (operand) => void (operand.kind !== "const" && rootLocal(operand.place) === local && (found = true))));
  return found;
}

/** The values that were made to have a place for an absent argument. */
function dropUnread({ fn, block }: Body): void {
  const used = new Set<MirLocalId>();
  forEachStmt(block, (stmt) => forEachPlace(stmt, fn, ({ base }) => void (base.kind === "local" && used.add(base.local))));
  const edits = new Edits();
  forEachStmt(block, (stmt) => {
    if (stmt.kind === "let" && stmt.value?.kind === "rt" && stmt.value.op === "val.default" && !used.has(stmt.local)) edits.replace(stmt, []);
  });
  edits.apply(block);
}
