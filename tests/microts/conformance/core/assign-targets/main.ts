// An assignment that reads its target: each part of the target is evaluated once.
import type { f64, i32, u8 } from "@pocketjs/framework/solid/std";

class Dial {
  private value: f64 = 2;
  private label: string | null = null;
  on: boolean = false;
  reads: i32 = 0;
  static shared: i32 = 3;

  get level(): f64 {
    this.reads++;
    return this.value;
  }

  set level(v: f64) {
    this.value = v;
  }

  get name(): string | null {
    this.reads++;
    return this.label;
  }

  set name(v: string | null) {
    this.label = v;
  }

  get active(): boolean {
    return this.on;
  }

  set active(v: boolean) {
    this.on = v;
  }
}

interface Row { n: i32; note?: string; cells: i32[]; next: Row | null }

const row = (n: i32): Row => ({ n, cells: [n, n + 1], next: null });

export function case_power(): f64[] {
  let a: f64 = 3;
  a **= 2;
  const o = { x: 2.5 };
  o.x **= 2;
  const xs: f64[] = [2];
  xs[0]! **= 3;
  return [a, o.x, xs[0]!];
}

export function case_accessor_power(): f64 {
  const d = new Dial();
  d.level **= 3;
  const v = d.level;
  return v * 10 + (d.reads === 2 ? 1 : 0);
}

export function case_accessor_nullish(): string {
  const d = new Dial();
  d.name ??= "first";
  d.name ??= "second";
  return `${d.name} ${d.reads}`;
}

export function case_accessor_or(): boolean[] {
  const d = new Dial();
  d.active ||= true;
  d.active &&= false;
  return [d.active, (d.active ||= true)];
}

export function case_accessor_increment(): f64[] {
  const d = new Dial();
  const a = d.level++;
  const b = ++d.level;
  d.level -= 0.5;
  return [a, b, d.level];
}

export function case_static(): i32 {
  Dial.shared += 4;
  const old = Dial.shared++;
  return old * 100 + Dial.shared;
}

export function case_optional_field(): string {
  const r = row(1);
  r.note ??= "a";
  r.note += "b";
  r.note ||= "c";
  return r.note;
}

export function case_text_or(): string {
  let s = "";
  s ||= "x";
  s &&= s + "y";
  return s;
}

export function case_target_once(): string {
  const log: string[] = [];
  const rows = [row(1), row(2)];
  const at = (i: i32): i32 => { log.push(`i${i}`); return i; };
  rows[at(1)]!.cells[at(0)]! += at(5);
  return log.join() + rows[1]!.cells.join();
}

export function case_element_update(): i32[] {
  const r = row(4);
  const a = r.cells[0]!++;
  const b = --r.cells[1]!;
  return [a, b, ...r.cells];
}

export function case_u8_elements(): u8[] {
  const xs: u8[] = [240, 7];
  xs[0]! += 10;
  xs[1]! -= 5;
  let v: u8 = 254;
  v++;
  return [...xs, v];
}

export function case_bits(): i32[] {
  let a: i32 = 0b1100;
  a &= 0b0110;
  a |= 1;
  a ^= 0xf;
  a <<= 3;
  a >>= 1;
  const o = { f: 255 as i32 };
  o.f >>= 4;
  return [a, o.f];
}

export function case_remainder(): string {
  let a: i32 = -17;
  a %= 5;
  let b: f64 = 7.5;
  b %= 2;
  b /= 2;
  return `${a} ${b}`;
}

export function case_value_of_assignment(): i32[] {
  let a: i32 = 1;
  let b: i32 = 2;
  const c = (a = b += 3) + 1;
  const xs: i32[] = [0];
  const d = (xs[0] = c * 2);
  return [a, b, c, d];
}

export function case_nullish_element(): i32[] {
  const xs: (i32 | undefined)[] = [undefined, 2];
  xs[0] ??= 7;
  xs[1] ??= 8;
  return xs.map((x) => x ?? -1);
}

export function case_nullish_object(): i32 {
  const r = row(1);
  r.next ??= row(5);
  r.next ??= row(6);
  r.next.n += 1;
  return r.next.n;
}

export function case_nullish_keyed(): string {
  type K = "a" | "b";
  const t: Record<K, string | undefined> = { a: undefined, b: "B" };
  const k = (n: i32): K => (n > 0 ? "a" : "b");
  t[k(1)] ??= "new";
  t[k(0)] ??= "new";
  return `${t.a}${t.b}`;
}

export function case_length_as_value(): i32 {
  const xs: i32[] = [1, 2, 3];
  const n = (xs.length = 0);
  xs.push(4);
  return n * 10 + xs.length;
}
