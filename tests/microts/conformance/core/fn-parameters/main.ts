import type { i32 } from "@pocketjs/framework/solid/std";

function label(text: string, size: i32 = 12, bold: boolean = false): string {
  return `${text}/${size}/${bold}`;
}

export function case_defaults(): string[] {
  return [label("a"), label("a", 20), label("a", 20, true)];
}

export function case_undefined_selects_the_default(): string {
  return label("a", undefined, true);
}

export function case_default_uses_earlier_parameter(): i32[] {
  const area = (width: i32, height: i32 = width): i32 => width * height;
  return [area(3), area(3, 5)];
}

export function case_default_evaluated_per_call(): i32[] {
  let calls: i32 = 0;
  const next = (): i32 => {
    calls += 1;
    return calls * 10;
  };
  const get = (value: i32 = next()): i32 => value;
  return [get(), get(1), get(), calls];
}

export function case_default_array_is_fresh(): i32[] {
  const collect = (value: i32, into: i32[] = []): i32 => {
    into.push(value);
    return into.length;
  };
  return [collect(1), collect(2)];
}

export function case_optional(): string[] {
  const greet = (name: string, title?: string): string => (title === undefined ? name : `${title} ${name}`);
  return [greet("ada"), greet("ada", "dr"), greet("ada", undefined)];
}

export function case_options_object(): string[] {
  const open = (path: string, options: { mode?: string; retries?: i32 } = {}): string =>
    `${path} ${options.mode ?? "read"} ${options.retries ?? 0}`;
  return [open("a"), open("b", {}), open("c", { retries: 2 }), open("d", { mode: "write", retries: 1 })];
}

export function case_destructured_options(): string[] {
  const draw = ({ x, color = "white" }: { x: i32; color?: string }): string => `${x} ${color}`;
  return [draw({ x: 1 }), draw({ x: 2, color: "red" })];
}

export function case_argument_order(): string {
  const trace: string[] = [];
  const note = (name: string): string => {
    trace.push(name);
    return name;
  };
  const join = (a: string, b: string, c: string): string => c + b + a;
  return `${join(note("1"), note("2"), note("3"))} ${trace.join("")}`;
}

export function case_void_result(): i32 {
  let n: i32 = 0;
  const maybe = (run: boolean): void => {
    if (!run) return;
    n += 1;
  };
  maybe(true);
  maybe(false);
  return n;
}

export function case_inferred_result_type(): i32 {
  const sum = (a: i32, b: i32) => a + b;
  const scaled = sum(2, 3) * 4;
  return scaled;
}
