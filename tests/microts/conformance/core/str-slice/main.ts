import type { i32 } from "@pocketjs/framework/solid/std";

const text: string = "handheld";
const mixed: string = "é掌a😀z";

export function case_slice(): string[] {
  return [text.slice(0, 4), text.slice(4), text.slice(2, 2), text.slice(0)];
}

export function case_slice_negative(): string[] {
  return [text.slice(-4), text.slice(-4, -2), text.slice(0, -1), text.slice(-100, 2)];
}

export function case_slice_outside(): string[] {
  return [text.slice(8), text.slice(3, 100), text.slice(5, 2), text.slice(100)];
}

export function case_substring(): string[] {
  return [text.substring(0, 4), text.substring(4), text.substring(4, 1), text.substring(-5, 2), text.substring(6, 100)];
}

export function case_slice_non_ascii(): string[] {
  return [mixed.slice(0, 1), mixed.slice(1, 3), mixed.slice(3, 5), mixed.slice(5), mixed.slice(-1)];
}

export function case_substring_non_ascii(): string[] {
  return [mixed.substring(1), mixed.substring(3, 0)];
}

export function case_cut_at_each_position(): string[] {
  const out: string[] = [];
  const word = "abc";
  for (let i: i32 = 0; i <= word.length; i++) out.push(`${word.slice(0, i)}|${word.slice(i)}`);
  return out;
}

export function case_source_unchanged(): string {
  const source = "abcdef";
  const part = source.slice(1, 3);
  return source + part;
}

export function case_truncate_with_ellipsis(): string[] {
  const short = (s: string, limit: i32): string => (s.length <= limit ? s : `${s.slice(0, limit - 1)}…`);
  return [short("Settings", 20), short("Settings", 4)];
}
