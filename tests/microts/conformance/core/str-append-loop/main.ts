import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_nested_loops(): string {
  let text = "";
  for (let y: i32 = 0; y < 3; y++) {
    for (let x: i32 = 0; x <= y; x++) text += "*";
    text += "\n";
  }
  return text;
}

export function case_while(): string {
  let text = "";
  let n: i32 = 6;
  while (n > 0) {
    text += n % 2;
    n = n >> 1;
  }
  return text;
}

export function case_field(): { text: string; lines: i32 } {
  const page: { text: string; lines: i32 } = { text: "", lines: 0 };
  for (const word of ["one", "two"]) {
    page.text += word;
    page.text += ";";
    page.lines += 1;
  }
  return page;
}

export function case_elements(): string[] {
  const columns: string[] = ["", ""];
  for (let i: i32 = 0; i < 5; i++) columns[i % 2]! += i;
  return columns;
}

export function case_reads_itself(): string {
  let text = "a";
  for (let i: i32 = 0; i < 3; i++) text += text.length;
  return text;
}

export function case_separator(): string {
  const values: f64[] = [0.5, 2, -1.25];
  let text = "";
  for (const value of values) {
    if (text !== "") text += ", ";
    text += value;
  }
  return text;
}

export function case_several_strings(): string[] {
  let vowels = "";
  let others = "";
  for (const letter of "handheld") {
    if ("aeiou".includes(letter)) vowels += letter;
    else others += letter;
  }
  return [vowels, others];
}
