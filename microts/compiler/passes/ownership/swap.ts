/**
 * Two elements of one array that change places through a local.
 *
 *   let held = xs[i]                 seq.swap(xs, i, j)
 *   xs[i] = xs[j]
 *   xs[j] = held
 *
 * Read one by one, the first element cannot leave its place: where `i` and `j` are one
 * position the second read needs it. The exchange as a whole needs no copy, and it leaves the
 * array as it was where the positions are one, which is what the three statements do.
 *
 * Nothing else can see a difference. From the first of the two reads to the second store
 * the function runs the statements that `Before` lets through and no others: numbers in
 * locals, references that are made, lengths of arrays, and tests that stop the program. None
 * of them looks at an element, calls a function, or writes a local that selects one. So no
 * statement finds the array between its two states, and it does not matter at which point in
 * between the elements change places. Nothing but its store uses either of the two values. Both
 * positions are in the array: a test before the first store has stopped the program where one
 * is not, and no length changes up to the second store. So the branch of a store that makes
 * the array longer is never reached.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { unreachable } from "../../support/assert.ts";
import { op, rv } from "../../mir/construct.ts";
import { indexLocals, samePlace } from "../../mir/dataflow-places.ts";
import { constsEqual } from "../../mir/place.ts";
import type { MirBlock, MirFn, MirStmt, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { forEachNestedBlock, forEachPlace, forEachStmt } from "../../mir/visit.ts";
import type { Body, OwnershipContext } from "./context.ts";
import { withIndices } from "./edit.ts";

/** Before the rest of the pass: it asks for no alias and for no effect of a callee. */
export function swapElements(cx: OwnershipContext, { fn, block }: Body): void {
  swapIn(cx, fn, block, usesIn(cx, fn, block));
}

type Uses = ReadonlyMap<MirLocalId, number>;

/** How often each local is used for what it holds. */
function usesIn(cx: OwnershipContext, fn: MirFn, block: MirBlock): Uses {
  const uses = new Map<MirLocalId, number>();
  forEachStmt(block, (stmt) => {
    cx.work.count(1);
    forEachPlace(stmt, fn, ({ base, proj }, access) => {
      if (base.kind === "local" && (access !== "write" || proj.length > 0)) uses.set(base.local, (uses.get(base.local) ?? 0) + 1);
    });
  });
  return uses;
}

function swapIn(cx: OwnershipContext, fn: MirFn, block: MirBlock, uses: Uses): void {
  let at = 0;
  while (at < block.stmts.length) {
    const stmt = block.stmts[at++];
    if (stmt === undefined) break;
    forEachNestedBlock(stmt, (nested) => swapIn(cx, fn, nested, uses));
    const store = storeOf(cx, stmt);
    const found = store === null ? null : exchangeBefore(cx, fn, block, at - 1, store, uses);
    if (found === null) continue;
    const swap: MirStmt = { kind: "eval", value: rv.rt("seq.swap", [op.read(found.array), ...found.positions], cx.types.unit), span: found.first.span };
    const { length } = block.stmts;
    block.stmts = block.stmts.flatMap((each) => (each === found.first ? [swap] : found.gone.has(each) ? [] : [each]));
    at -= length - block.stmts.length;
  }
}

/** A store of a value to an element. */
interface Store {
  readonly stmt: MirStmt;
  readonly place: Place;
  readonly value: Operand;
  /** The element gets the value where this holds. Null: always. */
  readonly test: Operand | null;
}

function storeOf(cx: OwnershipContext, stmt: MirStmt): Store | null {
  if (stmt.kind === "if") {
    const [only, ...others] = stmt.then.stmts;
    const store = only?.kind === "assign" && others.length === 0 ? storeOf(cx, only) : null;
    return store === null ? null : { ...store, stmt, test: stmt.cond };
  }
  if (stmt.kind !== "assign" || stmt.value.kind !== "use" || cx.copyable(stmt.place.ty)) return null;
  return positionOf(stmt.place) === null ? null : { stmt, place: stmt.place, value: stmt.value.value, test: null };
}

/** The position of an element in its array. Null: the place is no element. */
function positionOf({ proj }: Place): Operand | null {
  const last = proj[proj.length - 1];
  return last?.kind === "index" ? last.index : null;
}

interface Exchange {
  /** The store that becomes the exchange. */
  readonly first: MirStmt;
  readonly array: Place;
  readonly positions: readonly [Operand, Operand];
  readonly gone: ReadonlySet<MirStmt>;
}

