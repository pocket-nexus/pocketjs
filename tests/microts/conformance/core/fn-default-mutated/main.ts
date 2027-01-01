// The default of a parameter is a new object for every call, also when the function writes it.
import type { i32 } from "@pocketjs/framework/solid/std";

function collect(value: i32, into: i32[] = []): i32[] {
  into.push(value);
  return into;
}

export function case_array(): i32[][] {
  const first = collect(1);
  const second = collect(2);
  return [first, second];
}

export function case_array_given(): i32[][] {
  const own: i32[] = [0];
  collect(1, own);
  collect(2, own);
  return [own, collect(3)];
}

export function case_result_is_passed_on(): i32[] {
  return collect(3, collect(2, collect(1)));
}

function visit(name: string, state: { depth: i32; names: string[] } = { depth: 1, names: ["root"] }): string {
  state.depth += 1;
  state.names.push(name);
  return `${state.depth} ${state.names.join("/")}`;
}

export function case_object(): string[] {
  const own: { depth: i32; names: string[] } = { depth: 10, names: [] };
  return [visit("a"), visit("b"), visit("c", own), visit("d", own)];
}

function walk(depth: i32, path: i32[] = []): i32 {
  path.push(depth);
  if (depth === 0) return path.length;
  return walk(depth - 1, path);
}

export function case_recursion(): i32[] {
  return [walk(3), walk(1)];
}

export function case_undefined_given(): i32[] {
  const given: i32[] | undefined = undefined;
  return [collect(1, given).length, collect(1, given).length];
}

class Recorder {
  lines: string[] = [];

  write(text: string, parts: string[] = ["<"]): void {
    parts.push(text);
    this.lines.push(parts.join(""));
  }
}

export function case_method(): string[] {
  const recorder = new Recorder();
  recorder.write("a");
  recorder.write("b");
  recorder.write("c", ["("]);
  return recorder.lines;
}
