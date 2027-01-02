import type { i32 } from "@pocketjs/framework/solid/std";

const text: string = "pöcket掌";

export function case_constant_index(): (string | undefined)[] {
  return [text[0], text[1], text[6]];
}

export function case_outside(): (string | undefined)[] {
  const past: i32 = text.length;
  return [text[past], text[past + 5]];
}

export function case_loop(): string {
  let out = "";
  for (let i: i32 = text.length - 1; i >= 0; i--) out += text[i] ?? "";
  return out;
}

export function case_compare(): boolean[] {
  return [text[0] === "p", text[0] === "q", text[99] === undefined];
}
