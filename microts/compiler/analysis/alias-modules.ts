// Module-level constants that name a place: `const first = table.rows[0]!`.
//
// The binding of a local that is never assigned is a name of the place of its initialiser,
// as long as nothing replaces, removes or moves the place while the local is in use. For a
// module-level `const` the same holds with everything that runs after the initialiser as
// the time of use, since any function can run then. A constant this refutes is a value of
// its own, and the pairs of names of the analysis decide about the program, as for a local.

import type { HirExpr, HirProgram } from "../hir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { DefId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { WriteRecord } from "./alias-context.ts";
import type { PathSpace } from "./alias-path-space.ts";
import type { ClosureFacts } from "./closure-facts.ts";

/** A constant that names the place of its initialiser. */
export interface ModuleName {
  readonly def: DefId;
  /** The function that runs the initialiser. */
  readonly init: DefId;
  /** The statement that initialises it. */
  readonly span: Span;
  readonly place: HirExpr;
}

/** A constant that is a value of its own because of the write. */
export interface RefusedName {
  readonly name: ModuleName;
  readonly write: WriteRecord;
}

/** The constants with a place as their initialiser that no round before has refused. */
export function findModuleNames(program: HirProgram, paths: PathSpace, closures: ClosureFacts, refused: ReadonlyMap<DefId, RefusedName>): ReadonlyMap<DefId, ModuleName> {
  const out = new Map<DefId, ModuleName>();
  // The host reads the exports of the entry module in their own storage.
  const read = new Set(program.modules.get(program.entry.module).exports.values());
  for (const { init } of program.modules) {
    const fn = init === null ? null : program.defs.get(init);
    if (fn?.kind !== "fn") continue;
    for (const stmt of fn.body.stmts) {
      if (stmt.kind !== "globalInit" || refused.has(stmt.def) || read.has(stmt.def) || closures.staticGlobal(stmt.def) !== null) continue;
      const def = program.defs.get(stmt.def);
      if (def.kind !== "global" || def.mutable || def.ty !== stmt.value.ty || !isPresentObject(paths, stmt.value)) continue;
      if (isFixedPlace(program, stmt.value)) out.set(stmt.def, { def: stmt.def, init: fn.id, span: stmt.span, place: stmt.value });
    }
  }
  return out;
}

/** An object that can be absent is none: a name of an absent place stays absent when the place is filled. */
function isPresentObject({ types }: PathSpace, { ty }: HirExpr): boolean {
  let at = types.get(ty);
  while (at.kind === "newtype") at = types.get(types.newtype(at.def).base);
  const { kind } = at;
  return kind === "object" || kind === "union" || kind === "array" || kind === "fixed" || kind === "tuple";
}

/** A place below a module-level binding whose positions are constants: each evaluation leads to one slot. */
function isFixedPlace(program: HirProgram, expr: HirExpr): boolean {
  switch (expr.kind) {
    case "global":
      return program.defs.get(expr.def).kind === "global";
    case "field":
    case "tupleField":
      return isFixedPlace(program, expr.object);
    case "index":
      return expr.index.kind === "literal" && isFixedPlace(program, expr.object);
    case "narrow":
      return (expr.how === "some" || expr.how === "variant") && isFixedPlace(program, expr.value);
    case "coerce":
      return expr.how === "newtype-unwrap" && isFixedPlace(program, expr.value);
    default:
      // A new value, or a place that depends on what runs before.
      return false;
  }
}

/** The binding whose storage the place is in. */
export function baseOf(names: ReadonlyMap<DefId, ModuleName>, expr: HirExpr): DefId {
  switch (expr.kind) {
    case "global": {
      const name = names.get(expr.def);
      return name === undefined ? expr.def : baseOf(names, name.place);
    }
    case "field":
    case "tupleField":
    case "index":
      return baseOf(names, expr.object);
    case "narrow":
    case "coerce":
      return baseOf(names, expr.value);
    default:
      return bug(`a module-level constant names the place of a ${expr.kind}`);
  }
}

/**
 * Whether the write runs after the initialiser of the constant. The statements of a module
 * run once and in order, and a module runs after those before it in the program.
 */
export function runsAfter(program: HirProgram, { init, span }: ModuleName, writer: DefId, write: Span): boolean {
  if (writer === init) return write.start >= span.start;
  const def = program.defs.get(writer);
  const own = program.defs.get(init);
  return def.kind !== "fn" || own.kind !== "fn" || def.role !== "module-init" || def.module > own.module;
}
