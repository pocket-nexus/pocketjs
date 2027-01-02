// An empty array beside other elements has the type of their elements.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_between(): i32 {
  const rows = [[1, 2], [], [3]];
  return rows.length * 10 + rows[1]!.length;
}

export function case_first(): i32[][] {
  const rows = [[], [1]];
  rows[0]!.push(5);
  return rows;
}

export function case_float(): f64[][] {
  const rows = [[], [1], [2.5]];
  return rows;
}

export function case_deep(): i32[][][] {
  const rows = [[[]], [[1]], []];
  return rows;
}

export function case_object(): i32 {
  const rows = [{ n: 1, xs: [] }, { n: 2, xs: [1, 2] }];
  return rows[0]!.xs.length * 10 + rows[1]!.xs.length;
}

export function case_text(): string[][] {
  return [[], ["a"]];
}

export function case_named(): i32[][] {
  const a: i32[] = [7];
  const rows = [[], a, [1]];
  return rows;
}

export function case_i64(): i32 {
  const rows = [[1], [] , [2]].map((r) => r.length);
  return rows[0]! + rows[1]!;
}

export function case_cond(): i32 {
  const f = (b: boolean): i32 => { const rows = [b ? [1] : [], []]; return rows[0]!.length; };
  return f(true) * 10 + f(false);
}

export function case_field_empty_both(): i32 {
  const rows = [{ a: [1], b: [2] }, { a: [], b: [] }];
  return rows[1]!.a.length + rows[0]!.b.length;
}
