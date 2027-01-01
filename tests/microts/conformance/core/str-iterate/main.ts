import type { i32 } from "@pocketjs/framework/solid/std";

export function case_for_of(): string[] {
  const out: string[] = [];
  for (const character of "aé掌😀") out.push(character);
  return out;
}

export function case_for_of_empty(): i32 {
  let count: i32 = 0;
  for (const character of "") count += character.length;
  return count;
}

export function case_spread(): string[] {
  return [..."x😀y"];
}

export function case_spread_length(): i32[] {
  const text = "🚀🚀";
  return [[...text].length, text.length];
}

export function case_index_loop(): i32 {
  const text = "mississippi";
  let count: i32 = 0;
  for (let i: i32 = 0; i < text.length; i++) if (text.charAt(i) === "s") count++;
  return count;
}

export function case_break(): string {
  let word = "";
  for (const character of "first second") {
    if (character === " ") break;
    word += character;
  }
  return word;
}

export function case_reverse(): string {
  return [..."stressed"].reverse().join("");
}

export function case_character_classes(): i32[] {
  let digits: i32 = 0;
  let letters: i32 = 0;
  let others: i32 = 0;
  for (const character of "a1b22-c é") {
    if (character >= "0" && character <= "9") digits++;
    else if (character >= "a" && character <= "z") letters++;
    else others++;
  }
  return [digits, letters, others];
}
