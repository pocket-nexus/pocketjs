import { len, type i32 } from "@pocketjs/framework/solid/std";

const name: string = "PocketJS";

export function case_template(): string {
  const count: i32 = 3;
  return `${name} has ${count} "runners"\n`;
}

export function case_length(): i32 {
  return len(name) + len("");
}

export const case_compare = (): boolean => name + "!" === "PocketJS!";
