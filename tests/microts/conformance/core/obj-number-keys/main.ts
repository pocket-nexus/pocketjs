// Number literals with a sign as names of properties.
import type { i32 } from "@pocketjs/framework/solid/std";

const t: Record<-1 | 0, i32> = { [-1]: 10, 0: 20 };

export function case_read(): i32 {
  return t[-1] + t[0];
}

export function case_write(): i32 {
  const o: Record<-1 | 1, i32> = { [-1]: 1, [1]: 2 };
  o[-1] = 7;
  return o[-1] * 10 + o[1];
}

export function case_name(): i32 {
  const LOW = -1;
  const o: Record<-1 | 1, i32> = { [LOW]: 1, [1]: 2 };
  return o[LOW];
}

export function case_pattern(): i32 {
  const { [-1]: low } = t;
  return low;
}

export function case_fraction(): i32 {
  const o = { [-1.5]: 3 as i32, [+2]: 4 as i32 };
  return o[-1.5] + o[2];
}

export function case_union(): i32 {
  const f = (k: -1 | 0): i32 => t[k];
  return f(-1) - f(0);
}

export function case_array(): string {
  const xs = [1 as i32, 2 as i32];
  return `${xs[-1]}`;
}

export function case_big(): i32 {
  const o = { [1e3]: 5 as i32 };
  return o[1000];
}

export function case_zero_with_sign(): i32 {
  const o = { [-0]: 3 as i32 };
  return o[0] + o[-0];
}
