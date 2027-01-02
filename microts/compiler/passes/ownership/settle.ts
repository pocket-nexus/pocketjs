/**
 * Brings the copies of owned bodies up to date after another pass has deleted code. With
 * its last reader gone a source can give its value away, and the copy becomes a move. A
 * copy that is still needed can have another reason than before.
 */

import { op, rv } from "../../mir/construct.ts";
import type { MirFn, MirProgram, MirStmt, Operand } from "../../mir/nodes.ts";
import { forEachStmt } from "../../mir/visit.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { type Body, bodyOf, OwnershipContext } from "./context.ts";
import { markMutable } from "./edit.ts";
import { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { unwrapPayloads } from "./payload.ts";
import { Reasons } from "./reasons.ts";
import { returnedParts } from "./returns.ts";

/** Returns the functions in which a copy has become a move: what had to stay for the copy can go now. */
export function settleCopies(program: MirProgram, types: TypeInterner, changed: readonly MirFn[]): readonly MirFn[] {
  const bodies = changed.flatMap((fn) => bodyOf(fn) ?? []).filter((body) => copiesIn(body).length > 0);
  if (bodies.length === 0) return [];
  const cx = new OwnershipContext(program, types);
  const effects = new CallEffects(cx);
  for (const fn of program.fns) effects.add(fn);
  return bodies.filter((body) => settle(cx, body, effects)).map(({ fn }) => fn);
}

interface Copy {
  readonly stmt: Extract<MirStmt, { readonly kind: "let" | "assign" | "eval" }>;
  readonly source: Exclude<Operand, { readonly kind: "const" }>;
}

/** A copy for an overlap is needed as long as the call it is made for is there, which no pass deletes. */
function copiesIn({ block }: Body): readonly Copy[] {
  const found: Copy[] = [];
  forEachStmt(block, (stmt) => {
    if ((stmt.kind !== "let" && stmt.kind !== "assign" && stmt.kind !== "eval") || stmt.value?.kind !== "clone") return;
    const { value: source, reason } = stmt.value;
    if (source.kind !== "const" && reason !== "call-overlap") found.push({ stmt, source });
  });
  return found;
}

/**
 * A value that leaves its place where it was copied adds no use of any place and keeps no
 * reference alive, so each answer holds whatever becomes of the other copies.
 */
function settle(cx: OwnershipContext, body: Body, effects: CallEffects): boolean {
  const copies = copiesIn(body);
  const flow = new Flow(cx, body, effects, returnedParts(cx, body));
  const given = copies.flatMap(({ stmt, source }) => {
    const giving = flow.give(source.place, { kind: "after", stmt });
    return giving === null ? [] : [{ stmt, giving }];
  });
  for (const { stmt, giving: { how, place } } of given) stmt.value = how === "move" ? rv.use(op.move(place)) : rv.take(place);
  const reasons = new Reasons(given.length === 0 ? flow : new Flow(cx, body, effects, returnedParts(cx, body)));
  for (const { stmt, source } of copies) if (stmt.value?.kind === "clone") stmt.value = rv.clone(source, reasons.of(stmt, source.place, []));
  if (given.length === 0) return false;
  // A payload a pattern has lent comes out of the value itself, and a local a value is taken out of gets another one.
  unwrapPayloads(cx, body);
  markMutable(body.fn);
  return true;
}
