import type { i32 } from "@pocketjs/framework/solid/std";

const text: string = "banana";
const mixed: string = "x😀掌x😀";

export function case_index_of(): i32[] {
  return [text.indexOf("an"), text.indexOf("b"), text.indexOf("a"), text.indexOf("z"), text.indexOf("banana!")];
}

export function case_index_of_from(): i32[] {
  return [text.indexOf("an", 2), text.indexOf("a", 5), text.indexOf("a", 6), text.indexOf("b", -3)];
}

export function case_index_of_empty(): i32[] {
  return [text.indexOf(""), text.indexOf("", 3), text.indexOf("", 100), "".indexOf("")];
}

export function case_last_index_of(): i32[] {
  return [text.lastIndexOf("an"), text.lastIndexOf("a"), text.lastIndexOf("z"), text.lastIndexOf("")];
}

export function case_last_index_of_from(): i32[] {
  return [text.lastIndexOf("an", 2), text.lastIndexOf("a", 0), text.lastIndexOf("b", -1)];
}

export function case_includes(): boolean[] {
  return [text.includes("nan"), text.includes("nab"), text.includes(""), text.includes("ban", 1)];
}

export function case_starts_with(): boolean[] {
  return [text.startsWith("ban"), text.startsWith("an"), text.startsWith("an", 1), text.startsWith(""), text.startsWith("bananas")];
}

export function case_ends_with(): boolean[] {
  return [text.endsWith("ana"), text.endsWith("ban"), text.endsWith("ban", 3), text.endsWith("")];
}

export function case_non_ascii(): i32[] {
  return [mixed.indexOf("掌"), mixed.indexOf("😀"), mixed.lastIndexOf("😀"), mixed.indexOf("x", 1)];
}

export function case_non_ascii_tests(): boolean[] {
  return [mixed.includes("掌x"), mixed.startsWith("x😀"), mixed.endsWith("😀"), mixed.startsWith("掌", 3)];
}

export function case_all_positions(): i32[] {
  const found: i32[] = [];
  let at: i32 = text.indexOf("a");
  while (at !== -1) {
    found.push(at);
    at = text.indexOf("a", at + 1);
  }
  return found;
}

export function case_file_extension(): string[] {
  const extension = (path: string): string => {
    const dot: i32 = path.lastIndexOf(".");
    return dot < 0 ? "" : path.slice(dot + 1);
  };
  return [extension("icon.small.png"), extension("README"), extension(".env")];
}
