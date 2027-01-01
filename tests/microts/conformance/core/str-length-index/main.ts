import { len, type i32 } from "@pocketjs/framework/solid/std";

const ascii: string = "pocket";
const accented: string = "naïve café";
const chinese: string = "掌上设备";
const astral: string = "a😀b🚀";

export function case_length_is_utf16_units(): i32[] {
  return [ascii.length, accented.length, chinese.length, astral.length, "".length];
}

export function case_len_is_code_points(): i32[] {
  return [len(ascii), len(accented), len(chinese), len(astral), len("")];
}

export function case_char_at(): string[] {
  return [ascii.charAt(0), ascii.charAt(5), accented.charAt(2), chinese.charAt(1), astral.charAt(3)];
}

export function case_char_at_outside(): string[] {
  return [ascii.charAt(6), ascii.charAt(-1), "".charAt(0)];
}

export function case_at(): (string | undefined)[] {
  return [ascii.at(0), ascii.at(-1), ascii.at(-6), ascii.at(6), ascii.at(-7)];
}

export function case_at_non_ascii(): (string | undefined)[] {
  return [chinese.at(-1), accented.at(-1), astral.at(0), astral.at(-3)];
}

export function case_char_code_at(): i32[] {
  return [ascii.charCodeAt(0), accented.charCodeAt(2), chinese.charCodeAt(0), astral.charCodeAt(1), astral.charCodeAt(2)];
}

// @differs: the guest gives NaN for an index outside the string; native value 0
export function case_char_code_at_outside(): i32 {
  return ascii.charCodeAt(100);
}

export function case_code_point_at(): (i32 | undefined)[] {
  return [ascii.codePointAt(1), astral.codePointAt(1), astral.codePointAt(2), astral.codePointAt(4), ascii.codePointAt(6)];
}

export function case_last_character(): string {
  return ascii.charAt(ascii.length - 1);
}
