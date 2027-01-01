const ordered = (a: string, b: string): boolean[] => [a < b, a === b, a > b];

export function case_equality(): boolean[] {
  const a: string = "ab";
  const b: string = "a" + "b";
  return [a === b, a !== b, a === "AB", "" === ""];
}

export function case_order_ascii(): boolean[][] {
  return [ordered("apple", "banana"), ordered("b", "abc"), ordered("same", "same")];
}

export function case_prefix_is_less(): boolean[][] {
  return [ordered("app", "apple"), ordered("", "a")];
}

export function case_upper_case_is_less(): boolean[] {
  return ordered("Zebra", "apple");
}

export function case_digits_compare_as_text(): boolean[] {
  return ordered("10", "9");
}

export function case_non_ascii(): boolean[][] {
  return [ordered("z", "é"), ordered("é", "掌")];
}

export function case_astral_before_private_use(): boolean[] {
  return ordered("😀", "\uff5e");
}

export function case_less_or_equal(): boolean[] {
  return ["a" <= "a", "a" >= "b", "b" >= "a"];
}

export function case_smallest_of_list(): string {
  const names: string[] = ["mira", "zoe", "ada", "bob"];
  let first = names[0] ?? "";
  for (const name of names) if (name < first) first = name;
  return first;
}

export function case_comparator(): string[] {
  const names: string[] = ["b", "c", "a", "B"];
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return names;
}

export function case_composed_and_decomposed(): boolean {
  const composed: string = "\u00e9";
  return composed === "e\u0301";
}
