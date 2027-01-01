// Constant folding and copy propagation.
//
// A temporary is an unnamed local that holds a value of its own and is assigned once, by
// its `let`. It is removed in one of two ways:
// - `let t = use(P)`: every use of `t` becomes a use of the place or constant P. All uses
//   are replaced or none, so no evaluation is added while the temporary stays.
// - `let t = R; x = use(t)`, where nothing else uses `t`: the statement becomes `x = R`.
//
// A moved read keeps its mode. It does not pass a write to the place or to an index
// inside it, a call, or an operation with an effect. A read that can trap stays on the
// same path and does not pass another trap.

import { unreachable } from "../support/assert.ts";
import { IdMap, type MirLocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirBlock, MirFn, MirProgram, MirStmt, Operand, Place } from "../mir/nodes.ts";
import { isAtom } from "../mir/place.ts";
import type { PlaceAccess } from "../mir/visit.ts";
import { forEachNestedBlock, forEachOperand, forEachOperandInPlace, forEachPlace, forEachStmt, mapOperands, mapPlaces, mapRvalues, rvalueOf } from "../mir/visit.ts";
import { foldRvalue } from "./simplify-fold.ts";
import { forEachWithin, indicesOf, isReactive, rootLocal, StorageModel, wholeLocal } from "./simplify-storage.ts";

type Let = Extract<MirStmt, { readonly kind: "let" }>;
type PlaceOperand = Exclude<Operand, { readonly kind: "const" }>;

/** Returns whether the body changed. Declarations of removed locals stay in `fn.locals`. */
export function forwardTemporaries(program: MirProgram, fn: MirFn, body: MirBlock, types: TypeInterner): boolean {
  const forwarder = new Forwarder(program, fn, body, types);
  forwarder.block(body);
  return forwarder.changed;
}

class Forwarder {
  changed = false;
  private readonly storage: StorageModel;
  /** The places rooted at each local. A count is final when the `let` of its local is visited. */
  private readonly uses = new IdMap<MirLocalId, number>();

  constructor(
    program: MirProgram,
    private readonly fn: MirFn,
    body: MirBlock,
    private readonly types: TypeInterner,
  ) {
    this.storage = new StorageModel(program, fn, body, types);
    forEachStmt(body, (stmt) =>
      forEachPlace(stmt, fn, (place) => {
        const local = rootLocal(place);
        if (local !== null) this.uses.set(local, this.usesOf(local) + 1);
      }),
    );
  }

  private usesOf(local: MirLocalId): number {
    return this.uses.tryGet(local) ?? 0;
  }

  /** A statement is visited before its nested blocks: what it gives up is substituted in them first. */
  block(block: MirBlock): void {
    const { stmts } = block;
    block.stmts = stmts.filter((stmt, at) => {
      this.fold(stmt);
      if (stmt.kind === "let" && this.isTemporary(stmt.local) && this.forward(stmt, stmts, at)) {
        this.changed = true;
        return false;
      }
      forEachNestedBlock(stmt, (nested) => this.block(nested));
      return true;
    });
  }

  private fold(stmt: MirStmt): void {
    mapRvalues(stmt, (value) => {
      const folded = foldRvalue(this.types, value);
      if (folded === null) return value;
      this.changed = true;
      return { kind: "use", value: folded };
    });
  }

  private isTemporary(local: MirLocalId): boolean {
    const { name, binding, mutable } = this.fn.locals.get(local);
    return name === "" && binding === "value" && !mutable;
  }

  /** Whether every use of the local is gone, so its `let` can be removed. */
  private forward(stmt: Let, stmts: readonly MirStmt[], at: number): boolean {
    // A temporary that nothing uses is the business of the removal of dead locals.
    if (stmt.value === null || this.usesOf(stmt.local) === 0) return false;
    if (stmt.value.kind === "use") {
      const { value } = stmt.value;
      const done = value.kind === "const" ? this.replaceByConst(stmt.local, value, stmts, at) : this.replaceByPlace(stmt.local, value, stmts, at);
      if (done) return true;
    }
    return this.mergeIntoNext(stmt, stmts[at + 1]);
  }

  // `let t = R; x = use(t)` → `x = R`

  private mergeIntoNext(stmt: Let, next: MirStmt | undefined): boolean {
    if (stmt.value === null || next === undefined || this.usesOf(stmt.local) !== 1) return false;
    if (next.kind !== "let" && next.kind !== "assign" && next.kind !== "eval") return false;
    if (next.value?.kind !== "use" || next.value.value.kind === "const") return false;
    const { kind, place } = next.value.value;
    if (wholeLocal(place) !== stmt.local || kind === "borrow" || kind === "borrowMut") return false;
    // The new statement evaluates the indices of the target before R.
    if (next.kind === "assign" && this.storage.conflicts(stmt, indicesOf(next.place))) return false;
    next.value = stmt.value;
    return true;
  }

  // `let t = use(constant)`