function exchangeBefore(cx: OwnershipContext, fn: MirFn, block: MirBlock, at: number, second: Store, uses: Uses): Exchange | null {
  const before = new Before(cx, fn, block, at, second, uses);
  const { first } = before;
  const kept = before.sourceOf(second.value);
  if (first === null || kept === null || kept.stmts.length === 0) return null;
  const moved = before.sourceOf(first.value);
  if (moved === null) return null;
  // The first store fills the place the value of the second came from, and the other way round.
  if (!before.isSame(first.place, kept.place) || !before.isSame(moved.place, second.place)) return null;
  const array = before.arrayAround(first.place);
  const other = before.arrayAround(moved.place);
  const [to, from] = [positionOf(first.place), positionOf(moved.place)];
  if (array === null || other === null || to === null || from === null || !before.isSame(array, other) || !before.looksAtLengthsOf(array)) return null;
  if (![first, second].every(({ test }) => test === null || before.holds(test))) return null;
  return { first: first.stmt, array, positions: [to, from], gone: new Set([...kept.stmts, ...moved.stmts, second.stmt]) };
}

interface Source {
  /** As the statement names it that reads it, or the reference that statement goes through. */
  readonly place: Place;
  /** The statements that bring the value into a local. */
  readonly stmts: readonly MirStmt[];
}

