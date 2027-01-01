// `Number(text)` takes the whole text as one numeric literal.
import type { f64 } from "@pocketjs/framework/solid/std";

const isNaNText = (text: string): boolean => Number.isNaN(Number(text));

export function case_signs(): f64[] {
  return [Number("-5"), Number("+5"), Number("-0.25"), Number("+.5")];
}

export function case_decimal_point(): f64[] {
  return [Number("5."), Number(".5"), Number("05.50"), Number("0.1")];
}

export function case_exponent(): f64[] {
  return [Number("1e3"), Number("1E-2"), Number("-2.5e+1"), Number("1e1000"), Number("1e-1000")];
}

export function case_prefixes(): f64[] {
  return [Number("0xff"), Number("0XFF"), Number("0b101"), Number("0o17")];
}

export function case_white_space(): f64[] {
  return [Number("  7"), Number("7\n"), Number("\t7\r\n"), Number("\u00a07"), Number("   ")];
}

export function case_infinity(): f64[] {
  return [Number("Infinity"), Number("-Infinity"), Number("+Infinity")];
}

export function case_not_a_number(): boolean[] {
  return [".", "-", "+-1", "1_000", "1,5", "-0x10", "0x", "1e", "infinity", "1n"].map((text) => isNaNText(text));
}

export function case_result_in_arithmetic(): f64 {
  return Number("1.5") * 2 + Number("");
}
