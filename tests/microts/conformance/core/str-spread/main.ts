// A string spreads into one string per code point.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_count_of_each(): i32[] {
  const text = "banana";
  return ["a", "b", "z"].map((letter) => [...text].filter((other) => other === letter).length);
}

export function case_non_ascii(): string[] {
  return [..."é掌😀"];
}

export function case_between_items(): string[] {
  const text = "ab";
  return ["<", ...text, ">"];
}

export function case_reversed(): string {
  return [..."掌机"].reverse().join("");
}

export function case_empty(): string[] {
  const none = "";
  return [...none];
}

export function case_push(): string[] {
  const letters: string[] = ["x"];
  letters.push(..."yz");
  return letters;
}
