/**
 * The view lowering, for programs without views: it checks that the program has no
 * handler, no reaction that keeps a view up to date and no storage for nodes or rows,
 * and advances the phase.
 */

import type { CellDef, MirProgram, ReactionDef } from "../mir/nodes.ts";
import { advancePhase, expectPhase, unsupported } from "./lower-tasks.ts";
import type { PassContext } from "./pass-context.ts";
import { unreachable } from "../support/assert.ts";

const PASS = "lower-view";

export function lowerView(program: MirProgram, _context: PassContext): void {
  expectPhase(program, "tasks-lowered", PASS);
  for (const { name } of program.handlers) unsupported(PASS, `the handler "${name}"`);
  for (const reaction of program.reactions) {
    if (updatesView(reaction)) unsupported(PASS, `the ${reaction.role} reaction "${reaction.name}"`);
  }
  for (const cell of program.cells) {
    if (belongsToView(cell)) unsupported(PASS, `the ${cell.kind.kind} cell "${cell.name}"`);
  }
  advancePhase(program, "view-lowered", PASS);
}

function updatesView({ role }: ReactionDef): boolean {
  switch (role) {
    case "render":
    case "region":
      return true;
    case "memo":
    case "effect":
      return false;
    default:
      return unreachable(role, "reaction role");
  }
}

function belongsToView({ kind }: CellDef): boolean {
  switch (kind.kind) {
    case "node":
    case "rowItem":
      return true;
    case "signal":
    case "ref":
    case "reactive":
    case "memo":
    case "computed":
    case "plain":
    case "prop":
    case "link":
    case "reactionState":
      return false;
    default:
      return unreachable(kind, "cell kind");
  }
}
