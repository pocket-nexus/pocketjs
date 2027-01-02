// Native strings are UTF-8 and hold no lone half of a surrogate pair: U+FFFD stands for it.
import type { i32 } from "@pocketjs/framework/solid/std";

const face: string = "😀";

// @differs: native value "\ufffd"
export function case_char_at(): string {
  return face.charAt(0);
}

// @differs: native value "\ufffd"
export function case_at(): string | undefined {
  return face.at(-1);
}

// @differs: native value "a\ufffd"
export function case_slice_through_pair(): string {
  return `a${face}`.slice(0, 2);
}

// @differs: native value ["\ufffd","\ufffd"]
export function case_split_into_units(): string[] {
  return face.split("");
}

// @differs: native value "\ufffd"
export function case_from_char_code(): string {
  return String.fromCharCode(0xd83d);
}

export function case_halves_as_numbers(): i32[] {
  return [face.charCodeAt(0), face.charCodeAt(1), face.codePointAt(1) ?? 0];
}

export function case_slice_around_pair(): string[] {
  const text = `a${face}b`;
  return [text.slice(1, 3), text.slice(3), text.slice(0, 1)];
}
