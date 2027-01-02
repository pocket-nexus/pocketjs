// Values of an enumeration are ordered by the numbers or the texts they stand for, not by their place in the declaration.
import type { i32 } from "@pocketjs/framework/solid/std";

enum Level { High = 30, Low = 10, Mid = 20 }
enum Plain { A, B, C }

type Size = "m" | "xl" | "s";
type Step = 5 | 1 | 3;

enum Half { Two = 2, Half = 0.5 }

export function case_numbers(): boolean[] {
  const f = (a: Level, b: Level): boolean[] => [a < b, a <= b, a > b, a >= b];
  return [...f(Level.Low, Level.High), ...f(Level.Mid, Level.Mid), ...f(Level.High, Level.Mid)];
}

export function case_consecutive(): boolean[] {
  const f = (a: Plain, b: Plain): boolean => a < b;
  return [f(Plain.A, Plain.C), f(Plain.C, Plain.B)];
}

export function case_texts(): boolean[] {
  const f = (a: Size, b: Size): boolean[] => [a < b, a > b];
  return [...f("m", "xl"), ...f("xl", "s"), ...f("s", "s")];
}

export function case_literal_numbers(): boolean[] {
  const f = (a: Step, b: Step): boolean => a > b;
  return [f(5, 1), f(1, 3), f(3, 3)];
}

export function case_fractions(): boolean {
  const f = (a: Half, b: Half): boolean => a < b;
  return f(Half.Half, Half.Two);
}

export function case_sorted(): string {
  const xs: Size[] = ["xl", "m", "s"];
  xs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return xs.join();
}

export function case_sum(): i32 {
  let s: i32 = 0;
  for (const l of [Level.High, Level.Low] as Level[]) s += l;
  return s;
}

export function case_maximum(): Level {
  const all: Level[] = [Level.Low, Level.High, Level.Mid];
  let top: Level = Level.Low;
  for (const l of all) if (l > top) top = l;
  return top;
}
