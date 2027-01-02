// Comparisons between types that are not equal, and with absent values.
import type { f64, i32, u8 } from "@pocketjs/framework/solid/std";

type AB = "a" | "b";
type BC = "b" | "c";

enum N { X, Y }
enum S { P = "p", Q = "q" }

export function case_two_literal_unions(): boolean[] {
  const f = (x: AB, y: BC): boolean => x === y;
  return [f("a", "b"), f("b", "b")];
}

export function case_union_and_string(): boolean[] {
  const f = (x: AB, y: string): boolean => x === y;
  return [f("a", "a"), f("a", "z")];
}

export function case_enum_and_number(): boolean[] {
  const f = (x: N, n: i32): boolean => x === n;
  return [f(N.Y, 1), f(N.X, 1)];
}

export function case_string_enum(): boolean[] {
  const f = (x: S): boolean => x === S.Q;
  return [f(S.P), f(S.Q)];
}

export function case_option_and_value(): boolean[] {
  const f = (x: i32 | undefined, n: i32): boolean => x === n;
  return [f(1, 1), f(undefined, 1), f(0, 0)];
}

export function case_two_options(): boolean[] {
  const f = (x: i32 | undefined, y: i32 | undefined): boolean => x === y;
  return [f(1, 1), f(undefined, undefined), f(1, undefined), f(undefined, 0)];
}

export function case_option_null_and_undefined(): boolean[] {
  const f = (x: i32 | undefined, y: i32 | null): boolean => x == y;
  return [f(undefined, null), f(1, 1), f(1, null)];
}

export function case_option_strings(): boolean[] {
  const f = (x: string | null, y: string | null): boolean => x !== y;
  return [f(null, null), f("a", null), f("a", "a")];
}

export function case_bool_option(): boolean[] {
  const f = (x: boolean | undefined): boolean => x === true;
  return [f(true), f(false), f(undefined)];
}

export function case_bool_option_false(): boolean[] {
  const f = (x?: boolean): boolean => x !== false;
  return [f(true), f(false), f()];
}

export function case_nan(): boolean[] {
  const n: f64 = NaN;
  return [n === n, n !== n, n < 1, !(n > 1)];
}

export function case_u8_literal(): boolean[] {
  const b: u8 = 200;
  return [b === 200, b > 100, b !== 200];
}

export function case_literal_on_left(): boolean[] {
  const f = (n: f64): boolean => 1 < n && 3 >= n;
  return [f(1), f(2), f(3), f(4)];
}

export function case_strings_order(): boolean[] {
  const f = (a: string, b: string): boolean => a < b;
  return [f("a", "b"), f("Z", "a"), f("a", ""), f("10", "9")];
}

export function case_index_read(): boolean[] {
  const xs: i32[] = [1];
  return [xs[0] === 1, xs[1] === undefined, xs[1] !== 1, xs[0] === xs[1]];
}

export function case_side_effects(): string {
  const log: string[] = [];
  const a = (): i32 | undefined => { log.push("a"); return undefined; };
  const b = (): i32 | undefined => { log.push("b"); return 2; };
  const r = a() === b();
  return `${r}${log.join("")}`;
}

export function case_char_codes(): boolean {
  const s = "ab";
  return s[0] === "a" && s.charCodeAt(1) === 98 && s[5] === undefined;
}

export function case_switch_option(): string[] {
  const f = (x: i32 | undefined): string => {
    switch (x) {
      case undefined: return "none";
      case 1: return "one";
      default: return "more";
    }
  };
  return [f(undefined), f(1), f(2)];
}

export function case_switch_null(): string[] {
  const f = (x: AB | null): string => {
    switch (x) {
      case null: return "nil";
      case "a": return "A";
      case "b": return "B";
    }
  };
  return [f(null), f("a"), f("b")];
}

export function case_switch_true(): string[] {
  const f = (n: i32): string => {
    switch (true) {
      case n < 0: return "neg";
      case n === 0: return "zero";
      default: return "pos";
    }
  };
  return [f(-1), f(0), f(1)];
}

export function case_switch_strings(): i32[] {
  const f = (s: string): i32 => { switch (s) {
    case "x":
    case "y": return 1;
    case "z": return 2;
    default: return 0;
  } };
  return [f("x"), f("y"), f("z"), f("")];
}

export function case_switch_float(): string[] {
  const f = (n: f64): string => {
    switch (n) {
      case 0.5: return "half";
      case NaN: return "nan";
      case 2: return "two";
    }
    return "?";
  };
  return [f(0.5), f(NaN), f(2), f(3)];
}
