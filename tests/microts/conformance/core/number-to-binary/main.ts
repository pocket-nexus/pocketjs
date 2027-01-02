import type { i32, i64, u32, u8 } from "@pocketjs/framework/solid/std";

export function case_small(): string[] {
  const values: i32[] = [0, 1, 2, 5, 255];
  return values.map((value) => value.toString(2));
}

export function case_negative(): string {
  const value: i32 = -6;
  return value.toString(2);
}

export function case_limits(): string[] {
  const high: i32 = 2147483647;
  const low: i32 = -2147483648;
  return [high.toString(2), low.toString(2)];
}

export function case_unsigned(): string[] {
  const byte: u8 = 170;
  const word: u32 = 4026531840;
  return [byte.toString(2), word.toString(2)];
}

export function case_wide(): string {
  const value: i64 = 1099511627776;
  return value.toString(2);
}

export function case_parsed_back(): boolean {
  const value: i32 = 77;
  return parseInt(value.toString(2), 2) === 77;
}
