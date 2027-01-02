import { clear, len, type Cap, type i32 } from "@pocketjs/framework/solid/std";

interface Log {
  lines: Cap<string[], 4>;
  title: Cap<string, 16>;
}

export function case_array(): i32[] {
  const buffer: Cap<i32[], 8> = [1, 2];
  buffer.push(3);
  return buffer;
}

export function case_array_reads(): i32[] {
  const buffer: Cap<i32[], 8> = [5, 6, 7];
  return [buffer.length, buffer[1] ?? 0, buffer.indexOf(7)];
}

export function case_array_mutations(): i32[] {
  const buffer: Cap<i32[], 4> = [4, 3, 2, 1];
  buffer.pop();
  buffer.reverse();
  buffer[0] = 20;
  buffer.unshift(0);
  return buffer;
}

export function case_filled_to_capacity(): i32 {
  const buffer: Cap<i32[], 3> = [];
  for (let i: i32 = 0; buffer.length < 3; i++) buffer.push(i);
  return buffer.length;
}

export function case_clear_and_reuse(): i32[] {
  const buffer: Cap<i32[], 2> = [1, 2];
  clear(buffer);
  buffer.push(9);
  return buffer;
}

export function case_iterate(): i32 {
  const buffer: Cap<i32[], 8> = [1, 2, 3];
  let sum: i32 = 0;
  for (const value of buffer) sum += value;
  return sum;
}

export function case_string(): string {
  let name: Cap<string, 12> = "ada";
  name += "!";
  return name;
}

export function case_string_non_ascii(): i32 {
  const name: Cap<string, 6> = "掌上";
  return len(name);
}

export function case_in_object(): Log {
  const log: Log = { lines: [], title: "boot" };
  log.lines.push("a");
  log.lines.push("b");
  log.title = "ready";
  return log;
}

export function case_to_plain_array(): i32[] {
  const buffer: Cap<i32[], 4> = [3, 1];
  const plain: i32[] = [...buffer, 2];
  plain.sort((a, b) => a - b);
  return plain;
}
