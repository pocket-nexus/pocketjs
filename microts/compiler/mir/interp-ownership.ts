/**
 * The ownership discipline of the phase "owned", checked while the program runs. A
 * violation is a CompilerBug: the output would not pass the borrow checker, or would
 * only because the emitter copied a value.
 *
 * A reference is live until its last use on the path the run takes. An access that
 * conflicts with a reference ends it, and the next use of an ended reference is the
 * violation: a program that never uses the reference again is accepted, as the output
 * language accepts it. The references among the operands of one call are all used by the
 * call, so for them the check comes before the call runs.
 *
 * - A write, a move or an exclusive reference conflicts with every other reference to an
 *   overlapping part. A read or a shared reference conflicts with every other exclusive
 *   one.
 * - Access through a reference does not conflict with that reference, nor with those it
 *   was derived from. A use of a reference is a use of all of these.
 * - Overlap is that of `placesOverlap`: two elements of an array are told apart by
 *   constant indices alone.
 */

import { bug, unreachable } from "../support/assert.ts";
import type { MirFn, MirStmt } from "./nodes.ts";
import { describeLocation, type Location, Slot, type Step, UnitInstance } from "./interp-memory.ts";

/** A statement that is running or has run. */
export interface Site {
  readonly fn: MirFn;
  readonly stmt: MirStmt;
}

/** A reference. */
export interface Loan {
  readonly at: Location;
  readonly exclusive: boolean;
  /** The reference this one was derived from. */
  readonly parent: Loan | null;
  /** The scopes that keep the reference. At zero it is gone. */
  scopes: number;
  /** The access that ended the reference; null while it can be used. */
  ended: { readonly what: string; readonly at: Location; readonly site: Site | null } | null;
}

export interface MovedPart {
  readonly path: readonly Step[];
  /** Where the value left. */
  readonly by: Site | null;
}

export class Ownership {
  constructor(
    /** The running statement. */
    private readonly here: () => Site | null,
    private readonly show: (site: Site) => string,
  ) {}

  /** The value is read or copied. */
  read(at: Location): void {
    this.access(at, "read");
    this.conflict(at, false, "read");
  }

  /** The variant of the value is read, not its parts. */
  inspect(at: Location): void {
    this.use(at.via, at);
    for (const moved of movedOf(at)) if (isPrefix(moved.path, at.path)) this.readOfMoved(at, moved, "tested");
    this.conflict(at, false, "read");
  }

  /** The value is replaced. */
  write(at: Location): void {
    this.use(at.via, at);
    const { root, path } = at;
    if (root instanceof Slot && root.moved.length > 0) {
      for (const moved of root.moved) {
        if (moved.path.length < path.length && isPrefix(moved.path, path)) this.violation(`a part of ${describeLocation(at)} is written after the whole was moved out${this.at(moved.by)}`);
      }
      keep(root.moved, (moved) => !isPrefix(path, moved.path));
    }
    this.conflict(at, true, "write");
  }

  /** The value is read and another one is stored. */
  exchange(at: Location): void {
    this.access(at, "read");
    this.conflict(at, true, "write");
  }

  /** The value leaves the location. */
  move(at: Location): void {
    this.access(at, "moved");
    this.conflict(at, true, "move");
    if (at.root instanceof UnitInstance) return this.violation(`${describeLocation(at)} is moved`);
    at.root.moved.push({ path: at.path, by: this.here() });
  }

  /** A new reference to the location. */
  lend(at: Location, exclusive: boolean): Loan {
    this.access(at, "borrowed");
    this.conflict(at, exclusive, exclusive ? "mutable borrow" : "borrow");
    return this.track(at, exclusive, at.via);
  }

  /** A reference a call returns. It lives on the reference it was given, which is null for one into a capability. */
  returned(at: Location, parent: Loan | null): Loan {
    return this.track(at, false, parent);
  }

  private track(at: Location, exclusive: boolean, from: Loan | null): Loan {
    const loan: Loan = { at, exclusive, parent: from === null ? null : firstShared(from), scopes: 0, ended: null };
    at.root.loans.push(loan);
    return loan;
  }

  /** The callee of a call receives the whole storage of an instance. */
  enter(instance: UnitInstance, exclusive: boolean): void {
    this.conflict({ root: instance, path: [], writable: true, via: null }, exclusive, exclusive ? "exclusive use of the capability" : "use of the capability");
  }

