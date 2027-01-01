import { copyRange, fillRange, type i32, type u8 } from "@pocketjs/framework/solid/std";

const zeros = (): i32[] => [0, 0, 0, 0, 0, 0];

export function case_fill_range(): i32[] {
  const target = zeros();
  fillRange(target, 1, 4, 7);
  return target;
}

export function case_fill_range_clips(): i32[][] {
  const a = zeros();
  const b = zeros();
  const c = zeros();
  fillRange(a, -5, 2, 1);
  fillRange(b, 4, 100, 2);
  fillRange(c, 4, 2, 3);
  return [a, b, c];
}

export function case_copy_range(): i32[] {
  const target = zeros();
  copyRange(target, 2, [1, 2, 3, 4], 1, 2);
  return target;
}

export function case_copy_range_clips_the_target(): i32[][] {
  const source: i32[] = [1, 2, 3, 4];
  const a = zeros();
  const b = zeros();
  copyRange(a, -2, source, 0, 4);
  copyRange(b, 4, source, 0, 4);
  return [a, b];
}

export function case_copy_range_clips_the_source(): i32[][] {
  const source: i32[] = [1, 2, 3, 4];
  const a = zeros();
  const b = zeros();
  copyRange(a, 0, source, -2, 4);
  copyRange(b, 0, source, 3, 4);
  return [a, b];
}

export function case_copy_range_skip(): i32[] {
  const target: i32[] = [9, 9, 9, 9];
  copyRange(target, 0, [1, 0, 2, 0], 0, 4, 0);
  return target;
}

export function case_copy_range_overlapping(): i32[][] {
  const forward: i32[] = [1, 2, 3, 4, 5];
  const backward: i32[] = [1, 2, 3, 4, 5];
  copyRange(forward, 1, forward, 0, 4);
  copyRange(backward, 0, backward, 1, 4);
  return [forward, backward];
}

export function case_copy_range_nothing(): i32[] {
  const target = zeros();
  copyRange(target, 0, [1, 2], 0, 0);
  copyRange(target, 0, [1, 2], 0, -3);
  copyRange(target, 50, [1, 2], 0, 2);
  return target;
}

export function case_bytes(): u8[] {
  const line: u8[] = [0, 0, 0, 0];
  const glyph: u8[] = [255, 128];
  fillRange(line, 0, 4, 16);
  copyRange(line, 1, glyph, 0, 2);
  return line;
}
