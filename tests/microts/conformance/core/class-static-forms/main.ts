// Members of the class itself: fields, accessors, methods and blocks.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

class Counter {
  static total: i32 = 0;
  static readonly names: string[] = ["zero"];
  static last: string | undefined;
  static #hidden: i32 = 2;
  static {
    Counter.total = 10;
    Counter.names.push("one");
  }

  static get doubled(): i32 {
    return Counter.total * 2;
  }

  static set doubled(v: i32) {
    Counter.total = v - 1;
  }

  static make(step: i32): Counter {
    Counter.total += step;
    Counter.last = `s${step}`;
    return new Counter(step);
  }

  static hide(n: i32): i32 {
    Counter.#hidden += n;
    return Counter.#hidden;
  }

  constructor(readonly step: i32) {}

  add(): i32 {
    Counter.total += this.step;
    return Counter.total;
  }
}

class Shape {
  static readonly unit: f64 = 0.5;
  static area = (n: f64): f64 => n * Shape.unit;
  static origin = { x: 1 as i32, y: 2 as i32 };
}

class Sink {
  private last: i32 = 0;

  set value(v: i32) { this.last = v * 2; }

  read(): i32 { return this.last; }
}

export function case_field(): i32 {
  return Counter.total;
}

export function case_block(): string {
  return Counter.names.join();
}

export function case_getter(): i32 {
  return Counter.doubled;
}

export function case_setter(): i32 {
  Counter.doubled = 31;
  return Counter.total;
}

export function case_setter_compound(): i32 {
  Counter.doubled = 20;
  Counter.doubled += 6;
  return Counter.total;
}

export function case_method(): i32 {
  const c = Counter.make(5);
  return c.add() - c.step;
}

export function case_absent_then_set(): string {
  const before = Counter.last;
  Counter.make(1);
  return `${before} ${Counter.last}`;
}

export function case_private(): i32 {
  return Counter.hide(3) + Counter.hide(1);
}

export function case_function_field(): f64 {
  return Shape.area(3);
}

export function case_object_field(): i32 {
  Shape.origin.x += 4;
  const o = Shape.origin;
  o.y = 7;
  return Shape.origin.x * 10 + Shape.origin.y;
}

export function case_setter_only(): i32 {
  const s = new Sink();
  s.value = 21;
  return s.read();
}

export function case_setter_result(): i32 {
  const s = new Sink();
  const v = (s.value = 4);
  return v * 10 + s.read();
}
