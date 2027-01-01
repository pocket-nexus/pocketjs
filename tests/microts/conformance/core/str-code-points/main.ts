import { codePoints, fromCodePoint, len, type i32 } from "@pocketjs/framework/solid/std";

export function case_code_points(): i32[] {
  return codePoints("aé掌😀");
}

export function case_code_points_empty(): i32[] {
  return codePoints("");
}

export function case_from_code_point(): string[] {
  return [fromCodePoint(65), fromCodePoint(233), fromCodePoint(25484), fromCodePoint(128512)];
}

export function case_from_invalid_code_point(): string[] {
  return [fromCodePoint(-1), fromCodePoint(0xd800), fromCodePoint(0xdfff), fromCodePoint(0x110000)];
}

export function case_from_code_point_limits(): i32[] {
  return [0, 0x7f, 0x80, 0x7ff, 0x800, 0xffff, 0x10000, 0x10ffff].map((code) => fromCodePoint(code).length);
}

export function case_from_char_code(): string[] {
  return [String.fromCharCode(97), String.fromCharCode(0x4e2d), String.fromCharCode(10)];
}

export function case_round_trip(): boolean[] {
  const texts: string[] = ["plain", "çà", "掌上", "👩‍🚀 ok", ""];
  return texts.map((text) => codePoints(text).map((code) => fromCodePoint(code)).join("") === text);
}

export function case_reverse_by_code_point(): string {
  return codePoints("ab😀掌").reverse().map((code) => fromCodePoint(code)).join("");
}

export function case_shift_letters(): string {
  const rotate = (code: i32): i32 => (code >= 97 && code <= 122 ? ((code - 97 + 13) % 26) + 97 : code);
  return codePoints("hello, world").map((code) => fromCodePoint(rotate(code))).join("");
}

export function case_count_matches_len(): boolean {
  const text = "x😀y🚀";
  return codePoints(text).length === len(text);
}
