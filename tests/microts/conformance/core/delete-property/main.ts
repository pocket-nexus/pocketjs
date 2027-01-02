// `delete` of an optional property.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Options {
  a?: i32;
  b: i32;
  c?: { n: i32 };
}

export function case_statement(): Options {
  const o: Options = { a: 1, b: 2, c: { n: 1 } };
  delete o.a;
  delete o.c;
  return o;
}

export function case_absent_already(): Options {
  const o: Options = { b: 2 };
  delete o.a;
  return o;
}

export function case_spread_after(): Options {
  const o: Options = { a: 1, b: 2 };
  delete o.a;
  return { a: 5, ...o };
}

export function case_value(): boolean {
  const o: Options = { a: 1, b: 2 };
  return delete o.a;
}

const read = (o: Options): i32 => o.c?.n ?? 0;

export function case_nested(): i32 {
  const holder: { o: Options } = { o: { a: 1, b: 2, c: { n: 1 } } };
  delete holder.o.c;
  delete holder.o["a"];
  return read(holder.o) + (holder.o.a ?? 10);
}
