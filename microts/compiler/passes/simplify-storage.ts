// What a statement does to storage, for the rewrites that delete an evaluation or move
// it past other statements. Every answer is conservative: a rewrite happens only when
// these functions rule out that it can be observed.

import { BitSet } from "../support/bitset.ts";
import type { MirLocalId } from "../support/ids.ts";
import type { MirBlock, MirFn, MirProgram, MirStmt, Operand, Place, Rvalue } from "../mir/nodes.ts";
import { placesOverlap, placeType, type PlaceEnv } from "../mir/place.ts";
import { rtOpInfo } from "../mir/rtops.ts";
import { implicitWrites } from "../mir/verify-args.ts";
import { forEachOperandInPlace, forEachPlace, forEachStmt, rvalueOf } from "../mir/visit.ts";
import { unreachable } from "../support/assert.ts";

/** Every statement of `stmt`: itself and those of its nested blocks. */
export function forEachWithin(stmt: MirStmt, visit: (stmt: MirStmt) => void): void {
  forEachStmt({ stmts: [stmt] }, visit);
}

/** The local a place starts from; null for state and statics. */
export function rootLocal({ base }: Place): MirLocalId | null {
  return base.kind === "local" ? base.local : null;
}

/** The local whose whole value the place is. */
export function wholeLocal(place: Place): MirLocalId | null {
  return place.proj.length === 0 ? rootLocal(place) : null;
}

/** The locals that select an element or an instance inside a place. */
export function indicesOf(place: Place): readonly Place[] {
  const found: Place[] = [];
  forEachOperandInPlace(place, (operand) => {
    if (operand.kind !== "const") found.push(operand.place);
  });
  return found;
}

/** An access to the cell that does more than read or write its storage: it tracks, refreshes or notifies. */
export function isReactive({ base }: Place): boolean {
  return base.kind === "cell" && base.access !== "raw";
}

/** The storage one function can reach, and how its statements use it. */
export class StorageModel {
  /** The value locals a reference may point into. */
  private readonly lent: BitSet<MirLocalId>;
  private readonly env: PlaceEnv;

  constructor(
    private readonly program: MirProgram,
    private readonly fn: MirFn,
    body: MirBlock,
    types: PlaceEnv["interner"],
  ) {
    this.env = { interner: types, tables: program, locals: fn.locals };
    this.lent = new BitSet(fn.locals.length);
    const lend = (place: Place) => {
      const local = rootLocal(place);
      if (local !== null) this.lent.set(local);
    };
    forEachStmt(body, (stmt) => {
      forEachPlace(stmt, fn, (place, access) => {
        if (access === "borrow" || access === "borrowMut") lend(place);
      });
      if (stmt.kind === "forEach" && stmt.source.kind !== "const" && fn.locals.get(stmt.item).binding !== "value") lend(stmt.source.place);
    });
  }

  /** The place is reached through a capability, a cell or a reference: a callee can change it. */
  isIndirect(place: Place): boolean {
    const { base } = place;
    return base.kind === "cap" || base.kind === "cell" || (base.kind === "local" && this.isReference(base.local));
  }

  private isReference(local: MirLocalId): boolean {
    return this.fn.locals.get(local).binding !== "value";
  }

  /** Whether a use of one place can be a use of the other. Nothing writes a static, so sharing one does not count. */
  mayShare(a: Place, b: Place): boolean {
    return this.mayAlias(a, b);
  }

  /** Whether a write to `written` can change what a read of `read` yields. */
  private mayAlias(written: Place, read: Place): boolean {
    const a = rootLocal(written);
    const b = rootLocal(read);
    if (read.base.kind === "static") return false;
    // A reference that is never assigned names one place, so its paths compare like those of a value.
    if (a !== null && a === b) return (this.isReference(a) && this.fn.locals.get(a).mutable) || placesOverlap(written, read);
    const throughA = a !== null && this.isReference(a);
    const throughB = b !== null && this.isReference(b);
    if (!throughA && !throughB) return placesOverlap(written, read);
    // One of the two names a place that is not known here. It is not in a local no reference was made to.
    if (throughA && throughB) return true;
    const other = throughA ? b : a;
    return other === null || this.lent.has(other);
  }