/** The statements before the second store, back to the first one that could see the exchange or change what it depends on. */
class Before {
  /** The store that comes before, when no other one is in between. */
  readonly first: Store | null = null;
  /** What the locals are declared with. */
  private readonly values = new Map<MirLocalId, { readonly stmt: MirStmt; readonly value: Rvalue }>();
  /** Locals without a value, which a later statement gives them. */
  private readonly declared = new Map<MirLocalId, MirStmt>();
  /** The reads of the two values. */
  private readonly reads = new Map<MirLocalId, Source>();
  /** What stops the program where it holds, at the first store. */
  private readonly stops: Operand[] = [];
  private readonly lengths: Place[] = [];
  /** How many of the lengths are read after the first of the two values. */
  private between = 0;
  /** The locals that hold one of the two values. */
  private readonly awaited = new Set<MirLocalId>();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly fn: MirFn,
    block: MirBlock,
    at: number,
    second: Store,
    private readonly uses: Uses,
  ) {
    this.await(second);
    for (let i = at - 1; i >= 0; i--) {
      const stmt = block.stmts[i];
      cx.work.count(1);
      if (stmt === undefined || this.awaited.size === 0) break;
      const store = this.first === null ? storeOf(cx, stmt) : null;
      if (store !== null) {
        this.first = store;
        this.await(store);
      } else if (!this.passes(stmt)) break;
    }
  }

  /** A value that nothing but the store uses. */
  private await({ stmt, value }: Store): void {
    const local = this.wholeLocal(value);
    if (local !== null && this.uses.get(local) === usesIn(this.cx, this.fn, { stmts: [stmt] }).get(local)) this.awaited.add(local);
  }

  /** Whether an exchange can go on around the statement. */
  private passes(stmt: MirStmt): boolean {
    if (stmt.kind === "if") {
      const [only, ...others] = stmt.then.stmts;
      if (stmt.else !== null || only?.kind !== "trap" || others.length > 0 || !this.isPlain(stmt.cond)) return false;
      if (this.first !== null) this.stops.push(stmt.cond);
      return true;
    }
    if (stmt.kind === "assign") return stmt.place.proj.length === 0 && stmt.place.base.kind === "local" && this.reading(stmt.place.base.local, stmt.value, stmt);
    if (stmt.kind !== "let") return false;
    const { local, value } = stmt;
    if (value === null) {
      this.declared.set(local, stmt);
      return true;
    }
    if (this.reading(local, value, stmt)) return true;
    if (!this.isQuiet(value)) return false;
    this.values.set(local, { stmt, value });
    return true;
  }

  /** The statement brings one of the two values into its local. */
  private reading(local: MirLocalId, value: Rvalue, stmt: MirStmt): boolean {
    if (!this.awaited.has(local) || this.reads.has(local) || this.first === null) return false;
    const place = value.kind === "take" ? value.place : value.kind === "use" && value.value.kind !== "const" ? value.value.place : null;
    if (place === null) return false;
    const { base, proj } = place;
    // A local that only hands the value on.
    if (base.kind === "local" && proj.length === 0 && this.fn.locals.get(base.local).binding === "value") {
      if (this.uses.get(base.local) !== 1) return false;
      this.awaited.add(base.local);
    }
    this.reads.set(local, { place, stmts: [stmt] });
    this.between = this.lengths.length;
    return true;
  }

  /** It reads numbers in locals and lengths, and names places. */
  private isQuiet(value: Rvalue): boolean {
    switch (value.kind) {
      case "use":
      case "unary":
      case "cast":
        return this.isPlain(value.value);
      case "binary":
        return this.isPlain(value.left) && this.isPlain(value.right);
      case "ref":
        return true;
      case "rt": {
        const [array] = value.args;
        if (value.op !== "seq.length" || array === undefined || array.kind === "const") return false;
        this.lengths.push(array.place);
        return true;
      }
      case "aggregate":
      case "array":
      case "call":
      case "await":
      case "take":
      case "replace":
      case "clone":
        return false;
      default:
        return unreachable(value, "rvalue");
    }
  }

  private isPlain(value: Operand): boolean {
    return value.kind === "const" || (this.wholeLocal(value) !== null && this.cx.copyable(value.place.ty));
  }

  /** The local with a value of its own that the operand is the whole of. */
  private wholeLocal(value: Operand): MirLocalId | null {
    if (value.kind === "const" || value.place.proj.length > 0 || value.place.base.kind !== "local") return null;
    const { local } = value.place.base;
    return this.fn.locals.get(local).binding === "value" ? local : null;
  }

  /** Where a stored value comes from: an element, by locals that are there for it or directly. */
  sourceOf(value: Operand): Source | null {
    if (value.kind === "const") return null;
    let { place } = value;
    const stmts: MirStmt[] = [];
    for (let local = this.wholeLocal(value); local !== null; local = this.wholeLocal(op.read(place))) {
      const read = this.reads.get(local);
      if (read === undefined) return null;
      const declaration = this.declared.get(local);
      stmts.push(...read.stmts, ...(declaration === undefined ? [] : [declaration]));
      place = read.place;
    }
    // A reference that is made for the read alone goes with it.
    const { base, proj } = place;
    const named = base.kind === "local" && proj.length === 0 && this.uses.get(base.local) === 1 ? this.values.get(base.local) : undefined;
    return named?.value.kind === "ref" ? { place: named.value.place, stmts: [...stmts, named.stmt] } : { place, stmts };
  }

  /** The operand with the local its value was copied from, which no statement in between writes. */
  private origin(value: Operand): Operand {
    let at = value;
    for (;;) {
      const local = this.wholeLocal(at);
      const from = local === null ? undefined : this.values.get(local)?.value;
      if (from?.kind !== "use") return at;
      at = from.value;
    }
  }

  isSame(a: Place, b: Place): boolean {
    const named = (place: Place) => withIndices(place, new Map(indexLocals(place).map((local) => [local, this.origin(op.read({ base: { kind: "local", local }, proj: [], ty: this.fn.locals.get(local).ty }))])));
    return samePlace(named(a), named(b));
  }

  private isSameValue(a: Operand, b: Operand): boolean {
    const [x, y] = [this.origin(a), this.origin(b)];
    if (x.kind === "const" || y.kind === "const") return x.kind === "const" && y.kind === "const" && constsEqual(x.value, y.value);
    if (samePlace(x.place, y.place)) return true;
    const [left, right] = [this.valueOf(x), this.valueOf(y)];
    if (left?.kind === "cast" && right?.kind === "cast") return left.to === right.to && this.isSameValue(left.value, right.value);
    if (left?.kind === "binary" && right?.kind === "binary") return left.op === right.op && this.isSameValue(left.left, right.left) && this.isSameValue(left.right, right.right);
    const [array, other] = [lengthOf(left), lengthOf(right)];
    return array !== null && other !== null && this.isSame(array, other);
  }

  private valueOf(value: Operand): Rvalue | undefined {
    const local = this.wholeLocal(value);
    return local === null ? undefined : this.values.get(local)?.value;
  }

  /** What holds once the program has come past the tests. */
  private *known(): IterableIterator<Operand> {
    for (const stop of this.stops) {
      const value = this.valueOf(this.origin(stop));
      if (value?.kind === "unary" && value.op === "not") yield this.origin(value.value);
    }
  }

  holds(test: Operand): boolean {
    for (const known of this.known()) if (this.isSameValue(known, test)) return true;
    return false;
  }

  /** The array of the element, as a test names it that stops the program where the element is not there. */
  arrayAround(element: Place): Place | null {
    for (const known of this.known()) {
      const test = this.valueOf(known);
      if (test?.kind !== "binary" || test.op !== "lt") continue;
      const array = lengthOf(this.valueOf(this.origin(test.right)));
      const position = this.valueOf(this.origin(test.left));
      if (array === null) continue;
      const index = position?.kind === "cast" ? position.value : test.left;
      if (this.isSame({ ...element, proj: [...array.proj, { kind: "index", index }], base: array.base }, element)) return array;
    }
    return null;
  }

  /** From the first read on every length is that of the array or of one around it. An element that is on its way could have another one. */
  looksAtLengthsOf(array: Place): boolean {
    return this.lengths.slice(0, this.between).every((place) => this.isSame(place, { ...array, proj: array.proj.slice(0, place.proj.length) }));
  }
}

function lengthOf(value: Rvalue | undefined): Place | null {
  const [array] = value?.kind === "rt" && value.op === "seq.length" ? value.args : [];
  return array === undefined || array.kind === "const" ? null : array.place;
}
