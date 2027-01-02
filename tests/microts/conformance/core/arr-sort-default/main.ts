import type { i32 } from "@pocketjs/framework/solid/std";

export function case_strings(): string[] {
  const words: string[] = ["pear", "Apple", "fig", "apple", ""];
  words.sort();
  return words;
}

export function case_strings_non_ascii(): string[] {
  const words: string[] = ["掌", "é", "z", "😀", "\uff5e"];
  words.sort();
  return words;
}

// The default order compares the text of the elements.
export function case_numbers_compare_as_text(): i32[] {
  const values: i32[] = [10, 9, 1, -5, 100, 25];
  values.sort();
  return values;
}

export function case_to_sorted(): string[][] {
  const words: string[] = ["b", "a"];
  const sorted = words.toSorted();
  return [words, sorted];
}
