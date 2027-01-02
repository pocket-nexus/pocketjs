// Random programs over Map, Set and records, run on this JavaScript engine.
//
// A sequence is one line: fields separated by tabs.
//
//   <seed> <shape> <key kind> <mode> <keys separated by |> <names separated by |> <events separated by spaces>
//
// The mode is what the program does to a collection: `fixed`, `walked` (an edit while a loop
// runs) or `pinned` (a name of an entry is used across edits). `names` is `String(key)` of each
// key of a record.
//
// The events are the operations in the order the engine ran them, each with what it observed.
// Arguments are separated by colons. `c` is a collection, `k` the index of a key, `v` a number,
// `w` a loop, `j` a name of an entry, `b` 0 or 1, `_` no value.
//
//   s:c:k:v    c.set(k, {n: v}), c.add(k)       u:c:k:v    c[k] = {n: (c[k]?.n ?? 0) + 1}, which gives v
//   g:c:k:v    c.get(k)?.n                      q:c:x:b    c.has(x) with any number x
//   h:c:k:b    c.has(k)                         p:c:x:v    record[x]?.n with a number x
//   d:c:k:b    c.delete(k)                      P:c:x:k:v  record[x] = {n: v}; k is the key String(x)
//   c:c        c.clear()                        z:c:v      c.size
//   l:c:k=v,…  the entries in order             C:c:d      c = new Map(d)
//   A:c:d      Object.assign(c, d)
//   w:w:c      a loop or an iterator starts     v:w:k:v    it visits an entry
//   e:w        it has no further entry          x:w        the program leaves it
//   n:c:k:j    j = c.get(k)                     N:w:j      j = the entry the loop visited last
//   +:j:v      j.n += 1, which gives v          r:j:v      j.n
//   f:j        the last use of j                t:j:v      the last use of j, an entry that left the collection

import { unreachable } from "../../../microts/compiler/support/assert.ts";
import { emptyGuest } from "./coll-guest.ts";
import type { Cell, Guest, KeyValue, Shape } from "./coll-guest.ts";
import { Choices, isNarrow, KEY_KINDS, keyPool, keyText, LOOKUPS, numberText } from "./coll-keys.ts";
import type { KeyKind } from "./coll-keys.ts";

interface Name {
  readonly id: number;
  readonly table: number;
  readonly key: KeyValue;
  readonly cell: Cell;
}
interface Walk {
  readonly id: number;
  readonly table: number;
  readonly iterator: Iterator<readonly [KeyValue, Cell | undefined]>;
}

const OPERATIONS = ["set", "update", "get", "has", "delete", "clear", "size", "list", "copy", "assign", "number", "loop", "open", "next", "name", "write", "drop"] as const;
type Operation = (typeof OPERATIONS)[number];

const TABLES = 3;

class Sequence {
  readonly #random: Choices;
  readonly #shape: Shape;
  readonly #kind: KeyKind;
  readonly #keys: readonly [KeyValue, ...KeyValue[]];
  readonly #names: readonly string[];
  readonly #tables: Guest[];
  /** The loops that run over each table, by hand or by a statement. */
  readonly #running: number[];
  readonly #events: string[] = [];
  readonly #operations: readonly [Operation, ...Operation[]];
  /** Keys that were stored lately: most operations of a program meet an entry. */
  readonly #recent: KeyValue[] = [];
  #named: Name[] = [];
  #walks: Walk[] = [];
  #ids = 0;
  #budget: number;
  #mode: "fixed" | "walked" | "pinned" = "fixed";

  constructor(readonly seed: number) {
    const random = this.#random = new Choices(seed);
    this.#shape = random.pick(["map", "map", "set", "record", "record"]);
    this.#kind = random.pick<KeyKind>(KEY_KINDS[this.#shape]);
    const size = random.pick([2, 3, 5, 8, 10, 12, 20, 40, 90]);
    this.#keys = keyPool(this.#kind, size, random);
    this.#names = this.#keys.map((key) => this.#shape === "record" ? String(key) : "");
    this.#tables = Array.from({ length: TABLES }, () => emptyGuest(this.#shape));
    this.#running = this.#tables.map(() => 0);
    this.#budget = 20 + random.below(60);
    this.#operations = this.#mix();
  }

