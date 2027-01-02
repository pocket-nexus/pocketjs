import type { f64, i32 } from "@pocketjs/framework/solid/std";

const half = (n: i32): i32 | undefined => (n % 2 === 0 ? n >> 1 : undefined);

export function case_returned(): (i32 | undefined)[] {
  return [half(8), half(7)];
}

export function case_narrow_by_if(): string[] {
  const show = (n: i32): string => {
    const result = half(n);
    if (result !== undefined) return `half is ${result}`;
    return "odd";
  };
  return [show(10), show(3)];
}

export function case_narrow_by_early_return(): i32[] {
  const quarter = (n: i32): i32 => {
    const first = half(n);
    if (first === undefined) return -1;
    const second = half(first);
    if (second === undefined) return -2;
    return second;
  };
  return [quarter(12), quarter(6), quarter(5)];
}

export function case_narrow_by_and(): boolean[] {
  const large = (value: i32 | undefined): boolean => value !== undefined && value > 10;
  return [large(undefined), large(5), large(50)];
}

export function case_narrow_by_ternary(): i32[] {
  const double = (value: i32 | undefined): i32 => (value === undefined ? 0 : value * 2);
  return [double(undefined), double(21)];
}

export function case_non_null_assertion(): i32 {
  const value = half(30)!;
  return value + 1;
}

export function case_local_variable(): (string | undefined)[] {
  let name: string | undefined;
  const before = name;
  name = "set";
  const after: string | undefined = name;
  name = undefined;
  return [before, after, name];
}

export function case_compare_with_value(): boolean[] {
  const four = half(8);
  const none = half(1);
  return [four === 4, four === 5, none === 4, none !== 4];
}

export function case_compare_options(): boolean[] {
  return [half(8) === half(8), half(8) === half(10), half(1) === half(3), half(8) === half(3)];
}

export function case_best_so_far(): f64 | undefined {
  const values: f64[] = [2.5, 7.25, 1];
  let best: f64 | undefined = undefined;
  for (const value of values) {
    if (best === undefined || value > best) best = value;
  }
  return best;
}

export function case_option_of_object(): string[] {
  interface Hit {
    at: i32;
    text: string;
  }
  const search = (text: string, part: string): Hit | undefined => {
    const at: i32 = text.indexOf(part);
    return at < 0 ? undefined : { at, text: text.slice(at) };
  };
  const hit = search("handheld", "held");
  const miss = search("handheld", "x");
  return [`${hit?.at} ${hit?.text}`, `${miss?.at} ${miss?.text}`];
}

export function case_option_parameter(): string {
  const label = (text: string, suffix: string | undefined): string => text + (suffix ?? "");
  return `${label("a", "b")} ${label("a", undefined)}`;
}

export function case_array_of_options(): i32 {
  const slots: (string | undefined)[] = ["a", undefined, "c"];
  let filled: i32 = 0;
  for (const slot of slots) if (slot !== undefined) filled += slot.length;
  return filled * 10 + slots.length;
}
