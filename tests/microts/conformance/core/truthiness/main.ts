import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Badge {
  text: string;
}

export function case_number_condition(): string[] {
  const describe = (n: i32): string => (n ? "some" : "none");
  return [describe(0), describe(3), describe(-1)];
}

export function case_float_condition(): string[] {
  const zero: f64 = 0;
  const describe = (x: f64): string => {
    if (x) return "true";
    return "false";
  };
  return [describe(0), describe(0.5), describe(zero / zero), describe(-zero)];
}

export function case_string_condition(): string[] {
  const title = (text: string): string => (text ? text : "untitled");
  return [title(""), title("x"), title(" ")];
}

export function case_optional_object(): string[] {
  const label = (badge: Badge | undefined): string => {
    if (badge) return badge.text;
    return "no badge";
  };
  return [label({ text: "NEW" }), label({ text: "" }), label(undefined)];
}

export function case_optional_string(): string[] {
  const show = (text: string | undefined): string => {
    if (!text) return "(empty)";
    return text;
  };
  return [show(undefined), show(""), show("ok")];
}

export function case_optional_number(): boolean[] {
  const has = (n: i32 | undefined): boolean => !!n;
  return [has(undefined), has(0), has(1)];
}

export function case_while_number(): i32 {
  let n: i32 = 5;
  let steps: i32 = 0;
  while (n) {
    n--;
    steps++;
  }
  return steps;
}

export function case_or_default(): string[] {
  const name = (text: string): string => text || "guest";
  return [name(""), name("ada")];
}

export function case_or_default_number(): i32[] {
  const size = (n: i32): i32 => n || 16;
  return [size(0), size(8)];
}

export function case_length_condition(): string[] {
  const state = (items: readonly i32[]): string => (items.length ? "filled" : "empty");
  return [state([]), state([0])];
}
