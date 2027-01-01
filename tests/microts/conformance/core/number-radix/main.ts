import { f64, type i32, type u32 } from "@pocketjs/framework/solid/std";

export function case_hexadecimal(): string[] {
  const values: i32[] = [0, 10, 255, 4096, 2147483647];
  return values.map((value) => value.toString(16));
}

export function case_negative(): string[] {
  const value: i32 = -255;
  return [value.toString(16), value.toString(2), value.toString(10)];
}

export function case_binary(): string {
  const value: i32 = 37;
  return value.toString(2).padStart(8, "0");
}

export function case_base_36(): string {
  const value: u32 = 4294967295;
  return value.toString(36);
}

export function case_decimal(): string[] {
  const value: i32 = 1234;
  return [value.toString(), String(value), `${value}`];
}

export function case_float_with_exact_fraction(): string[] {
  const value: f64 = 10.5;
  return [value.toString(2), value.toString(16)];
}

export function case_color_text(): string {
  const channels: i32[] = [18, 171, 7];
  return "#" + channels.map((channel) => channel.toString(16).padStart(2, "0")).join("");
}

export function case_round_trip(): boolean {
  const value: i32 = 987654;
  return parseInt(value.toString(36), 36) === f64(value);
}
