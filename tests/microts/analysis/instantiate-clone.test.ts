// The structural copy, on the samples that together contain every node kind. The checks
// read nodes by the shape of their values, so a part the copy forgets is a difference.

import { expect, test } from "bun:test";
import { monomorphise } from "../../../microts/compiler/analysis/instantiate.ts";
import { type HirCallee, HirCloner } from "../../../microts/compiler/hir/clone.ts";
import { exprKinds, stmtKinds } from "../../../microts/compiler/hir/kinds.ts";
import type { HirFnDef } from "../../../microts/compiler/hir/nodes.ts";
import { printDef } from "../../../microts/compiler/hir/print.ts";
import { walkFn } from "../../../microts/compiler/hir/visit.ts";
import { Diagnostics } from "../../../microts/compiler/support/diag.ts";
import { type AnyId, type DefId, type ExprId, idOf, type LocalId, type TyId } from "../../../microts/compiler/support/ids.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { isExpr, isRecord, nestedExprs } from "../hir/reflect.ts";
import { allSamples, validSamples } from "../hir/samples.ts";
import { checkResult, Result } from "./instantiate-kit.ts";

const OFFSET = 10_000;

/** Moves the ids of locals, definitions and expressions. */
class Renumber extends HirCloner {
  private count = OFFSET;

  constructor(types: TypeInterner) {
    super(types);
  }

  copy(def: HirFnDef): HirFnDef {
    return this.fn(def, { id: move(def.id), parent: def.parent === null ? null : move(def.parent), typeParams: def.typeParams.map(move), exported: def.exported });
  }

  protected override ty(id: TyId): TyId {
    return id;
  }
  protected override local(id: LocalId): LocalId {
    return move(id);
  }
  protected override global(id: DefId): DefId {
    return move(id);
  }
  protected override callee(def: DefId, typeArgs: readonly TyId[]): HirCallee {
    return { def: move(def), typeArgs };
  }
  protected override nextId(): ExprId {
    return idOf<ExprId>(this.count++);
  }
}

function move<I extends AnyId>(id: I): I {
  return idOf<I>(id + OFFSET);
}

/** The value with the ids of `Renumber` moved back and without the ids of expressions. */
function restored(value: unknown, key = "", owner: unknown = null): unknown {
  if (typeof value === "number") {
    const isEnum = isRecord(owner) && owner["kind"] === "enumLit";
    const moved = key === "local" || key === "binder" || key === "component" || key === "parent" || (key === "def" && !isEnum);
    return moved ? value - OFFSET : value;
  }
  if (Array.isArray(value)) return value.map((item) => restored(item, key === "typeParams" ? "def" : ""));
  if (!isRecord(value)) return value;
  const skipped = isExpr(value) ? "id" : "";
  return Object.fromEntries(Object.entries(value).flatMap(([name, part]) => (name === skipped ? [] : [[name, restored(part, name === "id" ? "def" : name, value)]])));
}

/** The value without the ids of expressions. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (!isRecord(value)) return value;
  const skipped = isExpr(value) ? "id" : "";
  return Object.fromEntries(Object.entries(value).flatMap(([name, part]) => (name === skipped ? [] : [[name, plain(part)]])));
}

test("a copy differs from its source in the ids and in nothing else", () => {
  const kinds = new Set<string>();
  for (const { program, types } of allSamples()) {
    const cloner = new Renumber(types);
    for (const def of program.defs) {
      if (def.kind !== "fn") continue;
      const copy = cloner.copy(def);
      expect(restored(copy)).toEqual(plain(def));
      const ids = nestedExprs(copy).map((expr) => expr.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every((id) => id >= OFFSET)).toBe(true);
      walkFn(copy, { enterExpr: (expr) => void kinds.add(expr.kind), enterStmt: (stmt) => void kinds.add(stmt.kind) });
    }
  }
  expect([...exprKinds, ...stmtKinds].filter((kind) => !kinds.has(kind))).toEqual([]);
});

/** Numbers differ between the two programs. */
function withoutIds(text: string): string {
  return text.replaceAll(/[#@]\d+/g, "");
}

for (const sample of validSamples()) {
  test(`${sample.name}: a function that is not generic keeps its text`, () => {
    const diagnostics = new Diagnostics();
    const mono = monomorphise(sample.program, sample.types, diagnostics);
    expect(diagnostics.all()).toEqual([]);
    checkResult(new Result(sample, mono, []));
    let compared = 0;
    for (const [id, { def }] of mono.origins.entries()) {
      const source = sample.program.defs.get(def);
      if (source.kind === "fn" && mono.origins.get(id).typeArgs.length > 0) continue;
      const before = printDef(sample.program, sample.types, def, { types: "all" });
      const after = printDef(mono.program, sample.types, id, { types: "all" });
      // The type arguments of the two generic functions and the one intrinsic that have some.
      expect(withoutIds(after)).toBe(withoutIds(before).replaceAll(/\b(last|nth|arr\.filter)<[^>]*>/g, "$1"));
      compared++;
    }
    expect(compared).toBeGreaterThan(0);
  });
}
