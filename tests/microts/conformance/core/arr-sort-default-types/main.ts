// The sort without a comparator compares texts, for each type of number.
import { type f32, type f64, type i32, type u8, f32 as toF32 } from "@pocketjs/framework/solid/std";

export function case_int(): i32[] {
  const xs: i32[] = [10, 9, -1, 1, 100];
  return xs.sort();
}

export function case_float(): f64[] {
  const xs: f64[] = [10.5, 9, 1e21, -0.5, 1e-7];
  return xs.sort();
}

export function case_single(): string {
  const xs: f32[] = [toF32(0.3), toF32(0.1), toF32(10), toF32(9)];
  return xs.sort().map((x) => (x > 5 ? `${x}` : x > 0.2 ? "0.3" : "0.1")).join();
}

export function case_bytes(): u8[] {
  const xs: u8[] = [200, 30, 4];
  return xs.sort();
}

export function case_booleans(): string {
  const xs: boolean[] = [true, false, true];
  return xs.sort().map((x) => (x ? "t" : "f")).join("");
}

export function case_enum(): string {
  const xs: ("b" | "a" | "c")[] = ["c", "a", "b"];
  return xs.sort().join();
}

export function case_descending(): i32[] {
  const xs: i32[] = [3, 10, 2];
  xs.sort();
  xs.reverse();
  return xs;
}
