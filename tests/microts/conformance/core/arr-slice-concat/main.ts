import type { i32 } from "@pocketjs/framework/solid/std";

const values: i32[] = [0, 1, 2, 3, 4];

export function case_slice(): i32[][] {
  return [values.slice(1, 3), values.slice(2), values.slice(), values.slice(3, 3)];
}

export function case_slice_negative(): i32[][] {
  return [values.slice(-2), values.slice(1, -1), values.slice(-3, -1), values.slice(-100, 1)];
}

export function case_slice_outside(): i32[][] {
  return [values.slice(5), values.slice(3, 100), values.slice(4, 2)];
}

export function case_slice_is_a_copy(): i32[][] {
  const source: i32[] = [1, 2, 3];
  const part = source.slice(0, 2);
  part[0] = 50;
  source[1] = 60;
  return [source, part];
}

export function case_concat(): i32[] {
  const more: i32[] = [7, 8];
  return values.concat(more);
}

export function case_concat_empty(): i32[][] {
  const none: i32[] = [];
  return [none.concat(none), none.concat([1]), [1].concat(none)];
}

export function case_concat_self(): i32[] {
  const pair: i32[] = [1, 2];
  return pair.concat(pair);
}

export function case_concat_leaves_source(): i32 {
  const source: i32[] = [1];
  const longer = source.concat([2, 3]);
  return source.length * 10 + longer.length;
}

export function case_pages(): i32[][] {
  const size: i32 = 2;
  const pages: i32[][] = [];
  for (let start: i32 = 0; start < values.length; start += size) pages.push(values.slice(start, start + size));
  return pages;
}

export function case_without_element(): i32[] {
  const at: i32 = 2;
  return values.slice(0, at).concat(values.slice(at + 1));
}

export function case_with(): i32[][] {
  const source: i32[] = [1, 2, 3];
  const changed = source.with(1, 20);
  const last = source.with(-1, 30);
  return [source, changed, last];
}
