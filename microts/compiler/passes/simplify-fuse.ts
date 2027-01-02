// A test of an option that the statement before it has built.
//
//   if C { v = some(P) } else { v = none }       if C { let p = P; A } else { B }
//   match v { some => A, none => B }
//
// Every path through the first statement that comes to its end stores a `some` or a `none` as
// the last thing it does. So the arm that runs is known there, and it runs there: between the
// two statements are only declarations without a value, which go in front of both. The
// evaluations stay the same ones in the same order, and nothing builds the option.
//
// This holds when the option has no other use: its stores are the ones at the ends of these
// paths, and the places below it in the arms name the payload. An arm that several paths come
// to is written once for each. That is done for a short arm that declares nothing and has no
// block inside it. For any other one the test stays.
//
// Not in the phase "owned": a payload that an arm moves or lends would need its mode there.

import { rv } from "../mir/construct.ts";
import type { MatchArm, MirBlock, MirFn, MirStmt, Operand, Rvalue } from "../mir/nodes.ts";
import { noteLeft } from "../mir/notes.ts";
import { operandType } from "../mir/place.ts";
import { forEachNestedBlock, forEachPlace, forEachStmt, mapPlaces } from "../mir/visit.ts";
import { unreachable } from "../support/assert.ts";
import type { MirLocalId } from "../support/ids.ts";
import { forEachWithin, rootLocal, wholeLocal } from "./simplify-storage.ts";

/** The longest arm that is written more than once. */
const REPEATED = 2;

type Match = Extract<MirStmt, { readonly kind: "match" }>;

/** How often places start at each local. */
type Uses = Map<MirLocalId, number>;

/** Returns whether the body changed. Each change takes a test away, so a repetition ends. */
export function fuseTests(fn: MirFn, body: MirBlock): boolean {
  const uses: Uses = new Map();
  forEachStmt(body, (stmt) => count(fn, stmt, uses));
  return fuseIn(fn, body, uses);
}

function count(fn: MirFn, stmt: MirStmt, uses: Uses): void {
  forEachPlace(stmt, fn, (place) => {
    const local = rootLocal(place);
    if (local !== null) uses.set(local, (uses.get(local) ?? 0) + 1);
  });
}

function fuseIn(fn: MirFn, block: MirBlock, uses: Uses): boolean {
  let changed = false;
  for (let at = 1; at < block.stmts.length; at++) {
    const stmt = block.stmts[at];
    if (stmt?.kind !== "match" || !fuse(fn, block, at, stmt, uses)) continue;
    changed = true;
    at--;
  }
  for (const stmt of block.stmts) forEachNestedBlock(stmt, (nested) => void (changed = fuseIn(fn, nested, uses) || changed));
  return changed;
}

/** The end of a path through the statement that builds the option. */
interface End {
  readonly block: MirBlock;
  /** Null: the option has no value. */
  readonly payload: Operand | null;
}

interface Ends {
  readonly ends: readonly End[];
  /** How many statements store to the option itself. */
  readonly stores: number;
  /** The stores at the ends, and the statements that hand an option on from one local to another. */
  readonly gone: readonly { readonly block: MirBlock; readonly stmt: MirStmt }[];
}

function fuse(fn: MirFn, block: MirBlock, at: number, test: Match, uses: Uses): boolean {
  const option = wholeLocal(test.scrutinee);
  const [some, none] = [armOf(test, "some"), armOf(test, "none")];
  if (option === null || some === undefined || none === undefined || fn.locals.get(option).binding !== "value") return false;
  let from = at;
  while (isBareDeclaration(block.stmts[from - 1])) from--;
  const builder = block.stmts[from - 1];
  if (builder === undefined) return false;
  // The statement can be a store itself. Then the arm follows in its place.
  const built: MirBlock = { stmts: [builder] };
  const found = endsAt(fn, built, builder, option, uses);
  if (found === null) return false;
  const named = payloadsIn(fn, some.body, option);
  if (named === null || uses.get(option) !== found.stores + 1 + named) return false;
  const present = found.ends.filter(({ payload }) => payload !== null).length;
  if ((present > 1 && !isShort(some.body)) || (found.ends.length - present > 1 && !isShort(none.body))) return false;

  for (const { block: holder, stmt } of found.gone) holder.stmts = holder.stmts.filter((each) => each !== stmt);
  const written = new Set<MatchArm>();
  // The copies are made before the payload of any path gets its name in the arm.
  const runs = found.ends.map(({ block: end, payload }) => {
    const arm = payload === null ? none : some;
    const stmts = written.has(arm) ? arm.body.stmts.map((stmt) => ({ ...stmt })) : arm.body.stmts;
    if (written.has(arm)) for (const stmt of stmts) count(fn, stmt, uses);
    written.add(arm);
    return { end, payload, stmts };
  });
  for (const { end, payload, stmts } of runs) {
    if (payload !== null) {
      const { span } = test;
      const local = fn.locals.push({ name: "", ty: operandType(payload), span, binding: "value", mutable: false });
      end.stmts.push({ kind: "let", local, value: rv.use(payload), span });
      forEachStmt({ stmts }, (stmt) => mapPlaces(stmt, fn, (place) => (rootLocal(place) === option ? { base: { kind: "local", local }, proj: place.proj.slice(1), ty: place.ty } : place)));
    }
    end.stmts.push(...stmts);
  }
  block.stmts.splice(from - 1, at - from + 2, ...block.stmts.slice(from, at), ...built.stmts);
  return true;
}

