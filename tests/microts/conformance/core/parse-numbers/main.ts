import { i32, type f64 } from "@pocketjs/framework/solid/std";

export function case_parse_int(): f64[] {
  return [parseInt("42"), parseInt("-17"), parseInt("+5"), parseInt("0")];
}

export function case_parse_int_prefix(): f64[] {
  return [parseInt("12px"), parseInt("  8 "), parseInt("3.99"), parseInt("007")];
}

export function case_parse_int_invalid(): boolean[] {
  return [Number.isNaN(parseInt("")), Number.isNaN(parseInt("px")), Number.isNaN(parseInt("-"))];
}

export function case_parse_int_radix(): f64[] {
  return [parseInt("ff", 16), parseInt("0xFF", 16), parseInt("1011", 2), parseInt("z", 36), parseInt("19", 8)];
}

export function case_parse_int_hex_prefix(): f64[] {
  return [parseInt("0x10"), parseInt("10", 10)];
}

export function case_parse_float(): f64[] {
  return [parseFloat("3.25"), parseFloat("-0.5"), parseFloat(".75"), parseFloat("1e3"), parseFloat("2.5E-1")];
}

export function case_parse_float_prefix(): f64[] {
  return [parseFloat("1.5rem"), parseFloat("  2.25"), parseFloat("1.2.3"), parseFloat("7.")];
}

export function case_parse_float_special(): boolean[] {
  return [Number.isNaN(parseFloat("abc")), parseFloat("-Infinity") < 0, Number.isNaN(parseFloat("."))];
}

export function case_number_function(): f64[] {
  return [Number("12"), Number(" 1.5 "), Number("1e2"), Number(""), Number("0x1f")];
}

export function case_number_function_invalid(): boolean[] {
  return [Number.isNaN(Number("12px")), Number.isNaN(Number("one")), Number.isNaN(Number("1 2"))];
}

export function case_to_integer(): i32 {
  return i32(parseInt("250")) + 6;
}

export function case_parse_fields(): i32[] {
  return "10,20,30".split(",").map((field) => i32(parseInt(field)));
}

export function case_static_methods(): f64[] {
  return [Number.parseInt("21"), Number.parseFloat("0.5")];
}
