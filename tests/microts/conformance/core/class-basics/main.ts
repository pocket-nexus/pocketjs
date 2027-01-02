import { f64, type i32 } from "@pocketjs/framework/solid/std";

class Vector {
  x: f64;
  y: f64;

  constructor(x: f64, y: f64) {
    this.x = x;
    this.y = y;
  }

  lengthSquared(): f64 {
    return this.x * this.x + this.y * this.y;
  }

  plus(other: Vector): Vector {
    return new Vector(this.x + other.x, this.y + other.y);
  }

  text(): string {
    return `(${this.x}, ${this.y})`;
  }
}

export function case_construct_and_read(): f64[] {
  const v = new Vector(1.5, -2);
  return [v.x, v.y];
}

export function case_method(): f64 {
  return new Vector(3, 4).lengthSquared();
}

export function case_method_returns_instance(): string {
  const a = new Vector(1, 2);
  const b = new Vector(0.5, 0.25);
  return a.plus(b).plus(a).text();
}

class Timer {
  elapsed: i32 = 0;
  label: string = "timer";
  readonly laps: i32[] = [];

  tick(amount: i32 = 1): void {
    this.elapsed += amount;
  }

  lap(): i32 {
    this.laps.push(this.elapsed);
    return this.laps.length;
  }

  report(): string {
    return `${this.label} ${this.elapsed} [${this.laps.join(" ")}]`;
  }
}

export function case_field_initialisers(): string {
  return new Timer().report();
}

export function case_method_changes_fields(): string {
  const timer = new Timer();
  timer.tick();
  timer.tick(10);
  timer.lap();
  timer.tick();
  timer.lap();
  return timer.report();
}

export function case_field_write_from_outside(): string {
  const timer = new Timer();
  timer.label = "race";
  timer.elapsed += 5;
  return timer.report();
}

export function case_instances_are_separate(): i32[] {
  const a = new Timer();
  const b = new Timer();
  a.tick(3);
  b.tick(4);
  a.lap();
  return [a.elapsed, b.elapsed, a.laps.length, b.laps.length];
}

class Range {
  private readonly low: i32;
  private readonly high: i32;

  constructor(a: i32, b: i32) {
    this.low = a < b ? a : b;
    this.high = a < b ? b : a;
  }

  contains(value: i32): boolean {
    return value >= this.low && value <= this.high;
  }

  size(): i32 {
    return this.high - this.low + 1;
  }

  middle(): f64 {
    return f64(this.low + this.high) / 2;
  }
}

export function case_constructor_logic(): string {
  const range = new Range(9, 2);
  return `${range.size()} ${range.contains(2)} ${range.contains(10)} ${range.middle()}`;
}

class Temperature {
  constructor(public celsius: f64) {}

  fahrenheit(): f64 {
    return this.celsius * 1.8 + 32;
  }
}

export function case_parameter_property(): f64[] {
  const t = new Temperature(100);
  t.celsius -= 50;
  return [t.celsius, t.fahrenheit()];
}
