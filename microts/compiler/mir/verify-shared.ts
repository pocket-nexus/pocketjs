// A pass changes statements, blocks, arms, locals and capability lists in place. One of
// these objects at two positions makes a change at the first a change at the second, so
// each occurs once in the program. Places, operands and rvalues are replaced, never
// changed, and may be shared.

import type { MirBlock, MirFn, MirStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachNestedBlock } from "./walk.ts";

/** Nothing else can walk the bodies when this reports: a block may contain itself. */
export function checkShared(cx: VerifyContext): void {
  const seen = new Set<object>();
  const once = (node: object, what: string, fn: MirFn, stmt: MirStmt | null = null): boolean => {
    if (seen.has(node)) {
      // The head of a statement is not printed here: it may have no end.
      cx.report("shared-node", `${what} is at a second position of the program${stmt === null ? "" : ` (a "${stmt.kind}")`}`, fn);
      return false;
    }
    seen.add(node);
    return true;
  };
  for (const fn of cx.program.fns) {
    if (!once(fn, "a function", fn)) continue;
    once(fn.params, "a parameter list", fn);
    if (once(fn.caps, "a capability list", fn)) for (const use of fn.caps) once(use, "an entry of a capability list", fn);
    if (once(fn.locals, "a table of locals", fn)) for (const local of fn.locals) once(local, `the local "${local.name}"`, fn);

    // An explicit stack: the depth of a damaged body has no bound.
    const open: MirBlock[] = fn.body === null ? [] : [fn.body];
    for (let block = open.pop(); block !== undefined; block = open.pop()) {
      if (!once(block, "a block", fn) || !once(block.stmts, "a list of statements", fn)) continue;
      for (const stmt of block.stmts) {
        if (!once(stmt, "a statement", fn, stmt)) continue;
        if (stmt.kind === "match") for (const arm of stmt.arms) once(arm, "an arm of a match", fn);
        forEachNestedBlock(stmt, (nested) => open.push(nested));
      }
    }
  }
}
