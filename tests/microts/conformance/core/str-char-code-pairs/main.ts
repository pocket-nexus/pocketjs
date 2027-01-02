// Two surrogate halves given to `fromCharCode` one after the other are one character.
import type { i32, u16, u8 } from "@pocketjs/framework/solid/std";
import { u16 as toU16, u8 as toU8 } from "@pocketjs/framework/solid/std";

const high: i32 = 0xd83d;
const low: u16 = toU16(0xde00);

// `fromCharCode` takes the low 16 bits.
const wide: i32 = 0x1de00;

export function case_literals(): string {
  return String.fromCharCode(0xd83d, 0xde00);
}

export function case_equal(): boolean {
  return String.fromCharCode(0xd83d, 0xde00, 65) === "\u{1f600}A";
}

export function case_variables(): string[] {
  return [
    String.fromCharCode(high, low, high, low),
    String.fromCharCode(65, high, low, 66),
    String.fromCharCode(high, wide),
  ];
}

export function case_code_points(): string {
  const face: i32 = 0x1f600;
  const letter: u8 = toU8(65);
  return String.fromCodePoint(face, letter, 0x10ffff);
}
