import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_plus(): string {
  const a = "left";
  const b = "right";
  return a + "-" + b;
}

export function case_plus_with_values(): string[] {
  const n: i32 = 4;
  const x: f64 = 0.5;
  const flag = true;
  return ["n=" + n, n + "px", "x=" + x, "flag=" + flag];
}

export function case_numbers_add_before_text(): string[] {
  const a: i32 = 1;
  const b: i32 = 2;
  return [a + b + "!", "!" + a + b, "!" + (a + b)];
}

export function case_in_loop(): string {
  let text = "";
  for (let i: i32 = 0; i < 12; i++) text += i;
  return text;
}

export function case_append_mixed(): string {
  let text = "log:";
  const n: i32 = 7;
  text += " ";
  text += n;
  text += true;
  text += `/${n * 2}`;
  return text;
}

export function case_prepend_in_loop(): string {
  let text = "";
  for (const letter of ["a", "b", "c"]) text = letter + text;
  return text;
}

export function case_self_append(): string {
  let text = "ab";
  text += text;
  text += text;
  return text;
}

export function case_append_to_field(): string {
  const message: { text: string } = { text: "a" };
  message.text += "b";
  message.text += 3;
  return message.text;
}

export function case_append_to_element(): string[] {
  const lines: string[] = ["x", "y"];
  lines[1]! += "z";
  return lines;
}

export function case_non_ascii(): string {
  let text = "";
  for (const part of ["é", "掌", "😀", "a"]) text += part;
  return text;
}

export function case_copies_are_independent(): string[] {
  let a = "one";
  const b = a;
  a += " two";
  return [a, b];
}
