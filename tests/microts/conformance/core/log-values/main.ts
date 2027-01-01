import type { f64, i32, u32 } from "@pocketjs/framework/solid/std";

type Mode = "fast" | "slow";

export function case_numbers(): void {
  const n: i32 = -12;
  const big: u32 = 4294967295;
  const x: f64 = 2.5;
  const whole: f64 = 4;
  console.log(n, big, x, whole, 1 / 3);
}

export function case_text(): void {
  console.log("plain");
  console.log("掌机 😀", "", "tab\there");
}

export function case_booleans(): void {
  const on = true;
  console.log(on, !on);
}

export function case_enum(): void {
  const mode: Mode = "slow";
  console.log("mode", mode);
}

export function case_undefined(): void {
  const absent: i32 | undefined = undefined;
  const present: i32 | undefined = 3;
  console.log(absent, present);
}

export function case_array(): void {
  const values: i32[] = [1, 2, 3];
  const words: string[] = ["a", "b"];
  console.log(values, words);
}

export function case_without_arguments(): void {
  console.log();
}

export function case_percent_is_text(): void {
  console.log("%d of %s", 5);
}

export function case_expression_arguments(): void {
  const n: i32 = 3;
  console.log(n * 2, n > 2, `n=${n}`, n > 5 ? "big" : "small");
}

export function case_special_floats(): void {
  const zero: f64 = 0;
  console.log(zero / zero, 1 / zero, -1 / zero, -zero);
}
