// `&&`, `||` and `??` give the value of one of their operands.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Badge {
  text: string;
  size?: i32;
}

export function case_and_of_strings(): string[] {
  const suffix = (name: string, unit: string): string => name && unit;
  return [suffix("a", "px"), suffix("", "px"), suffix("a", "")];
}

export function case_and_of_numbers(): i32[] {
  const both = (a: i32, b: i32): i32 => a && b;
  return [both(2, 3), both(0, 3), both(2, 0)];
}

export function case_and_after_optional(): (string | undefined)[] {
  const text = (badge: Badge | undefined): string | undefined => badge && badge.text;
  return [text({ text: "new" }), text({ text: "" }), text(undefined)];
}

export function case_or_of_strings(): string {
  const first: string = "";
  const second: string = "";
  return first || second || "last";
}

export function case_or_after_optional(): i32[] {
  const size = (badge: Badge): i32 => badge.size || 12;
  return [size({ text: "" }), size({ text: "", size: 0 }), size({ text: "", size: 20 })];
}

export function case_coalesce_after_optional(): i32[] {
  const size = (badge: Badge): i32 => badge.size ?? 12;
  return [size({ text: "" }), size({ text: "", size: 0 }), size({ text: "", size: 20 })];
}

export function case_or_of_floats(): f64[] {
  const scale = (value: f64): f64 => value || 1;
  return [scale(0), scale(NaN), scale(-0.5)];
}

export function case_or_of_objects(): string {
  const pick = (badge: Badge | undefined, other: Badge): Badge => badge || other;
  return pick(undefined, { text: "b" }).text + pick({ text: "a" }, { text: "b" }).text;
}

export function case_operands_run_once(): string[] {
  const trace: string[] = [];
  const say = (text: string): string => {
    trace.push(text);
    return text;
  };
  const a = say("x") && say("y");
  const b = say("z") || say("never");
  const c = say("") || say("w");
  return [a, b, c, trace.join(",")];
}

export function case_mixed_operators(): i32[] {
  const pick = (a: i32, b: i32 | undefined, c: i32): i32 => (a && (b ?? c)) || -1;
  return [pick(1, 5, 9), pick(1, undefined, 9), pick(0, 5, 9), pick(1, 0, 9)];
}