  private replaceByConst(local: MirLocalId, value: Operand, stmts: readonly MirStmt[], at: number): boolean {
    const isUse = (operand: Operand) =>
      (operand.kind === "read" || operand.kind === "copy" || operand.kind === "move") && wholeLocal(operand.place) === local;
    const users: MirStmt[] = [];
    let left = this.usesOf(local);
    for (let i = at + 1; left > 0; i++) {
      const stmt = stmts[i];
      // A place is needed where a part of the local is read, or a reference to it is made.
      if (stmt === undefined) return false;
      const before = left;
      forEachWithin(stmt, (inner) => forEachOperand(inner, (operand) => void (left -= isUse(operand) ? 1 : 0)));
      if (left < before) users.push(stmt);
    }
    for (const user of users) forEachWithin(user, (stmt) => mapOperands(stmt, (operand) => (isUse(operand) ? value : operand)));
    return true;
  }

  // `let t = use(place)`

  private replaceByPlace(local: MirLocalId, source: PlaceOperand, stmts: readonly MirStmt[], at: number): boolean {
    const { storage } = this;
    const { kind, place: from } = source;
    if (kind === "borrow" || kind === "borrowMut") return false;
    const total = this.usesOf(local);
    const traps = storage.mayTrap(from);
    if (isReactive(from) || ((kind === "move" || traps) && total !== 1)) return false;
    const read = [from, ...indicesOf(from)];
    const users: MirStmt[] = [];
    let left = total;
    for (let i = at + 1; left > 0; i++) {
      const stmt = stmts[i];
      if (stmt === undefined) return false;
      const { head, nested, fits } = this.usesWithin(stmt, local, source);
      if (!fits) return false;
      left -= head + nested;
      if (head > 0 && storage.conflicts(stmt, read)) return false;
      if (traps && !(head > 0 ? this.onlyTrapIs(stmt, local) : this.isTrapFree(stmt))) return false;
      const readOnce = nested === 0 && !holdsOperand(stmt);
      if (!(left === 0 && readOnce) && storage.disturbs(stmt, read)) return false;
      if (head + nested > 0) users.push(stmt);
    }
    const substitute = (place: Place): Place =>
      rootLocal(place) === local ? { base: from.base, proj: [...from.proj, ...place.proj], ty: place.ty } : place;
    for (const user of users) forEachWithin(user, (stmt) => mapPlaces(stmt, this.fn, substitute));
    return true;
  }

  /** The uses of a local in a statement and in its nested blocks, and whether the source can take the place of each. */
  private usesWithin(stmt: MirStmt, local: MirLocalId, source: PlaceOperand): { readonly head: number; readonly nested: number; readonly fits: boolean } {
    let head = 0;
    let nested = 0;
    let fits = true;
    const sourceIsAtom = source.kind !== "move" && isAtom(source);
    forEachWithin(stmt, (inner) => {
      // A reference made here would name the source, which may be written while it lives.
      const keepsReference = inner.kind === "let" && this.fn.locals.get(inner.local).binding !== "value";
      forEachPlace(inner, this.fn, (place, access) => {
        forEachOperandInPlace(place, (operand) => {
          if (operand.kind !== "const" && rootLocal(operand.place) === local) fits &&= sourceIsAtom;
        });
        if (rootLocal(place) !== local) return;
        if (inner === stmt) head++;
        else nested++;
        fits &&= source.kind === "move" ? access === "move" && place.proj.length === 0 : acceptsCopy(access, keepsReference);
      });
    });
    return { head, nested, fits };
  }

  /** No other place of the statement can trap, and it runs its operands once. */
  private onlyTrapIs(stmt: MirStmt, local: MirLocalId): boolean {
    let only = true;
    forEachPlace(stmt, this.fn, (place) => {
      only &&= rootLocal(place) === local || !this.storage.mayTrap(place);
    });
    return only;
  }

  /** The statement ends normally and has no effect: a trap after it is the same as one before it. */
  private isTrapFree(stmt: MirStmt): boolean {
    const value = rvalueOf(stmt);
    return stmt.kind === "let" && (value === null || this.storage.isDiscardable(value));
  }
}

/** Whether a read of a copied local can be one of the place the copy is from. */
function acceptsCopy(access: PlaceAccess, keepsReference: boolean): boolean {
  switch (access) {
    case "read":
      return true;
    case "borrow":
      return !keepsReference;
    case "bind":
    case "move":
    case "write":
    case "readWrite":
    case "borrowMut":
      return false;
    default:
      return unreachable(access, "place access");
  }
}

/** The statement uses its operand while its nested blocks run. */
function holdsOperand(stmt: MirStmt): boolean {
  switch (stmt.kind) {
    case "match":
    case "forEach":
    case "sortBy":
      return true;
    case "let":
    case "assign":
    case "eval":
    case "if":
    case "unwrap":
    case "loop":
    case "forRange":
    case "block":
    case "break":
    case "continue":
    case "return":
    case "trap":
      return false;
    default:
      return unreachable(stmt, "statement");
  }
}
