// Random walks through a body: what the results of a dataflow problem are compared to.

import type { LabelId } from "../../../microts/compiler/support/ids.ts";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import type { MirBlock, MirStmt } from "../../../microts/compiler/mir/nodes.ts";

/** How a block ends when it does not go on to the statement after it. */
type Leaving = { readonly kind: "break" | "continue"; readonly label: LabelId } | { readonly kind: "leave" } | null;

/** The statements in the order control reaches them. Conditions are chosen at random, and a loop runs up to three times. */
export function walk(body: MirBlock, below: (n: number) => number, limit = 400): readonly MirStmt[] {
  const trace: MirStmt[] = [];

  const block = ({ stmts }: MirBlock): Leaving => {
    for (const each of stmts) {
      const leaving = stmt(each);
      if (leaving !== null) return leaving;
    }
    return null;
  };

  const loop = (of: MirBlock, label: LabelId | null, endless: boolean): Leaving => {
    for (let turns = below(4); endless || turns > 0; turns--) {
      if (trace.length > limit) return { kind: "leave" };
      const leaving = block(of);
      if (leaving === null) continue;
      if (leaving.kind === "leave" || leaving.label !== label) return leaving;
      if (leaving.kind === "break") return null;
    }
    return null;
  };

  const stmt = (at: MirStmt): Leaving => {
    trace.push(at);
    switch (at.kind) {
      case "let":
      case "assign":
      case "eval":
      case "unwrap":
      case "note":
        return null;
      case "return":
      case "trap":
        return { kind: "leave" };
      case "break":
      case "continue":
        return { kind: at.kind, label: at.label };
      case "if":
        return below(2) === 0 ? block(at.then) : at.else === null ? null : block(at.else);
      case "match": {
        const arm = at.arms[below(at.arms.length + (at.exhaustive ? 0 : 1))];
        return arm === undefined ? null : block(arm.body);
      }
      case "block": {
        const leaving = block(at.body);
        return leaving?.kind === "break" && leaving.label === at.label ? null : leaving;
      }
      case "loop":
        return loop(at.body, at.label, true);
      case "forRange":
      case "forEach":
        return loop(at.body, at.label, false);
      case "sortBy":
        return loop(at.body, null, false);
      default:
        return unreachable(at, "statement");
    }
  };

  block(body);
  return trace;
}
