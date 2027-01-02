import type { i32 } from "@pocketjs/framework/solid/std";

export let lines: i32 = 0;
export const probes = ["lines"];

function log(text: string): string {
  lines += 1;
  console.log(text);
  return text;
}

log("module");

export function case_loop(): i32 {
  for (let i: i32 = 3; i > 0; i--) log(`t-${i}`);
  log("go");
  return lines;
}

export function case_arguments_before_the_call(): string {
  console.log(log("first"), log("second"));
  return log("third");
}

export function case_inside_callbacks(): i32[] {
  return [1, 2].map((value) => {
    console.log("map", value);
    return value * 2;
  });
}

export function case_short_circuit(): boolean {
  const ready = false;
  return ready && log("never") === "never";
}

export function case_before_a_return(): string {
  for (const word of ["a", "stop", "b"]) {
    if (word === "stop") return word;
    console.log("word", word);
  }
  return "end";
}
