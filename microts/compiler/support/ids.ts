import { CompilerBug } from "./assert.ts";

declare const brand: unique symbol;

/** An index into one table. The brand names the table, so ids of two tables never mix. */
export type Id<B extends string> = number & { readonly [brand]: B };
export type AnyId = Id<string>;

// Source and names
export type FileId = Id<"File">;
export type SymId = Id<"Sym">;

// Types
export type TyId = Id<"Ty">;
export type ShapeId = Id<"Shape">;
export type EnumId = Id<"Enum">;
export type UnionId = Id<"Union">;
export type NewtypeId = Id<"Newtype">;

// HIR
export type ModuleId = Id<"Module">;
export type DefId = Id<"Def">;
export type LocalId = Id<"Local">;
export type ExprId = Id<"Expr">;

// MIR
export type FnId = Id<"Fn">;
export type UnitId = Id<"Unit">;
export type CellId = Id<"Cell">;
export type ReactionId = Id<"Reaction">;
export type ClosureId = Id<"Closure">;
export type NodeSlotId = Id<"NodeSlot">;
export type CapId = Id<"Cap">;
export type StaticId = Id<"Static">;
export type HandlerId = Id<"Handler">;
export type TaskDefId = Id<"TaskDef">;
/** A local of one MIR function; dense per function. HIR's `LocalId` is program-wide. */
export type MirLocalId = Id<"MirLocal">;
/** A loop or block label of one MIR function. */
export type LabelId = Id<"Label">;
/** An object the source has in its hands, in MIR that was lowered with notes. */
export type NoteId = Id<"Note">;
/** A sum type the compiler generates: a closure set, a cell reference set or a task state; see `mir/nodes.ts`. */
export type SumId = Id<"Sum">;

/**
 * Brands a raw number. Ids are issued by tables: only the support layer and tests call
 * this, every other module receives ids from `IndexVec.push` or an interner.
 */
export function idOf<I extends AnyId>(n: number): I {
  return n as I;
}

/**
 * A dense, append-only array indexed by a branded id. Iteration is in push order and
 * visits entries pushed while it runs, so a table can serve as its own worklist.
 */
export class IndexVec<I extends AnyId, T> {
  private readonly items: T[] = [];

  get length(): number {
    return this.items.length;
  }

  push(value: T): I {
    this.items.push(value);
    return idOf<I>(this.items.length - 1);
  }

  /** Appends an entry that stores its own id. `make` must not push to this table. */
  pushWith(make: (id: I) => T): I {
    const id = idOf<I>(this.items.length);
    const value = make(id);
    if (this.items.length !== id) throw new CompilerBug("IndexVec.pushWith: the table grew inside the callback");
    this.items.push(value);
    return id;
  }

  has(id: I): boolean {
    return Number.isInteger(id) && id >= 0 && id < this.items.length;
  }

  get(id: I): T {
    this.check(id);
    // `check` bounds the index; T itself may include undefined, so the value is not tested.
    return this.items[id] as T;
  }

  set(id: I, value: T): void {
    this.check(id);
    this.items[id] = value;
  }

  *ids(): IterableIterator<I> {
    for (let i = 0; i < this.items.length; i++) yield idOf<I>(i);
  }

  values(): IterableIterator<T> {
    return this.items.values();
  }

  *entries(): IterableIterator<[I, T]> {
    for (const id of this.ids()) yield [id, this.get(id)];
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.values();
  }

  /** A table with the same ids and transformed entries. */
  map<U>(fn: (value: T, id: I) => U): IndexVec<I, U> {
    const out = new IndexVec<I, U>();
    for (const [id, value] of this.entries()) out.push(fn(value, id));
    return out;
  }

  private check(id: I): void {
    if (!this.has(id)) throw new CompilerBug(`id ${id} is out of range for a table of ${this.items.length}`);
  }
}

/** A sparse side table keyed by id. Iteration is in insertion order. */
export class IdMap<I extends AnyId, T> {
  private readonly items = new Map<I, T>();

  get size(): number {
    return this.items.size;
  }

  has(id: I): boolean {
    return this.items.has(id);
  }

  /** The entry of an id that is known to be present; throws CompilerBug otherwise. */
  get(id: I): T {
    if (!this.items.has(id)) throw new CompilerBug(`id ${id} has no entry in the side table`);
    // Presence is tested above; T itself may include undefined.
    return this.items.get(id) as T;
  }

  tryGet(id: I): T | undefined {
    return this.items.get(id);
  }

  set(id: I, value: T): void {
    this.items.set(id, value);
  }

  /** `make` must not insert an entry for the same id. */
  getOrInsert(id: I, make: () => T): T {
    if (this.items.has(id)) return this.get(id);
    const value = make();
    if (this.items.has(id)) throw new CompilerBug(`IdMap.getOrInsert: the callback inserted id ${id}`);
    this.items.set(id, value);
    return value;
  }

  delete(id: I): boolean {
    return this.items.delete(id);
  }

  keys(): IterableIterator<I> {
    return this.items.keys();
  }

  values(): IterableIterator<T> {
    return this.items.values();
  }

  entries(): IterableIterator<[I, T]> {
    return this.items.entries();
  }

  [Symbol.iterator](): IterableIterator<[I, T]> {
    return this.items.entries();
  }
}
