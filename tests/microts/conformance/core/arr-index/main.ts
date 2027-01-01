import type { i32 } from "@pocketjs/framework/solid/std";

export function case_read(): i32[] {
  const values: i32[] = [10, 20, 30];
  const last: i32 = values.length - 1;
  return [values[0]!, values[last]!, values[last - 1]!];
}

export function case_read_outside(): (i32 | undefined)[] {
  const values: i32[] = [10, 20, 30];
  const past: i32 = 3;
  return [values[2], values[past], values[past + 100]];
}

export function case_read_outside_with_default(): string {
  const names: string[] = ["a"];
  const index: i32 = 5;
  return names[index] ?? "missing";
}

export function case_read_narrowed(): string {
  const names: string[] = ["ada"];
  const first = names[0];
  if (first === undefined) return "empty";
  return first.toUpperCase();
}

export function case_write(): i32[] {
  const values: i32[] = [1, 2, 3];
  values[0] = 7;
  values[values.length - 1] = 9;
  return values;
}

export function case_write_at_length_appends(): i32[] {
  const values: i32[] = [1];
  values[1] = 2;
  values[values.length] = 3;
  return values;
}

export function case_compound_write(): i32[] {
  const values: i32[] = [1, 2, 3];
  values[1]! += 10;
  values[2]! *= 2;
  values[0]!++;
  return values;
}

export function case_write_in_loop(): i32[] {
  const values: i32[] = [0, 0, 0, 0];
  for (let i: i32 = 0; i < values.length; i++) values[i] = i * i;
  return values;
}

export function case_swap(): i32[] {
  const values: i32[] = [1, 2, 3];
  const first = values[0]!;
  values[0] = values[2]!;
  values[2] = first;
  return values;
}

export function case_element_as_index(): i32[] {
  const order: i32[] = [2, 0, 1];
  const values: i32[] = [10, 20, 30];
  return [values[order[0]!]!, values[order[1]!]!, values[order[2]!]!];
}

export function case_at(): (i32 | undefined)[] {
  const values: i32[] = [10, 20, 30];
  return [values.at(0), values.at(-1), values.at(-3), values.at(3), values.at(-4)];
}

export function case_counting(): i32[] {
  const counts: i32[] = [0, 0, 0];
  for (const face of [0, 2, 1, 2, 2]) counts[face]! += 1;
  return counts;
}

export function case_length_follows_changes(): i32[] {
  const values: i32[] = [];
  const lengths: i32[] = [values.length];
  values.push(1);
  values.push(2);
  lengths.push(values.length);
  values.pop();
  lengths.push(values.length);
  return lengths;
}
