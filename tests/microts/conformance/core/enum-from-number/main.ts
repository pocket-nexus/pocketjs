// `as` turns a number or a text into a value of an enumeration.
import type { i32 } from "@pocketjs/framework/solid/std";

enum Level { Low, Mid = 5, High }
enum Side { Left = "left", Right = "right" }

type Digit = 0 | 1 | 2;
type Word = "on" | "off";

export function case_numeric_enum(): string[] {
  const show = (n: i32): string => ((n as Level) === Level.Mid ? "mid" : "other");
  return [show(5), show(0), show(6)];
}

export function case_numeric_literals(): Digit[] {
  const d = (n: i32): Digit => n as Digit;
  return [d(0), d(2)];
}

export function case_string_enum(): Side {
  const text = (n: i32): string => (n > 0 ? "right" : "left");
  return text(1) as Side;
}

export function case_string_literals(): string {
  const text = (n: i32): string => (n > 0 ? "on" : "off");
  const w = text(1) as Word;
  switch (w) { case "on": return "is on"; case "off": return "is off"; }
}

export function case_checked_before(): Word {
  const parse = (s: string): Word => (s === "on" || s === "off" ? s : "off");
  return parse("on");
}

export function case_array_of_enum(): Level[] {
  const raw: i32[] = [0, 5, 6];
  return raw.map((n) => n as Level);
}

export function case_option(): string {
  const w = (s: string | undefined): Word | undefined => s as Word | undefined;
  return `${w("on")} ${w(undefined)}`;
}
