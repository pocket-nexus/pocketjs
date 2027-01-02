// The ways a constructor gives its fields their values.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

class A {
  n: i32;
  s: string;

  constructor(b: boolean) {
    if (b) { this.n = 1; this.s = "a"; } else { this.n = 2; this.s = "b"; }
  }
}

export function case_if(): string {
  const x = new A(true);
  const y = new A(false);
  return `${x.n}${x.s}${y.n}${y.s}`;
}

class B {
  n: i32;

  constructor(k: i32) {
    switch (k) {
      case 0: this.n = 10; break;
      case 1: this.n = 11; break;
      default: this.n = 12;
    }
  }
}

export function case_switch(): i32[] {
  return [new B(0).n, new B(1).n, new B(5).n];
}

class C {
  n: i32;

  constructor(k: i32) { do { this.n = k; k++; } while (k < 3); }
}

export function case_do(): i32[] {
  return [new C(0).n, new C(7).n];
}

class D {
  a: i32;
  b: i32;

  constructor(p: readonly [i32, i32]) { [this.a, this.b] = p; }
}

export function case_array_pattern(): i32 {
  const d = new D([3, 4]);
  return d.a * 10 + d.b;
}

class E {
  a: i32;
  b: string;

  constructor(p: { a: i32; b: string }) { ({ a: this.a, b: this.b } = p); }
}

export function case_object_pattern(): string {
  const e = new E({ a: 1, b: "q" });
  return e.b + e.a;
}

class F {
  a: i32;
  b: i32;

  constructor() { this.a = this.b = 5; }
}

export function case_chained(): i32 {
  const f = new F();
  return f.a + f.b;
}

class G {
  a: i32;
  b: i32;

  constructor() { (this.a = 1), (this.b = this.a + 1); }
}

export function case_comma(): i32 {
  const g = new G();
  return g.a * 10 + g.b;
}

class H {
  a: i32;

  constructor(n: i32) {
    { this.a = n; }
    if (n > 1) return;
    this.a += 100;
  }
}

export function case_return_early(): i32[] {
  return [new H(1).a, new H(2).a];
}

class I {
  a?: i32;
  b: i32 | undefined;
  c: string | null = null;

  constructor(n: i32) {
    if (n > 0) this.a = n;
    if (n > 1) this.b = n;
  }
}

export function case_optional_fields(): I[] {
  return [new I(0), new I(1), new I(2)];
}

class J {
  xs: i32[];
  total: i32;

  constructor(n: i32) {
    this.xs = [];
    for (let i: i32 = 0; i < n; i++) this.xs.push(i);
    this.total = this.xs.reduce((a, b) => a + b, 0);
  }
}

export function case_loop_then_use(): i32 {
  return new J(5).total;
}

class K {
  readonly size = 4;
  readonly area = this.size * this.size;
  name = `k${this.area}`;
}

export function case_field_reads_field(): string {
  return new K().name;
}

class L {
  private v: f64 = 0;

  get value() { return this.v; }

  set value(x) { this.v = x * 2; }
}

export function case_setter_type_from_getter(): f64 {
  const l = new L();
  l.value = 4;
  l.value += 1;
  return l.value;
}

class M {
  n: i32;

  constructor(n?: i32) { const k = n ?? 7; this.n = k; }

  static of(n: i32): M { return new M(n); }
}

export function case_default_arg(): i32 {
  return new M().n + M.of(3).n;
}

class N {
  constructor(public x: i32, readonly y: i32 = x + 1, private z = "z") {}

  text(): string {
    return `${this.x},${this.y},${this.z}`;
  }
}

export function case_parameter_properties(): string {
  return new N(1).text() + new N(1, 5, "q").text();
}

class O {
  n: i32;

  constructor(a: i32[]) {
    const first = a[0];
    if (first === undefined) { this.n = -1; } else if (first > 5) { this.n = 5; } else { this.n = first; }
  }
}

export function case_else_if(): i32[] {
  return [new O([]).n, new O([9]).n, new O([2]).n];
}

class P {
  static count: i32 = 0;
  static { P.count = 5; }

  static bump(): i32 { return ++P.count; }
}

export function case_static_block(): i32 {
  return P.bump() + P.bump();
}

class Q {
  n: i32 = 0;

  constructor() {
    const add = (k: i32): void => { this.n += k; };
    add(2);
    add(3);
  }
}

export function case_arrow_in_ctor(): i32 {
  return new Q().n;
}

class R {
  a: i32 = 1;

  constructor() { this.a = this.twice(); }

  twice(): i32 { return this.a * 2; }
}

export function case_method_in_ctor(): i32 {
  return new R().a;
}