  /** A few operations are frequent in each sequence and some do not occur: rare states become common. */
  #mix(): readonly [Operation, ...Operation[]] {
    const values = this.#shape !== "set";
    const names = values && this.#random.chance(50);
    const allowed = OPERATIONS.filter((operation) => {
      switch (operation) {
        case "update": case "get": return values;
        case "name": case "write": case "drop": return names;
        case "open": case "next": return this.#shape !== "record";
        case "clear": return this.#random.chance(50);
        default: return true;
      }
    });
    const mixed: [Operation, ...Operation[]] = ["set", "set", "delete"];
    for (const operation of allowed) {
      const weight = this.#random.pick([0, 1, 1, 2, 5]);
      for (let i = 0; i < weight; i++) mixed.push(operation);
    }
    return mixed;
  }

  run(): string {
    this.#fill();
    while (this.#budget > 0) this.#step(0);
    for (const walk of this.#walks.splice(0)) this.#leave(walk);
    for (let name = this.#named.pop(); name !== undefined; name = this.#named.pop()) this.#end(name);
    for (const table of this.#tables.keys()) this.#list(table);
    const header = [this.seed, this.#shape, this.#kind, this.#mode, this.#keys.map(keyText).join("|"), this.#names.map(keyText).join("|")];
    return [...header, this.#events.join(" ")].join("\t");
  }

  /** Entries to begin with. */
  #fill(): void {
    const count = this.#random.pick([0, 2, 6, 9, this.#keys.length]);
    for (let i = 0; i < count; i++) this.#set(0, this.#key());
  }

  #emit(...fields: readonly (string | number)[]): void {
    this.#events.push(fields.join(":"));
  }
  #guest(table: number): Guest {
    return this.#tables[table] ?? this.#fail("no such table");
  }
  #fail(text: string): never {
    throw new Error(`sequence ${this.seed}: ${text}`);
  }
  #key(): KeyValue {
    const [first, ...rest] = this.#recent;
    return first !== undefined && this.#random.chance(50) ? this.#random.pick([first, ...rest]) : this.#random.pick(this.#keys);
  }
  /** A key of the pool as the argument of an operation. */
  #index(key: KeyValue): number {
    const index = this.#keys.findIndex((other) => Object.is(other, key));
    return index >= 0 ? index : this.#fail(`the key ${String(key)} is not in the pool`);
  }
  /** A key the collection gives: 0 for -0, and a name for a key of a record. */
  #observed(key: KeyValue): number {
    if (this.#shape !== "record") return this.#index(key);
    const index = this.#keys.findIndex((other) => String(other) === key && !Object.is(other, -0));
    return index >= 0 ? index : this.#fail(`the name ${String(key)} is not in the pool`);
  }
  /** The table is edited: a loop over it has to notice. */
  #edited(table: number): void {
    if ((this.#running[table] ?? 0) > 0 && this.#mode === "fixed") this.#mode = "walked";
  }
  /** A value of the key has a name, and a program that replaces it is rejected by the compiler. */
  #isNamed(table: number, key: KeyValue): boolean {
    const cell = this.#guest(table).get(key);
    return this.#named.some((name) => name.cell === cell);
  }

  #step(depth: number): void {
    this.#budget--;
    const random = this.#random;
    const table = random.chance(70) ? 0 : random.below(TABLES);
    const guest = this.#guest(table);
    const key = this.#key();
    const operation = random.pick(this.#operations);
    switch (operation) {
      case "set": return this.#set(table, key);
      case "update": {
        if (this.#isNamed(table, key)) return;
        this.#edited(table);
        const n = (guest.get(key)?.n ?? 0) + 1;
        guest.set(key, { n, shared: false });
        return this.#emit("u", table, this.#index(key), n);
      }
      case "get": return this.#emit("g", table, this.#index(key), guest.get(key)?.n ?? "_");
      case "has": return this.#emit("h", table, this.#index(key), Number(guest.has(key)));
      case "delete":
        this.#edited(table);
        return this.#emit("d", table, this.#index(key), Number(guest.remove(key)));
      case "clear":
        this.#edited(table);
        guest.clear();
        return this.#emit("c", table);
      case "size": return this.#emit("z", table, guest.size());
      case "list": return this.#list(table);
      case "copy": return this.#copy(table, random.below(TABLES));
      case "assign": return this.#assign(table, random.below(TABLES));
      case "number": return this.#number(table);
      case "loop": return depth < 3 ? this.#loop(table, depth) : undefined;
      case "open": return this.#open(table);
      case "next": return this.#next();
      case "name": return this.#name(table, key);
      case "write": return this.#write();
      case "drop": {
        const name = this.#named.splice(random.below(Math.max(1, this.#named.length)), 1)[0];
        return name === undefined ? undefined : this.#end(name);
      }
      default: return unreachable(operation);
    }
  }

  #set(table: number, key: KeyValue): void {
    if (this.#isNamed(table, key)) return;
    this.#edited(table);
    const n = this.#random.below(100);
    this.#guest(table).set(key, { n, shared: false });
    this.#recent.push(key);
    if (this.#recent.length > 12) this.#recent.shift();
    this.#emit("s", table, this.#index(key), n);
  }

  #list(table: number): void {
    const entries = this.#guest(table).entries().map(([key, cell]) => `${this.#observed(key)}=${cell?.n ?? "_"}`);
    this.#emit("l", table, entries.join(","));
  }

  /** The target is a new collection, so no loop and no name may use the one it replaces. */
  #copy(target: number, source: number): void {
    if ((this.#running[target] ?? 0) > 0 || this.#named.some((name) => name.table === target)) return;
    const from = this.#guest(source);
    for (const [, cell] of from.entries()) if (cell !== undefined) cell.shared = true;
    this.#tables[target] = this.#random.pick(from.copies)();
    this.#emit("C", target, source);
  }

  #assign(target: number, source: number): void {
    const from = this.#guest(source);
    if (target === source || from.entries().some(([key]) => this.#isNamed(target, key))) return;
    this.#edited(target);
    for (const [, cell] of from.entries()) if (cell !== undefined) cell.shared = true;
    this.#guest(target).assign(from);
    this.#emit("A", target, source);
  }

  /** A number as the key of a record of strings, or a lookup beyond the values of the key type. */
  #number(table: number): void {
    const guest = this.#guest(table);
    const value = this.#random.pick(LOOKUPS);
    if (isNarrow(this.#kind)) {
      if (this.#shape !== "record") this.#emit("q", table, numberText(value), Number(guest.has(value)));
      return;
    }
    if (this.#shape !== "record" || this.#kind !== "str") return;
    // A write needs a number whose text is a key of the pool.
    const [first, ...rest] = LOOKUPS.filter((lookup) => this.#names.includes(String(lookup)));
    if (first === undefined || this.#random.chance(50)) {
      return this.#emit("p", table, numberText(value), guest.get(value)?.n ?? "_");
    }
    const written = this.#random.pick([first, ...rest]);
    if (this.#isNamed(table, written)) return;
    this.#edited(table);
    const n = this.#random.below(100);
    guest.set(written, { n, shared: false });
    this.#emit("P", table, numberText(written), this.#names.indexOf(String(written)), n);
  }

  #loop(table: number, depth: number): void {
    const walk = this.#ids++;
    const form = this.#random.pick(this.#guest(table).loops);
    const eager = this.#random.chance(50);
    let turns = this.#keys.length * 2 + 2;
    let left = false;
    this.#emit("w", walk, table);
    this.#running[table] = (this.#running[table] ?? 0) + 1;
    form.run((key, cell) => {
      this.#emit("v", walk, key === undefined ? "_" : this.#observed(key), cell?.n ?? "_");
      // A loop whose body does nothing ends: `forEach` has no other way to end.
      turns--;
      const quiet = turns < 0 || this.#budget <= 0;
      if (!quiet) {
        if (eager && key !== undefined) this.#turn(table, walk, this.#keys[this.#observed(key)] ?? key, cell);
        for (let steps = this.#random.below(3); steps > 0; steps--) this.#step(depth + 1);
      }
      left = form.breaks && (turns < 0 || this.#random.chance(4));
      return left ? "stop" : "go";
    });
    this.#running[table] = (this.#running[table] ?? 0) - 1;
    if (!left) this.#emit("e", walk);
    this.#emit("x", walk);
  }

  /** Edits at the entry the loop visits: its removal, its removal and insertion, a neighbour. */
  #turn(table: number, walk: number, key: KeyValue, cell: Cell | undefined): void {
    const random = this.#random;
    const guest = this.#guest(table);
    if (this.#shape !== "record" && cell !== undefined && this.#operations.includes("name") && random.chance(30)) {
      this.#mode = "pinned";
      const name = { id: this.#ids++, table, key, cell };
      this.#named.push(name);
      this.#emit("N", walk, name.id);
    }
    if (random.chance(40)) {
      this.#edited(table);
      this.#emit("d", table, this.#index(key), Number(guest.remove(key)));
      if (random.chance(25)) this.#set(table, key);
    }
    if (random.chance(20)) this.#set(table, this.#key());
  }

  #open(table: number): void {
    const iterator = this.#guest(table).iterator();
    if (iterator === undefined || this.#walks.length > 3) return;
    const walk = { id: this.#ids++, table, iterator };
    this.#walks.push(walk);
    this.#running[table] = (this.#running[table] ?? 0) + 1;
    this.#emit("w", walk.id, table);
  }

  #next(): void {
    const walk = this.#walks[this.#random.below(Math.max(1, this.#walks.length))];
    if (walk === undefined) return;
    if (this.#random.chance(10)) {
      this.#walks = this.#walks.filter((other) => other !== walk);
      return this.#leave(walk);
    }
    const step = walk.iterator.next();
    if (step.done === true) this.#emit("e", walk.id);
    else this.#emit("v", walk.id, this.#observed(step.value[0]), step.value[1]?.n ?? "_");
  }

  #leave(walk: Walk): void {
    this.#running[walk.table] = (this.#running[walk.table] ?? 0) - 1;
    this.#emit("x", walk.id);
  }

  #name(table: number, key: KeyValue): void {
    const cell = this.#guest(table).get(key);
    if (cell === undefined || this.#named.length > 4) return;
    this.#mode = "pinned";
    const name = { id: this.#ids++, table, key, cell };
    this.#named.push(name);
    this.#emit("n", table, this.#index(key), name.id);
  }

  #write(): void {
    const name = this.#named[this.#random.below(Math.max(1, this.#named.length))];
    if (name === undefined) return;
    if (name.cell.shared) return this.#emit("r", name.id, name.cell.n);
    this.#emit("+", name.id, ++name.cell.n);
  }

  #end(name: Name): void {
    const inside = this.#guest(name.table).get(name.key) === name.cell;
    const alone = !this.#named.some((other) => other.cell === name.cell);
    if (!inside && alone && this.#random.chance(50)) this.#emit("t", name.id, name.cell.n);
    else {
      this.#emit("r", name.id, name.cell.n);
      this.#emit("f", name.id);
    }
  }
}

/** The line of one seed. */
export function sequence(seed: number): string {
  return new Sequence(seed).run();
}

/** The lines of `count` seeds from `first` on. */
export function sequences(first: number, count: number): string {
  return Array.from({ length: count }, (_, i) => `${sequence(first + i)}\n`).join("");
}
