import { i32, u8, u32 } from "@pocketjs/framework/solid/std";

export function case_imul(): i32[] {
  return [Math.imul(3, 4), Math.imul(-5, 12), Math.imul(65536, 65536), Math.imul(123456789, 987654321)];
}

export function case_linear_congruential(): u32[] {
  let state: u32 = 1;
  const out: u32[] = [];
  for (let i: i32 = 0; i < 5; i++) {
    state = u32(state * 69069 + 1);
    out.push(state);
  }
  return out;
}

export function case_xorshift(): u32[] {
  let x: u32 = 2463534242;
  const out: u32[] = [];
  for (let i: i32 = 0; i < 4; i++) {
    x = u32(x ^ (x << 13));
    x = u32(x ^ (x >>> 17));
    x = u32(x ^ (x << 5));
    out.push(x);
  }
  return out;
}

export function case_fnv(): u32 {
  const text = "microts";
  const basis: u32 = 2166136261;
  let hash: i32 = i32(basis);
  for (let i: i32 = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return u32(hash);
}

export function case_djb2(): i32 {
  let hash: i32 = 5381;
  for (const code of [104, 101, 108, 108, 111]) hash = i32((hash << 5) + hash + code);
  return hash;
}

export function case_adler(): u32 {
  const bytes: u8[] = [87, 105, 107, 105];
  let a: u32 = 1;
  let b: u32 = 0;
  for (const byte of bytes) {
    a = (a + u32(byte)) % 65521;
    b = (b + a) % 65521;
  }
  return u32((b << 16) | a);
}

export function case_crc8(): u8 {
  const bytes: i32[] = [49, 50, 51, 52, 53, 54, 55, 56, 57];
  let crc: i32 = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit: i32 = 0; bit < 8; bit++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return u8(crc);
}
