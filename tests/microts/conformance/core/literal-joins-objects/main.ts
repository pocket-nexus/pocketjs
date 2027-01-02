// Object literals of one array, or of two branches, join field by field.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_numbers(): f64 {
  const rows = [{ w: 1 }, { w: 2.5 }];
  let s: f64 = 0;
  for (const row of rows) s += row.w;
  return s;
}

export function case_nested(): f64[] {
  const rows = [{ size: { w: 1, h: 2.5 } }, { size: { w: 0.5, h: 3 } }];
  return rows.map((row) => row.size.w * row.size.h);
}

export function case_absent_field(): string {
  const rows = [{ id: 1, note: "a" }, { id: 2, note: undefined }];
  return rows.map((row) => `${row.id}${row.note ?? "-"}`).join();
}

export function case_null_field(): string {
  const rows = [{ next: null }, { next: "b" }];
  return rows.map((row) => row.next ?? "-").join();
}

export function case_missing_field(): string {
  const rows = [{ id: 1, tag: "x" }, { id: 2 }];
  return rows.map((row) => `${row.id}${row.tag ?? "-"}`).join();
}

export function case_branches(): f64[] {
  const f = (b: boolean): f64 => { const o = b ? { v: 1, k: "a" } : { v: 0.25, k: "b" }; return o.v; };
  return [f(true), f(false)];
}

export function case_tuples(): string {
  const rows = [["a", 1], ["b", 2]] as [string, i32][];
  return rows.map(([k, v]) => k + v).join();
}

export function case_arrays(): i32 {
  const rows = [[1, 2], [4], [3]];
  return rows.length + (rows[0]?.length ?? 0) + (rows[1]?.length ?? 0);
}
