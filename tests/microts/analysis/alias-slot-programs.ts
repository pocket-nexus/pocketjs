// Random programs whose positions are integers in fields, in a module-level variable and in
// a variable that a stored function shares: ring buffers and stacks, with everything between
// two reads of a position that can change it. An element that was taken out is written
// afterwards, which shows a position that was wrongly taken for another one.

import { random, type RandomModule } from "./alias-programs.ts";

const TYPES = `interface P { x: i32; }
interface At { h: i32; }
interface R { xs: P[]; h: i32; n: i32; in: At; keep: P; }
const made = (): R => ({ xs: [{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }], h: 1, n: 2, in: { h: 1 }, keep: { x: 9 } });
const set = (r: R, v: i32): void => { r.h = v; };
const setIn = (at: At, v: i32): void => { at.h = v; };
const next = (r: R): i32 => { r.h = (r.h + 1) % 4; return r.h; };
const same = (r: R): i32 => r.h + r.n;
`;

/** A record that holds an array and positions in it, and the name of its inner record. */
interface Ring {
  readonly name: string;
  readonly inner: string;
}

export function randomSlotModule(seed: number, count: number): RandomModule {
  const lines = TYPES.trimEnd().split("\n");
  const cases: { name: string; from: number; to: number }[] = [];
  for (let i = 0; i < count; i++) {
    const text = new Generator(random(seed * 1000 + i), String(i)).program().trimEnd().split("\n");
    cases.push({ name: `case${i}`, from: lines.length + 1, to: lines.length + text.length });
    lines.push(...text);
  }
  return { source: `${lines.join("\n")}\n`, cases };
}

class Generator {
  private counter = 0;
  private rings: readonly Ring[] = [];
  private items: readonly string[] = [];
  private numbers: readonly string[] = [];

  constructor(
    private readonly next: () => number,
    private readonly id: string,
  ) {}

  program(): string {
    const { id } = this;
    const global: Ring = { name: `gr${id}`, inner: `gr${id}.in` };
    const out = [`let gr${id}: R = made();`, `let gh${id}: i32 = 1;`, `const bump${id} = (): void => { gh${id} = (gh${id} + 1) % 4; };`, `const reset${id} = (): void => { gr${id}.h = 2; };`];
    // A function that takes an element out of a ring, as a method does.
    this.rings = [global, { name: "r", inner: "r.in" }];
    out.push(`const take${id} = (r: R): P => {`, `const v = r.xs[${this.position("r")}]!;`, ...this.statements(1 + this.int(3), 1), "return v;", "};");
    this.rings = [global, { name: "a", inner: "a.in" }];
    this.items = ["p"];
    this.numbers = ["i"];
    const body = ["const log: i32[] = [];", "const a = made();", "let p: P = { x: 5 };", "let i: i32 = 1;", "const rs: R[] = [made(), made(), made(), made()];", ...this.statements(5 + this.int(7), 0)];
    for (const name of [...new Set(["rs[0]!", "rs[1]!", "rs[2]!", "rs[3]!", ...this.rings.map((ring) => ring.name)])]) body.push(`for (const q of ${name}.xs) log.push(q.x);`, `log.push(${name}.keep.x);`, `log.push(${name}.h);`, `log.push(${name}.in.h);`);
    for (const item of this.items) body.push(`log.push(${item}.x);`);
    out.push(`export function case${id}(): i32[] {`, ...body, "return log;", "}");
    return out.join("\n");
  }

  private int(below: number): number {
    return Math.floor(this.next() * below);
  }

  private chance(part: number): boolean {
    return this.next() < part;
  }

  private pick<T>(from: readonly T[]): T {
    const item = from[this.int(from.length)];
    if (item === undefined) throw new Error("nothing to choose from");
    return item;
  }

  private name(prefix: string): string {
    return `${prefix}${this.counter++}`;
  }

  /** A position in an array, mostly one that the record of the array holds. */
  private position(ring: string): string {
    const slots = [`${ring}.h`, `${ring}.h`, `${ring}.h`, `${ring}.in.h`, `${ring}.n`, `gh${this.id}`, ...this.numbers];
    const at = this.pick(slots);
    // `k` and `j` are constant or count the rounds of a loop.
    if (!/^[kj]/.test(at) && this.chance(0.15)) return this.pick([`${at}++`, `${at}--`, `++${at}`, `--${at}`, `${at} += 1`, `${at} = ${this.int(3)}`]);
    return this.chance(0.7) ? at : this.pick([`${at} - 1`, `${at} + 1`, String(this.int(4)), `(${at} + 1) % 4`]);
  }

  private statements(count: number, depth: number): string[] {
    const outer = { items: this.items, numbers: this.numbers, rings: this.rings };
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(...this.statement(depth));
    if (depth > 0) ({ items: this.items, numbers: this.numbers, rings: this.rings } = outer);
    return out;
  }

