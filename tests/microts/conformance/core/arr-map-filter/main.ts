import type { f64, i32 } from "@pocketjs/framework/solid/std";

const values: i32[] = [1, 2, 3, 4, 5];

export function case_map(): i32[] {
  return values.map((value) => value * value);
}

export function case_map_to_other_types(): string {
  const texts: string[] = values.map((value) => `#${value}`);
  const flags: boolean[] = values.map((value) => value > 3);
  const halves: f64[] = values.map((value) => value / 2);
  return `${texts.join("")} ${flags.join("")} ${halves.join(" ")}`;
}

export function case_map_with_index(): i32[] {
  return values.map((value, index) => value * 10 + index);
}

export function case_map_block_body(): string[] {
  return values.map((value) => {
    if (value % 2 === 0) return "even";
    const text = `odd${value}`;
    return text;
  });
}

export function case_map_to_objects(): { id: i32; label: string }[] {
  const names: string[] = ["a", "b"];
  return names.map((label, id) => ({ id, label }));
}

export function case_filter(): i32[] {
  return values.filter((value) => value % 2 === 1);
}

export function case_filter_with_index(): i32[] {
  return values.filter((_, index) => index !== 2);
}

export function case_filter_all_and_none(): i32[][] {
  return [values.filter(() => true), values.filter((value) => value > 100)];
}

export function case_filter_strings(): string[] {
  const words: string[] = ["a", "", "b", ""];
  return words.filter((word) => word !== "");
}

export function case_filter_present(): i32[] {
  const sparse: (i32 | undefined)[] = [1, undefined, 0, undefined, 3];
  return sparse.filter((value) => value !== undefined);
}

export function case_chain(): i32 {
  return values
    .filter((value) => value !== 3)
    .map((value) => value * 2)
    .filter((value) => value > 2)
    .reduce((sum, value) => sum + value, 0);
}

export function case_function_reference(): i32[] {
  return values.map(triple);
}

function triple(value: i32): i32 {
  return value * 3;
}

export function case_map_of_empty(): i32 {
  const none: string[] = [];
  return none.map((text) => text.length).length;
}

export function case_source_unchanged(): i32[] {
  return values;
}