function armOf({ arms }: Match, kind: "some" | "none"): MatchArm | undefined {
  return arms.find(({ pattern, binds }) => pattern.kind === kind && binds.length === 0);
}

function isBareDeclaration(stmt: MirStmt | undefined): boolean {
  return stmt?.kind === "let" && stmt.value === null;
}

/** An arm that can be written more than once. */
function isShort({ stmts }: MirBlock): boolean {
  return stmts.length <= REPEATED && stmts.every(({ kind }) => kind === "assign" || kind === "eval" || kind === "return" || kind === "break" || kind === "continue" || kind === "trap");
}

/** How often the arm names the payload. Null: it uses the option in another way. */
function payloadsIn(fn: MirFn, body: MirBlock, option: MirLocalId): number | null {
  let named = 0;
  let others = false;
  forEachStmt(body, (stmt) => {
    forEachPlace(stmt, fn, (place) => {
      if (rootLocal(place) !== option) return;
      if (place.proj[0]?.kind === "some") named++;
      else others = true;
    });
  });
  return others ? null : named;
}

/** Where the paths through the statement end, which is the last one of what comes before the test. Null: a path can end without a store that is its last statement. */
function endsAt(fn: MirFn, holder: MirBlock, stmt: MirStmt, option: MirLocalId, uses: Uses): Ends | null {
  switch (stmt.kind) {
    case "assign":
      return wholeLocal(stmt.place) === option ? endAtStore(fn, holder, stmt, stmt.value, uses) : null;
    case "let":
      return stmt.local === option && stmt.value !== null ? endAtStore(fn, holder, stmt, stmt.value, uses) : null;
    case "if":
      return stmt.else === null ? null : throughAll(fn, [stmt.then, stmt.else], option, uses);
    case "match":
      return stmt.exhaustive ? throughAll(fn, stmt.arms.map(({ body }) => body), option, uses) : null;
    case "block":
      return stmt.label === null ? throughAll(fn, [stmt.body], option, uses) : null;
    case "return":
    case "break":
    case "continue":
    case "trap":
      return { ends: [], stores: 0, gone: [] };
    case "eval":
    case "unwrap":
    case "loop":
    case "forRange":
    case "forEach":
    case "sortBy":
      return null;
    case "note":
      return noteLeft();
    default:
      return unreachable(stmt, "statement");
  }
}

function throughAll(fn: MirFn, blocks: readonly MirBlock[], option: MirLocalId, uses: Uses): Ends | null {
  const found: Ends[] = [];
  for (const block of blocks) {
    const last = block.stmts[block.stmts.length - 1];
    const ends = last === undefined ? null : endsAt(fn, block, last, option, uses);
    if (ends === null) return null;
    found.push(ends);
  }
  return { ends: found.flatMap(({ ends }) => ends), stores: found.reduce((sum, { stores }) => sum + stores, 0), gone: found.flatMap(({ gone }) => gone) };
}

/** `stmt` stores the value to the option, or declares the option with it. */
function endAtStore(fn: MirFn, holder: MirBlock, stmt: MirStmt, value: Rvalue, uses: Uses): Ends | null {
  const gone = [{ block: holder, stmt }];
  // A declaration names no place.
  const stores = stmt.kind === "let" ? 0 : 1;
  if (value.kind === "aggregate" && value.how.kind === "some") {
    const [payload] = value.fields;
    return payload === undefined ? null : { ends: [{ block: holder, payload: payload.value }], stores, gone };
  }
  if (value.kind !== "use") return null;
  if (value.value.kind === "const") return value.value.value.kind === "none" ? { ends: [{ block: holder, payload: null }], stores, gone } : null;
  // The option comes from another local, which the statement before has built for this store.
  const carrier = wholeLocal(value.value.place);
  const builder = holder.stmts[holder.stmts.indexOf(stmt) - 1];
  if (carrier === null || builder === undefined || fn.locals.get(carrier).binding !== "value") return null;
  const found = endsAt(fn, holder, builder, carrier, uses);
  if (found === null || uses.get(carrier) !== found.stores + 1) return null;
  return { ends: found.ends, stores, gone: [...gone, ...found.gone] };
}
