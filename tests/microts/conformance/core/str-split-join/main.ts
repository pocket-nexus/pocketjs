import type { i32 } from "@pocketjs/framework/solid/std";

export function case_split(): string[] {
  return "red,green,blue".split(",");
}

export function case_split_empty_fields(): string[][] {
  return [",a,,b,".split(","), "".split(","), ",".split(",")];
}

export function case_split_absent_separator(): string[] {
  return "one".split(";");
}

export function case_split_long_separator(): string[] {
  return "a => b => c".split(" => ");
}

export function case_split_overlapping(): string[] {
  return "aaaaa".split("aa");
}

export function case_split_into_units(): string[] {
  return "héy掌".split("");
}

export function case_split_empty_text_into_units(): i32 {
  return "".split("").length;
}

export function case_split_non_ascii_separator(): string[] {
  return "一、二、三".split("、");
}

export function case_split_astral_separator(): string[] {
  return "a😀b😀".split("😀");
}

export function case_round_trip(): boolean[] {
  const texts: string[] = ["a-b-c", "-", "", "no separator", "--x"];
  return texts.map((text) => text.split("-").join("-") === text);
}

export function case_replace_by_split_and_join(): string {
  return "a.b.c".split(".").join("/");
}

export function case_lines(): i32[] {
  return "first\nsecond line\n\nlast".split("\n").map((line) => line.length);
}

export function case_key_value(): string[] {
  const pairs = "w=12;h=7".split(";");
  const out: string[] = [];
  for (const pair of pairs) {
    const parts = pair.split("=");
    out.push(`${parts[0] ?? ""} is ${parts[1] ?? ""}`);
  }
  return out;
}
