import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Operation {
  name: string;
  run: (a: i32, b: i32) => i32;
}

const operations: Operation[] = [
  { name: "add", run: (a, b) => a + b },
  { name: "multiply", run: (a, b) => a * b },
  { name: "max", run: (a, b) => (a > b ? a : b) },
];

export function case_table_of_operations(): string[] {
  return operations.map((operation) => `${operation.name} ${operation.run(3, 4)}`);
}

export function case_found_by_name(): i32 {
  const multiply = operations.find((operation) => operation.name === "multiply");
  return multiply?.run(6, 7) ?? -1;
}

export function case_array_of_closures(): i32[] {
  const steps: ((n: i32) => i32)[] = [(n) => n + 1, (n) => n * 10, (n) => n - 3];
  let value: i32 = 1;
  const seen: i32[] = [];
  for (const step of steps) {
    value = step(value);
    seen.push(value);
  }
  return seen;
}

export function case_closures_with_captures(): i32[] {
  const steps: ((n: i32) => i32)[] = [];
  for (const factor of [2, 3, 5]) steps.push((n) => n * factor);
  return steps.map((step) => step(10));
}

export function case_capture_of_loop_constant(): i32[] {
  const readers: (() => i32)[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const square = i * i;
    readers.push(() => square);
  }
  return readers.map((read) => read());
}

interface Button {
  label: string;
  onPress?: () => string;
}

export function case_optional_handler(): string[] {
  const name = "ada";
  const buttons: Button[] = [{ label: "greet", onPress: () => `hi ${name}` }, { label: "idle" }];
  return buttons.map((button) => button.onPress?.() ?? button.label);
}

export function case_replaced_field(): string[] {
  const button: Button = { label: "b", onPress: () => "first" };
  const before = button.onPress?.() ?? "";
  button.onPress = () => "second";
  return [before, button.onPress?.() ?? ""];
}

export function case_record_of_functions(): f64[] {
  const easing: Record<"linear" | "quadratic", (t: f64) => f64> = {
    linear: (t) => t,
    quadratic: (t) => t * t,
  };
  const names: ("linear" | "quadratic")[] = ["linear", "quadratic"];
  return names.map((name) => easing[name](0.5));
}

export function case_module_table_index(): i32 {
  const last = operations[operations.length - 1]!;
  return last.run(-1, 1);
}

export function case_closure_reads_module_state(): i32[] {
  const read = (): i32 => level;
  const before = read();
  level += 5;
  return [before, read()];
}

let level: i32 = 1;
