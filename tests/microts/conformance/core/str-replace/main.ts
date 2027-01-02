export function case_first_match(): string[] {
  return ["a-b-c".replace("-", "+"), "abc".replace("x", "y"), "abc".replace("abc", "")];
}

export function case_all_matches(): string[] {
  return ["a-b-c".replaceAll("-", "+"), "aaaa".replaceAll("aa", "b"), "abc".replaceAll("x", "y")];
}

export function case_longer_replacement(): string {
  return "1 < 2 < 3".replaceAll("<", "&lt;");
}

export function case_empty_pattern(): string[] {
  return ["abc".replace("", "_"), "abc".replaceAll("", "_")];
}

export function case_dollar_sequences(): string[] {
  return ["abc".replace("b", "[$&]"), "abc".replace("b", "$$"), "abc".replace("b", "$`$'"), "abc".replace("b", "$1")];
}

export function case_non_ascii(): string[] {
  return ["café掌".replace("é", "e"), "掌上掌".replaceAll("掌", "😀"), "😀a😀".replaceAll("😀", "")];
}

export function case_fill_template(): string {
  const template = "Hello {name}, {name}!";
  return template.replaceAll("{name}", "Ada");
}

export function case_chained(): string {
  return "a b c".replace("a", "x").replace("c", "z").replaceAll(" ", "");
}

export function case_source_unchanged(): string[] {
  const source = "aa";
  const result = source.replaceAll("a", "b");
  return [source, result];
}