  /**
   * The places a statement writes, without its nested blocks. A `move` leaves its place
   * without a value, and so may a binding by value.
   */
  private writes(stmt: MirStmt, visit: (place: Place, stored: boolean) => void): void {
    forEachPlace(stmt, this.fn, (place, access) => {
      switch (access) {
        case "read":
        case "borrow":
          return;
        case "write":
        // What is read below a reference local is another place afterwards.
        case "name":
          return visit(place, true);
        case "bind":
        case "move":
        case "readWrite":
        case "borrowMut":
          return visit(place, false);
        default:
          return unreachable(access, "place access");
      }
    });
    for (const { place } of implicitWrites(this.program, this.fn, stmt, rtOpInfo)) visit(place, false);
  }

  /**
   * The statement runs code of another function, suspends, or uses a part of the
   * application state that no place in it names. Without its nested blocks.
   */
  private reachesState(stmt: MirStmt): boolean {
    const value = rvalueOf(stmt);
    if (value !== null && (value.kind === "call" || value.kind === "await" || (value.kind === "rt" && rtOpInfo(value.op).caps.length > 0))) return true;
    let reactive = false;
    forEachPlace(stmt, this.fn, (place) => {
      reactive ||= isReactive(place);
    });
    return reactive;
  }

  /**
   * Whether a read of `places` can not be moved from before the statement to after it: a
   * write to one of them, a call or another effect, in the statement or its nested blocks.
   */
  disturbs(stmt: MirStmt, places: readonly Place[]): boolean {
    let found = false;
    forEachWithin(stmt, (inner) => {
      if (found) return;
      const value = rvalueOf(inner);
      found = this.reachesState(inner) || (value?.kind === "rt" && !rtOpInfo(value.op).pure);
      this.writes(inner, (written) => {
        found ||= places.some((place) => this.mayAlias(written, place));
      });
    });
    return found;
  }

  /**
   * Whether the statement, without its nested blocks, can change what a read of `places`
   * yields while it evaluates its operands and its value. Such a read is not added to its
   * operands. The store of an assignment is no such change: it happens last.
   */
  conflicts(stmt: MirStmt, places: readonly Place[]): boolean {
    let found = this.reachesState(stmt) && places.some((place) => this.isIndirect(place));
    this.writes(stmt, (written, stored) => {
      found ||= !stored && places.some((place) => this.mayAlias(written, place));
    });
    return found;
  }

  /** Reading the place can stop the program: an index outside an array, a downcast to another case. */
  mayTrap({ base, proj }: Place): boolean {
    return proj.some((step, at) => {
      switch (step.kind) {
        case "index": {
          const array = this.env.interner.get(placeType(this.env, base, proj.slice(0, at)));
          return array.kind !== "fixed" || !isBelow(step.index, array.len);
        }
        case "variant":
        case "variantField":
        case "some":
          return true;
        case "field":
        case "tupleField":
        case "inner":
        case "unit":
        case "cell":
          return false;
        default:
          return unreachable(step, "projection");
      }
    });
  }

  /** Reading the place yields its value and does nothing else. */
  isPlainRead(place: Place): boolean {
    return !isReactive(place) && !this.mayTrap(place);
  }

  /** The evaluation has no effect besides its result, so it can be left out when that is not used. */
  isDiscardable(value: Rvalue): boolean {
    switch (value.kind) {
      case "call":
      case "await":
      case "take":
      case "replace":
        return false;
      case "rt":
        if (!rtOpInfo(value.op).pure) return false;
        break;
      case "use":
      case "unary":
      case "binary":
      case "cast":
      case "aggregate":
      case "array":
      case "ref":
      case "clone":
        break;
      default:
        return unreachable(value, "rvalue");
    }
    let plain = true;
    forEachPlace(value, this.fn, (place) => {
      plain &&= this.isPlainRead(place);
    });
    return plain;
  }
}

function isBelow(index: Operand, length: number): boolean {
  return index.kind === "const" && index.value.kind === "int" && index.value.value >= 0n && index.value.value < BigInt(length);
}
