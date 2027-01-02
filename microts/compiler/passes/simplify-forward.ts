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
// same path and does not pass another trap. In the phase "owned" a read through an exclusive
// reference lengthens the use of the reference, so it does not pass another use of what the
// reference borrows.

import { unreachable } from "../support/assert.ts";
import { BitSet } from "../support/bitset.ts";
import { IdMap, type MirLocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirBlock, MirFn, MirProgram, MirStmt, Operand, Place } from "../mir/nodes.ts";
import { noteLeft } from "../mir/notes.ts";
import { isAtom } from "../mir/place.ts";
import type { PlaceAccess } from "../mir/visit.ts";
import { forEachDeclaredLocal, forEachNestedBlock, forEachOperand, forEachOperandInPlace, forEachPlace, forEachStmt, lateBindingOf, mapOperands, mapPlaces, mapRvalues, rvalueOf } from "../mir/visit.ts";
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
  /** The references that keep an exclusive one in use: the exclusive ones and what is made from them. */
  private readonly exclusive: BitSet<MirLocalId>;

  constructor(
    private readonly program: MirProgram,
    private readonly fn: MirFn,
    body: MirBlock,
    private readonly types: TypeInterner,
  ) {
    this.storage = new StorageModel(program, fn, body, types);
    this.exclusive = new BitSet(fn.locals.length);
    for (const param of fn.params) if (fn.locals.get(param).binding === "mut") this.exclusive.set(param);
    forEachStmt(body, (stmt) => {
      // A reference is declared before the ones that are made from it.
      this.noteExclusive(stmt);
      forEachPlace(stmt, fn, (place) => {
        const local = rootLocal(place);
        if (local !== null) this.uses.set(local, this.usesOf(local) + 1);
      });
    });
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
    const exclusive = this.program.phase === "owned" ? read.filter((place) => this.isExclusive(place)) : [];
    const users: MirStmt[] = [];
    let left = total;
    for (let i = at + 1; left > 0; i++) {
      const stmt = stmts[i];
      if (stmt === undefined) return false;
      const { head, nested, fits } = this.usesWithin(stmt, local, source);
      if (!fits) return false;
      left -= head + nested;
      if (head > 0 && storage.conflicts(stmt, read)) return false;
      if (exclusive.length > 0 && this.usesBeside(stmt, exclusive)) return false;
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

  private isExclusive(place: Place): boolean {
    const local = rootLocal(place);
    return local !== null && this.exclusive.has(local);
  }

  /** A shared reference made from an exclusive one keeps that one in use. */
  private noteExclusive(stmt: MirStmt): void {
    const made: MirLocalId[] = [];
    forEachDeclaredLocal(stmt, (local) => void (this.fn.locals.get(local).binding !== "value" && made.push(local)));
    const bound = lateBindingOf(stmt);
    if (bound !== null) made.push(bound.local);
    if (made.length === 0) return;
    let derived = stmt.kind === "sortBy";
    forEachPlace(stmt, this.fn, (place) => void (derived ||= this.isExclusive(place)));
    for (const local of made) if (derived || this.fn.locals.get(local).binding === "mut") this.exclusive.set(local);
  }

  /** The statement or one inside it uses what one of the references borrows, and not through that reference. */
  private usesBeside(stmt: MirStmt, references: readonly Place[]): boolean {
    let found = false;
    forEachWithin(stmt, (inner) =>
      forEachPlace(inner, this.fn, (place) => {
        found ||= references.some((reference) => rootLocal(reference) !== rootLocal(place) && this.storage.mayShare(place, reference));
      }),
    );
    return found;
  }

  /** The uses of a local in a statement and in its nested blocks, and whether the source can take the place of each. */
  private usesWithin(stmt: MirStmt, local: MirLocalId, source: PlaceOperand): { readonly head: number; readonly nested: number; readonly fits: boolean } {
    let head = 0;
    let nested = 0;
    let fits = true;
    const sourceIsAtom = source.kind !== "move" && isAtom(source);
    forEachWithin(stmt, (inner) => {
      // A reference made here would name the source, which may be written while it lives.
      const keepsReference = lateBindingOf(inner) !== null || this.declaresReference(inner);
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

  /** The statement makes a reference that is in use after it. Those of a match and a loop end with it. */
  private declaresReference(stmt: MirStmt): boolean {
    const isReference = (local: MirLocalId) => this.fn.locals.get(local).binding !== "value";
    if (stmt.kind === "unwrap") return stmt.binds.some(({ local }) => isReference(local));
    return stmt.kind === "let" && isReference(stmt.local);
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
    case "name":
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
    case "note":
      return noteLeft();
    default:
      return unreachable(stmt, "statement");
  }
}
