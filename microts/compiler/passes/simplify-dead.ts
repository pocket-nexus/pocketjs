// Removal of what is not executed and of what is executed for nothing. In the phase "owned"
// a use that moves or borrows goes like any other. It can have been the reason of a copy,
// which the caller then brings up to date: see simplify.ts.

import { unreachable } from "../support/assert.ts";
import { BitSet } from "../support/bitset.ts";
import { IdMap, type LabelId, type MirLocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirBlock, MirFn, MirProgram, MirStmt, Rvalue } from "../mir/nodes.ts";
import { noteLeft } from "../mir/notes.ts";
import { definiteInit } from "../mir/verify.ts";
import { forEachNestedBlock, forEachPlace, forEachStmt, lateBindingOf, rewriteBlock } from "../mir/visit.ts";
import { rootLocal, StorageModel, wholeLocal } from "./simplify-storage.ts";

/**
 * Replaces an `if` on a constant by the branch that runs and a block no `break` leaves by
 * its statements, and deletes the statements control cannot reach. Returns whether the
 * body changed.
 */
export function straighten(fn: MirFn, body: MirBlock): boolean {
  const left = new Set<LabelId>();
  forEachStmt(body, (stmt) => {
    if (stmt.kind === "break") left.add(stmt.label);
  });
  let changed = false;
  const inline = (block: MirBlock | null): readonly MirStmt[] => {
    changed = true;
    return block?.stmts ?? [];
  };
  rewriteBlock(body, (stmt) => {
    if (stmt.kind === "block" && (stmt.label === null || !left.has(stmt.label))) return inline(stmt.body);
    if (stmt.kind !== "if" || stmt.cond.kind !== "const" || stmt.cond.value.kind !== "bool") return stmt;
    return inline(stmt.cond.value.value ? stmt.then : stmt.else);
  });
  return removeUnreachable(fn, body) || changed;
}

function removeUnreachable(fn: MirFn, body: MirBlock): boolean {
  const { before } = definiteInit(fn);
  let changed = false;
  const visit = (block: MirBlock) => {
    const reached = block.stmts.filter((stmt) => before.has(stmt));
    changed ||= reached.length < block.stmts.length;
    block.stmts = reached;
    for (const stmt of reached) forEachNestedBlock(stmt, visit);
  };
  visit(body);
  return changed;
}

/**
 * Deletes the declaration of every local that nothing reads, with the assignments to it,
 * and every evaluation without an effect whose result is dropped. An evaluation with an
 * effect stays as a statement of its own. Returns whether the body changed.
 */
export function removeDead(program: MirProgram, fn: MirFn, body: MirBlock, types: TypeInterner): boolean {
  const remover = new DeadRemover(program, fn, body, types);
  remover.block(body);
  return remover.changed;
}

class DeadRemover {
  changed = false;
  private readonly storage: StorageModel;
  /** The locals a `let` declares. The result of a sort is read by the sort, other locals are part of their statement. */
  private readonly candidates: BitSet<MirLocalId>;
  private readonly reads = new IdMap<MirLocalId, number>();
  /** Assignments to a whole value local, and bindings of a reference local. Any other assignment to a reference local writes its referent and counts as a read. */
  private readonly stores = new IdMap<MirLocalId, number>();

  constructor(
    program: MirProgram,
    private readonly fn: MirFn,
    body: MirBlock,
    types: TypeInterner,
  ) {
    this.storage = new StorageModel(program, fn, body, types);
    this.candidates = new BitSet(fn.locals.length);
    forEachStmt(body, (stmt) => {
      if (stmt.kind === "let") this.candidates.set(stmt.local);
      this.count(stmt, 1);
    });
  }

  /** Backwards, so the uses in a deleted statement are gone when the declarations before it are visited. */
  block(block: MirBlock): void {
    const kept: MirStmt[] = [];
    for (const stmt of block.stmts.toReversed()) {
      const nested: MirBlock[] = [];
      forEachNestedBlock(stmt, (inner) => nested.push(inner));
      for (const inner of nested.toReversed()) this.block(inner);
      const left = this.stmt(stmt);
      kept.push(...left.toReversed());
      if (left[0] === stmt) continue;
      this.changed = true;
      this.count(stmt, -1);
      for (const each of left) this.count(each, 1);
    }
    block.stmts = kept.reverse();
  }

  /** What takes the place of the statement: itself, or what is left of it. */
  private stmt(stmt: MirStmt): readonly MirStmt[] {
    switch (stmt.kind) {
      case "let": {
        if (this.isRead(stmt.local) || amount(this.stores, stmt.local) > 0) return [stmt];
        return stmt.value === null ? [] : this.withoutTarget(stmt, stmt.value);
      }
      case "assign": {
        const local = wholeLocal(stmt.place);
        const isStore = lateBindingOf(stmt) !== null || (local !== null && this.fn.locals.get(local).binding === "value");
        const dead = local !== null && isStore && !this.isRead(local);
        return dead ? this.withoutTarget(stmt, stmt.value) : [stmt];
      }
      case "eval":
        return this.withoutTarget(stmt, stmt.value);
      case "if":
      case "match":
      case "unwrap":
      case "loop":
      case "forRange":
      case "forEach":
      case "sortBy":
      case "block":
      case "break":
      case "continue":
      case "return":
      case "trap":
        return [stmt];
      case "note":
        return noteLeft();
      default:
        return unreachable(stmt, "statement");
    }
  }

  /** What is left of a statement whose result is not used. */
  private withoutTarget(stmt: MirStmt, value: Rvalue): readonly MirStmt[] {
    if (this.storage.isDiscardable(value)) return [];
    // A reference is made only for a local, so a trap in its place needs the declaration.
    if (value.kind === "ref") return [stmt];
    // Nothing is built, and the parts that are read for an effect stay.
    if (value.kind === "aggregate" || value.kind === "array") {
      const parts = value.kind === "array" ? value.items : value.fields.map((field) => field.value);
      return parts.flatMap((part) => (part.kind === "const" || this.storage.isPlainRead(part.place) ? [] : [{ kind: "eval", value: { kind: "use", value: part }, span: stmt.span }]));
    }
    return [stmt.kind === "eval" ? stmt : { kind: "eval", value, span: stmt.span }];
  }

  private isRead(local: MirLocalId): boolean {
    return !this.candidates.has(local) || amount(this.reads, local) > 0;
  }

  /** Adds the uses in a statement, without its nested blocks, to the counts or takes them away. */
  private count(stmt: MirStmt, by: 1 | -1): void {
    forEachPlace(stmt, this.fn, (place, access) => {
      const local = rootLocal(place);
      if (local === null) return;
      const isStore = access === "name" || (access === "write" && place.proj.length === 0 && this.fn.locals.get(local).binding === "value");
      const counts = isStore ? this.stores : this.reads;
      counts.set(local, amount(counts, local) + by);
    });
  }
}

function amount(counts: IdMap<MirLocalId, number>, local: MirLocalId): number {
  return counts.tryGet(local) ?? 0;
}
