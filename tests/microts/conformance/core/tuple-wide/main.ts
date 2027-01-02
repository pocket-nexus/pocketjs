// A tuple with more elements than the tuples of the output language have operations for.
import { type f64, type i32, equals } from "@pocketjs/framework/solid/std";

type Wide = [i32, i32, i32, i32, i32, i32, i32, i32, i32, i32, i32, i32, string, f64];

const make = (n: i32): Wide => [n, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, `t${n}`, 0.5];

export function case_returned(): Wide {
  return make(1);
}

export function case_written(): string {
  const t = make(1);
  t[0] = 9;
  t[12] += "!";
  t[13] *= 3;
  return `${t[0]}${t[12]}${t[13]}`;
}

export function case_equal(): boolean[] {
  const other = make(1);
  other[13] = 1;
  return [equals(make(1), make(1)), equals(make(1), make(2)), equals(make(1), other)];
}

export function case_in_array(): Wide[] {
  const ts = [make(1), make(2)];
  ts.reverse();
  const t = ts.pop()!;
  t[1] = 0;
  ts.push(t);
  return ts;
}

export function case_length(): i32 {
  let s: i32 = 0;
  for (const t of [make(3), make(4)]) s += t[0] * t.length;
  return s;
}

export function case_optional(): (Wide | undefined)[] {
  const pick = (n: i32): Wide | undefined => (n > 0 ? make(n) : undefined);
  return [pick(1), pick(0)];
}

export function case_destructured(): string {
  const [a, , , , , , , , , , , l, name] = make(5);
  return `${a}${l}${name}`;
}

export function case_field_swapped(): string {
  const o = { t: make(1) };
  const old = o.t;
  o.t = make(2);
  return old[12] + o.t[12];
}