  /** The reference is used: a violation when it or one it was derived from has ended. */
  use(loan: Loan | null, at: Location): void {
    for (let next = loan; next !== null; next = next.parent) {
      if (next.ended !== null) this.violation(`${describeLocation(at)} is used through a ${next.exclusive ? "mutable " : ""}reference to ${describeLocation(next.at)} that ended with the ${next.ended.what} of ${describeLocation(next.ended.at)}${this.at(next.ended.site)}`);
    }
  }

  /** The reference goes out of a scope. */
  release(loan: Loan): void {
    loan.scopes -= 1;
    if (loan.scopes <= 0) keep(loan.at.root.loans, (other) => other !== loan);
  }

  private at(site: Site | null): string {
    return site === null ? "" : ` ${this.show(site)}`;
  }

  violation(message: string): never {
    return bug(`ownership: ${message}`);
  }

  private access(at: Location, verb: string): void {
    this.use(at.via, at);
    for (const moved of movedOf(at)) if (isPrefix(moved.path, at.path) || isPrefix(at.path, moved.path)) this.readOfMoved(at, moved, verb);
  }

  private readOfMoved(at: Location, moved: MovedPart, verb: string): never {
    return this.violation(`${describeLocation(at)} is ${verb} after it was moved out${this.at(moved.by)}`);
  }

  private conflict(at: Location, exclusive: boolean, what: string): void {
    const { root } = at;
    this.end(root.loans, at, exclusive, what);
    if (root instanceof UnitInstance) for (const cell of root.cells.values()) this.end(cell.loans, at, exclusive, what);
    else if (root.owner !== null) this.end(root.owner.loans, at, exclusive, what);
  }

  private end(loans: Loan[], at: Location, exclusive: boolean, what: string): void {
    if (loans.length === 0) return;
    let ended = false;
    for (const loan of loans) {
      if (!(exclusive || loan.exclusive) || derivesFrom(at.via, loan) || !overlaps(at, loan.at)) continue;
      loan.ended = { what, at, site: this.here() };
      ended = true;
    }
    if (ended) keep(loans, (loan) => loan.ended === null);
  }
}

/**
 * The first of the shared references a reference was derived from one after the other. What
 * the later ones name is inside what this one names, so an access that ends one of them ends
 * this one, and no other has to be known. A reference that goes along a list of any length
 * is derived from a fixed number of others.
 */
function firstShared(loan: Loan): Loan {
  const { parent } = loan;
  return !loan.exclusive && parent !== null && !parent.exclusive ? parent : loan;
}

function movedOf({ root }: Location): readonly MovedPart[] {
  return root instanceof Slot ? root.moved : [];
}

/** Removes the entries without the property. */
function keep<T>(items: T[], holds: (item: T) => boolean): void {
  let kept = 0;
  for (const item of items) if (holds(item)) items[kept++] = item;
  items.length = kept;
}

function derivesFrom(from: Loan | null, loan: Loan): boolean {
  for (let next = from; next !== null; next = next.parent) if (next === loan) return true;
  return false;
}

/** An instance contains its cells, and two slots share nothing. */
function overlaps(a: Location, b: Location): boolean {
  if (a.root !== b.root) return a.root instanceof UnitInstance || b.root instanceof UnitInstance;
  const shared = Math.min(a.path.length, b.path.length);
  for (let i = 0; i < shared; i++) {
    // Both paths have a step at every position below `shared`.
    if (disjoint(a.path[i] as Step, b.path[i] as Step)) return false;
  }
  return true;
}

/** The program shows that the two steps, taken from one value, reach different parts. */
function disjoint(a: Step, b: Step): boolean {
  switch (a.kind) {
    case "field":
      return b.kind === "field" && a.name !== b.name;
    case "elem":
      return b.kind === "elem" && a.fixed && b.fixed && a.index !== b.index;
    case "variantField":
      return b.kind === "variantField" && a.variant === b.variant && a.field !== b.field;
    // The payloads of two variants occupy the same storage.
    case "variant":
    case "some":
    case "inner":
      return false;
    default:
      return unreachable(a, "step");
  }
}

export function isPrefix(prefix: readonly Step[], path: readonly Step[]): boolean {
  return prefix.length <= path.length && prefix.every((step, i) => sameStep(step, path[i] as Step));
}

function sameStep(a: Step, b: Step): boolean {
  switch (a.kind) {
    case "field":
      return b.kind === "field" && a.name === b.name;
    case "elem":
      return b.kind === "elem" && a.index === b.index;
    case "variant":
      return b.kind === "variant" && a.name === b.name;
    case "variantField":
      return b.kind === "variantField" && a.variant === b.variant && a.field === b.field;
    case "some":
    case "inner":
      return a.kind === b.kind;
    default:
      return unreachable(a, "step");
  }
}
