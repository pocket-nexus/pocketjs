// The text of `null`: "null" in a template, nothing as an element of an array that is joined,
// and `null` in an observed value, where a property that holds it is written.
import type { f32, f64, i32 } from "@pocketjs/framework/solid/std";

interface Item {
  readonly id: i32;
  readonly note: string | null;
  readonly size?: i32 | null;
  readonly inner: { readonly deep: i32 | null } | null;
}

export function case_template(): string[] {
  const show = (value: i32 | null): string => `<${value}>`;
  const both = (value: i32 | null | undefined): string => `<${value}>`;
  return [show(null), show(1), both(null), both(undefined), both(2), `${null}`];
}

export function case_template_of_other_types(): string[] {
  const text = (value: string | null): string => `${value}`;
  const flag = (value: boolean | null): string => `${value}`;
  const number = (value: f64 | null): string => `${value}`;
  const single = (value: f32 | null): string => `${value}`;
  const literal = (value: "a" | "b" | null): string => `${value}`;
  return [text(null), text("null"), flag(null), flag(false), number(null), number(0.5), single(null), single(0.5), literal(null), literal("b")];
}

export function case_concatenation(): string[] {
  const show = (value: string | null): string => "a" + value;
  let text = "";
  const parts: (i32 | null | undefined)[] = [1, null, undefined];
  for (const part of parts) text += part;
  return [show(null), show("b"), text];
}

export function case_string_conversion(): string[] {
  const show = (value: i32 | null): string => String(value);
  return [show(null), show(3), String(null)];
}

export function case_join(): string[] {
  const ids: (i32 | null)[] = [1, null, 3];
  const both: (string | null | undefined)[] = ["a", null, undefined, "d"];
  const none: null[] = [null, null];
  return [ids.join("-"), both.join(), none.join("+"), `${ids}`, `${both}`];
}

export function case_join_of_rows(): string[] {
  const rows: (i32 | null)[][] = [[1, null], [null], [2, 3]];
  const pair: [i32, string | null, null] = [1, null, null];
  return [rows.join(";"), `${rows}`, `${pair}`];
}

export function case_sort(): string[] {
  const names: (string | null)[] = ["o", null, "m", "nz", "na"];
  const both: (string | null | undefined)[] = ["o", undefined, null, "a"];
  const numbers: (i32 | null)[] = [3, null, 10, 2];
  return [names.sort().map((name) => `${name}`).join(), both.toSorted().map((name) => `${name}`).join(), numbers.toSorted().map((value) => `${value}`).join()];
}

export function case_sort_with_comparator(): string {
  const numbers: (i32 | null)[] = [3, null, 1];
  numbers.sort((a, b) => (a ?? 2) - (b ?? 2));
  return numbers.map((value) => `${value}`).join();
}

export function case_observed_objects(): Item[] {
  return [
    { id: 1, note: null, inner: null },
    { id: 2, note: "n", size: null, inner: { deep: null } },
    { id: 3, note: "null", size: 0, inner: { deep: 1 } },
  ];
}

export function case_observed_null(): null {
  return null;
}

export function case_observed_absent(): i32 | null {
  const values: i32[] = [];
  return values.pop() ?? null;
}

export function case_observed_arrays(): (i32 | null)[][] {
  return [[null], [], [1, null]];
}

export function case_observed_both(): (i32 | null | undefined)[] {
  return [undefined, null, 1];
}

export function case_observed_array_or_null(): ((string | null)[] | null)[] {
  return [null, [null, "a"], []];
}

export function case_observed_tuple(): [i32, string | null, null, (i32 | null)[]] {
  return [1, null, null, [null, 2]];
}

export let shown: string | null = null;
export let shownBoth: i32 | null | undefined;

export function case_observed_variables(): void {
  shown = "text";
  shownBoth = null;
}

export function case_observed_variables_again(): void {
  shown = null;
  shownBoth = 1;
}
