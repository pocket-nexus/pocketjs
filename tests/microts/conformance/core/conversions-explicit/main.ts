// Conversions the program writes, and the text of values of each type.
import { type Cap, type f64, type i32, type u8, f32, f64 as toF64, i32 as toI32 } from "@pocketjs/framework/solid/std";

enum Level { Low = 1, High }
enum Name { A = "aa", B = "bb" }

type Id = i32 & { readonly __newtype?: "Id" };

interface Wide { a: i32; b: string }

export function case_number_of_text(): f64[] {
  return [Number("12"), Number(" 3.5 "), Number(""), Number("0x10"), +"7"];
}

export function case_number_of_boolean(): f64[] {
  const t = true as boolean;
  return [Number(t), Number(!t)];
}

export function case_boolean_of(): boolean[] {
  const s: string = "";
  const n: f64 = NaN;
  const o: i32 | undefined = undefined;
  return [Boolean(s), Boolean("a"), Boolean(n), Boolean(o), !!1, !!0];
}

export function case_string_of(): string[] {
  const n: i32 | null = null;
  const id: Id = 4;
  return [String(1.5), String(true), String(Level.High), String(Name.B), String(n), String(id), String(undefined)];
}

export function case_text_parts(): string {
  const n: i32 = 3;
  const id: Id = 4;
  const b = false as boolean;
  return `${n}|${b}|${Level.Low}|${Name.A}|${id}|${null}|${"x"}|${1 + 1}|${-0.5}`;
}

export function case_only_part(): string {
  const n: i32 = 3;
  return `${n}` + `${"s"}` + `` + `t`;
}

export function case_enum_as_number(): i32[] {
  const f = (l: Level): i32 => l;
  return [f(Level.High), Level.Low + 1, Level.High * 2];
}

export function case_enum_compared(): boolean[] {
  const f = (l: Level, n: i32): boolean[] => [l === n, l > n, l === Level.High];
  return f(Level.High, 1);
}

export function case_id_and_number(): boolean[] {
  const f = (id: Id, n: i32): boolean[] => [id === n, id < n, id !== 4];
  return f(4, 5);
}

export function case_assertion_wider(): i32 {
  const w = { a: 1 as i32, b: "x" };
  const v = w as Wide;
  return (v as { a: i32 }).a;
}

export function case_satisfies(): i32 {
  const t = { low: 1, high: 2 } satisfies Record<"low" | "high", i32>;
  const xs = [1, 2] satisfies i32[];
  return t.low + t.high + xs.length;
}

export function case_capacity_text(): string {
  const s: Cap<string, 16> = "ab";
  const t: string = s;
  return t.toUpperCase() + s.length + (s === "ab") + `${s}!`;
}

export function case_capacity_array(): i32[] {
  const xs: Cap<i32[], 4> = [1];
  xs.push(2);
  const ys: readonly i32[] = xs;
  return [...ys, xs.length];
}

export function case_int_and_float(): f64[] {
  const n: i32 = 7;
  const x: f64 = 2.9;
  return [toF64(n) / 2, toF64(toI32(x)), toF64(toI32(-x)), Math.round(x), toF64(f32(0.1)), n / 2];
}

export function case_u8_text(): string {
  const b: u8 = 65;
  return String.fromCharCode(b) + `${b}`;
}

export function case_boolean_logic(): boolean[] {
  const a = true as boolean;
  const b = false as boolean;
  return [a === b, a !== b, a && !b, a || b, (a ? b : a) === false];
}