  private statement(depth: number): string[] {
    const { name, inner } = this.pick(this.rings);
    const at = this.position(name);
    switch (this.int(depth > 1 ? 15 : 19)) {
      case 0:
      case 1: {
        // The element leaves its slot, and is written at once or at the end.
        const item = this.name("v");
        this.items = [...this.items, item];
        const between = this.chance(0.5) ? [] : this.change(name, inner);
        const again = this.chance(0.7) ? at : this.position(name);
        return [`const ${item} = ${name}.xs[${at}]!;`, ...between, `${name}.xs[${again}] = { x: ${10 + this.int(80)} };`, ...(this.chance(0.5) ? [`${item}.x += 100;`] : [])];
      }
      case 2:
        return [`${name}.xs[${at}]!.x += ${1 + this.int(9)};`];
      case 3:
        return [`${name}.keep = ${name}.xs[${at}]!;`, ...(this.chance(0.6) ? [`${name}.xs[${at}] = { x: ${10 + this.int(80)} };`] : [])];
      case 4:
        return [`${name}.xs[${at}] = ${this.pick([`{ x: ${this.int(90)} }`, `${name}.keep`, ...this.items])};`];
      case 5:
        return this.items.length === 0 ? [] : [`${this.pick(this.items)}.x = ${this.int(90)};`];
      case 6: {
        const number = this.name("k");
        this.numbers = [...this.numbers, number];
        return [`const ${number} = ${this.pick([`${name}.h`, `${name}.in.h`, `${name}.h - 1`, `gh${this.id}`])};`];
      }
      case 7:
        return [this.pick([`${name}.keep.x += 3;`, `${name}.xs.reverse();`, `${name}.xs.push({ x: 7 });`, `${name}.xs.shift();`, `${name}.xs.unshift({ x: 8 });`, `${name}.xs.splice(${at}, 1);`])];
      case 8: {
        // The function is made after the variables it names, and leaves names of its own behind.
        if (depth > 0) return this.change(name, inner);
        const item = this.name("v");
        this.items = [...this.items, item];
        return [`const ${item} = take${this.id}(${name});`, ...(this.chance(0.6) ? [`${item}.x += 50;`] : [])];
      }
      case 9:
      case 10:
      case 11:
      case 12:
        return this.change(name, inner);
      case 13:
      case 14: {
        // A record in an array, whose place depends on a position too.
        if (!this.numbers.includes("i")) return this.change(name, inner);
        const ring = this.name("e");
        this.rings = [...this.rings, { name: ring, inner: `${ring}.in` }];
        return [`const ${ring} = rs[${this.pick(["i", "i", "0", "1"])}]!;`];
      }
      case 15:
        return [`if (${name}.h > ${this.int(3)}) {`, ...this.statements(1 + this.int(2), depth + 1), ...(this.chance(0.5) ? ["} else {", ...this.statements(1 + this.int(2), depth + 1)] : []), "}"];
      case 16: {
        const counter = this.pick([`${name}.h`, `${name}.in.h`, `${name}.n`]);
        // The body can set the counter back.
        const rounds = this.name("w");
        return [`let ${rounds}: i32 = 0;`, `for (${counter} = 0; ${counter} < 3; ${counter}++) {`, `${rounds}++;`, `if (${rounds} > 4) break;`, ...this.statements(1 + this.int(2), depth + 1), "}"];
      }
      case 17: {
        const index = this.name("j");
        this.numbers = [...this.numbers, index];
        const body = this.statements(1 + this.int(3), depth + 1);
        this.numbers = this.numbers.filter((number) => number !== index);
        return [`for (let ${index}: i32 = 0; ${index} < 2; ${index}++) {`, ...body, "}"];
      }
      default: {
        const call = this.name("f");
        return [`const ${call} = (): void => {`, ...this.statements(1 + this.int(2), depth + 1), "};", ...this.statements(1, depth + 1), `${call}();`];
      }
    }
  }

  /** Something that changes a position, or a slot near one. */
  private change(name: string, inner: string): string[] {
    const { id } = this;
    const free = this.numbers.includes("i") ? ["i = (i + 1) % 4;", "i = i === 0 ? 1 : 0;", "i = i === 0 ? 1 : 0;", "i++;", `i = ${name}.h;`, `${name}.h = i;`, `${name}.h = i;`, `${name}.h = i;`] : [];
    const other = this.name("s");
    return [
      this.pick([
        `${name}.h = ${this.int(4)};`,
        `${name}.h = (${name}.h + 1) % 4;`,
        `${name}.h++;`,
        `${name}.h -= 1;`,
        `${name}.h = ${name}.h;`,
        `${name}.h = ${name}.n;`,
        `${name}.n = ${name}.h - 1;`,
        `${inner}.h = ${name}.h;`,
        `${name}.in = { h: ${this.int(4)} };`,
        `set(${name}, ${this.int(4)});`,
        `setIn(${inner}, ${this.int(4)});`,
        `next(${name});`,
        `same(${name});`,
        `gh${id} = ${name}.h;`,
        `bump${id}();`,
        `reset${id}();`,
        `const ${other} = ${name}.in; ${other}.h = ${this.int(4)};`,
        `const ${other} = ${name}; ${other}.h = ${this.int(4)};`,
        ...free,
      ]),
    ];
  }
}
