// A length converted to a narrow integer type wraps: an array of 256 elements has the length 0 as a `u8` and is not empty.
import { i32, i8, u16, u8 } from "@pocketjs/framework/solid/std";

function many(count: i32): i32[] {
  const items: i32[] = [];
  for (let i: i32 = 0; i < count; i++) items.push(i);
  return items;
}

export function case_zero_of_256(): boolean[] {
  const items = many(256);
  return [u8(items.length) === 0, u8(items.length) !== 0, u8(items.length) < 1, u8(items.length) > 0];
}

export function case_empty_of_256(): boolean[] {
  const items = many(256);
  return [items.length === 0, items.length > 0, u16(items.length) === 0];
}

export function case_empty(): boolean[] {
  const items = many(0);
  return [u8(items.length) === 0, u8(items.length) > 0, items.length === 0];
}

export function case_narrow_lengths(): i32[] {
  const items = many(257);
  return [i32(u8(items.length)), i32(i8(items.length)), i32(u16(items.length)), i32(i8(many(128).length))];
}

export function case_text_of_256(): boolean[] {
  const text = "ab".repeat(128);
  return [u8(text.length) === 0, text.length === 0, text === ""];
}

export function case_branch_of_256(): string {
  const items = many(256);
  if (u8(items.length) === 0) return items.length === 0 ? "empty" : "wrapped";
  return "counted";
}
