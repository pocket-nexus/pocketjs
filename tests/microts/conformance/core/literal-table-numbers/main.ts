// Numbers of an `as const` table take the numeric type of the place they are used in.
import type { f32, f64, i32 } from "@pocketjs/framework/solid/std";
import { f32 as toF32 } from "@pocketjs/framework/solid/std";

const KEY = { code: 2, repeat: 0.085, mask: 0xffffffff } as const;
const RATES = [11025, 22050, 44100] as const;
const STEPS = [0.25, 0.5, 2] as const;
const SIZES = { small: 1, large: 2, huge: 4 } as const;
const NAMES = { a: "x", b: "y" } as const;
const MIXED = { a: 0.5, b: 2 } as const;
const PHASE = { down: 1, up: 2 } as const;

const size = (key: keyof typeof SIZES): i32 => SIZES[key];
const some = (key: "small" | "huge"): i32 => SIZES[key] + 1;
const name = (key: keyof typeof NAMES): string => `${NAMES[key]}!`;
const mixed = (key: keyof typeof MIXED): f64 => MIXED[key];
const half = (x: f64): f64 => x / 2;

export function case_property_as_float(): f64[] {
  const now: f64 = 1.5;
  const code: f64 = KEY.code;
  return [KEY.repeat, now + KEY.repeat, code + KEY.code];
}

export function case_property_as_single(): f32 {
  const now: f32 = 1.5;
  return toF32(now + KEY.code);
}

export function case_property_as_integer(): i32[] {
  const n: i32 = 7;
  return [KEY.code, n * KEY.code];
}

export function case_argument(): f64 {
  return half(KEY.code) + half(KEY.repeat) + half(KEY.mask);
}

export function case_division(): f64 {
  const n: i32 = 7;
  return n / KEY.code + KEY.code / n;
}

export function case_compound_assignment(): f64 {
  let t: f64 = 1;
  t += KEY.code;
  t *= KEY.repeat;
  return t;
}

export function case_compared(): boolean[] {
  const x: f64 = 0.01;
  const n: i32 = 2;
  return [x < KEY.repeat, KEY.repeat > x, x !== KEY.repeat, n === KEY.code];
}

export function case_array_as_floats(): f64 {
  let t: f64 = 0.5;
  for (const rate of RATES as readonly f64[]) t += rate;
  return t;
}

export function case_array_includes(): boolean {
  const rate: i32 = 22050;
  return (RATES as readonly i32[]).includes(rate);
}

export function case_array_element(): f64 {
  const i: i32 = 1;
  let t: f64 = STEPS[i]!;
  for (const step of STEPS) t += step;
  return t;
}

export function case_selected_by_key(): i32[] {
  return [size("small"), size("large"), size("huge"), some("huge")];
}

export function case_text_selected_by_key(): string {
  return name("a") + name("b");
}

export function case_float_selected_by_key(): f64 {
  return mixed("a") + mixed("b");
}

const phase = (code: i32): string => {
  switch (code) {
    case PHASE.down: return "down";
    case PHASE.up: return "up";
    default: return "?";
  }
};

export function case_switch(): string[] {
  return [phase(1), phase(2), phase(3)];
}
