// The collections of JavaScript as one interface, for the sequences of coll-sequence.ts.

import { unreachable } from "../../../microts/compiler/support/assert.ts";

/** A value of a map or a record. Two collections that hold one object are two owners natively, so a shared object is not written. */
export interface Cell {
  n: number;
  shared: boolean;
}

/** The identity key of a collection. */
export interface Token {
  readonly id: number;
}
export type KeyValue = string | number | boolean | null | Token;

/** The key a loop passes to its body, and the value; absent where the form of the loop has none. */
export type Visit = (key: KeyValue | undefined, cell: Cell | undefined) => "go" | "stop";

export type Shape = "map" | "set" | "record";

export interface Form {
  readonly run: (visit: Visit) => void;
  /** The body can leave the loop: it ends after a turn that gives "stop". */
  readonly breaks: boolean;
}

export interface Guest {
  get(key: KeyValue): Cell | undefined;
  has(key: KeyValue): boolean;
  set(key: KeyValue, cell: Cell): void;
  remove(key: KeyValue): boolean;
  clear(): void;
  size(): number;
  /** The loops of the language over the collection. */
  readonly loops: readonly [Form, ...Form[]];
  /** An iterator that the program advances by hand. */
  iterator(): Iterator<readonly [KeyValue, Cell | undefined]> | undefined;
  entries(): (readonly [KeyValue, Cell | undefined])[];
  /** A new collection with the same entries. */
  readonly copies: readonly [() => Guest, ...(() => Guest)[]];
  /** Stores every entry of another collection, as `Object.assign` does for records. */
  assign(source: Guest): void;
}

class MapGuest implements Guest {
  readonly #m: Map<KeyValue, Cell>;
  constructor(m: Map<KeyValue, Cell>) {
    this.#m = m;
  }
  get(key: KeyValue): Cell | undefined { return this.#m.get(key); }
  has(key: KeyValue): boolean { return this.#m.has(key); }
  set(key: KeyValue, cell: Cell): void { this.#m.set(key, cell); }
  remove(key: KeyValue): boolean { return this.#m.delete(key); }
  clear(): void { this.#m.clear(); }
  size(): number { return this.#m.size; }
  readonly loops: readonly [Form, ...Form[]] = [
    { breaks: true, run: (visit) => { for (const [key, cell] of this.#m) if (visit(key, cell) === "stop") break; } },
    { breaks: true, run: (visit) => { for (const key of this.#m.keys()) if (visit(key, undefined) === "stop") break; } },
    { breaks: true, run: (visit) => { for (const cell of this.#m.values()) if (visit(undefined, cell) === "stop") break; } },
    { breaks: true, run: (visit) => { for (const [key, cell] of this.#m.entries()) if (visit(key, cell) === "stop") return; } },
    { breaks: false, run: (visit) => this.#m.forEach((cell, key) => { visit(key, cell); }) },
  ];
  iterator(): Iterator<readonly [KeyValue, Cell | undefined]> { return this.#m.entries(); }
  entries(): (readonly [KeyValue, Cell | undefined])[] { return [...this.#m]; }
  readonly copies: readonly [() => Guest, ...(() => Guest)[]] = [
    () => new MapGuest(new Map(this.#m)),
    () => new MapGuest(new Map(this.#m.entries())),
    () => new MapGuest(new Map([...this.#m])),
    () => new MapGuest(new Map(Array.from(this.#m))),
  ];
  assign(source: Guest): void {
    for (const [key, cell] of source.entries()) if (cell !== undefined) this.#m.set(key, cell);
  }
}

class SetGuest implements Guest {
  readonly #s: Set<KeyValue>;
  constructor(s: Set<KeyValue>) {
    this.#s = s;
  }
  get(): undefined { return undefined; }
  has(key: KeyValue): boolean { return this.#s.has(key); }
  set(key: KeyValue): void { this.#s.add(key); }
  remove(key: KeyValue): boolean { return this.#s.delete(key); }
  clear(): void { this.#s.clear(); }
  size(): number { return this.#s.size; }
  readonly loops: readonly [Form, ...Form[]] = [
    { breaks: true, run: (visit) => { for (const key of this.#s) if (visit(key, undefined) === "stop") break; } },
    { breaks: true, run: (visit) => { for (const [, key] of this.#s.entries()) if (visit(key, undefined) === "stop") return; } },
    { breaks: false, run: (visit) => this.#s.forEach((key) => { visit(key, undefined); }) },
  ];
  iterator(): Iterator<readonly [KeyValue, undefined]> {
    const keys = this.#s.values();
    return {
      next: () => {
        const step = keys.next();
        return step.done === true ? { done: true, value: undefined } : { done: false, value: [step.value, undefined] };
      },
    };
  }
  entries(): (readonly [KeyValue, undefined])[] { return [...this.#s].map((key) => [key, undefined]); }
  readonly copies: readonly [() => Guest, ...(() => Guest)[]] = [
    () => new SetGuest(new Set(this.#s)),
    () => new SetGuest(new Set(this.#s.keys())),
    () => new SetGuest(new Set([...this.#s])),
  ];
  assign(source: Guest): void {
    for (const [key] of source.entries()) this.#s.add(key);
  }
}

/** An object with computed keys. A loop and a listing see the names of the properties. */
class RecordGuest implements Guest {
  readonly #o: Record<string | number, Cell>;
  constructor(o: Record<string | number, Cell>) {
    this.#o = o;
  }
  get(key: KeyValue): Cell | undefined { return this.#o[property(key)]; }
  has(key: KeyValue): boolean { return property(key) in this.#o; }
  set(key: KeyValue, cell: Cell): void { this.#o[property(key)] = cell; }
  remove(key: KeyValue): boolean {
    // The operator gives true for an absent property too.
    const present = Object.hasOwn(this.#o, property(key));
    delete this.#o[property(key)];
    return present;
  }
  clear(): void {
    for (const name of Object.keys(this.#o)) delete this.#o[name];
  }
  size(): number { return Object.keys(this.#o).length; }
  readonly loops: readonly [Form, ...Form[]] = [
    { breaks: true, run: (visit) => { for (const name in this.#o) if (visit(name, this.#o[name]) === "stop") break; } },
  ];
  iterator(): undefined { return undefined; }
  entries(): (readonly [KeyValue, Cell])[] { return Object.entries(this.#o); }
  readonly copies: readonly [() => Guest, ...(() => Guest)[]] = [
    () => new RecordGuest({ ...this.#o }),
    () => new RecordGuest(Object.assign({}, this.#o)),
    () => new RecordGuest(Object.fromEntries(Object.entries(this.#o))),
  ];
  assign(source: Guest): void {
    Object.assign(this.#o, Object.fromEntries(source.entries()));
  }
}

function property(key: KeyValue): string | number {
  if (typeof key === "string" || typeof key === "number") return key;
  throw new Error("a record has string and number keys");
}

export function emptyGuest(shape: Shape): Guest {
  switch (shape) {
    case "map": return new MapGuest(new Map());
    case "set": return new SetGuest(new Set());
    case "record": return new RecordGuest({});
    default: return unreachable(shape);
  }
}
