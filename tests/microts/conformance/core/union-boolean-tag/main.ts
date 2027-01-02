// A discriminant of type boolean.
import type { i32 } from "@pocketjs/framework/solid/std";

type Parsed = { ok: true; value: i32 } | { ok: false; error: string };

const parse = (text: string): Parsed => (text === "" ? { ok: false, error: "empty" } : { ok: true, value: text.length });

export function case_construct(): Parsed[] {
  return [parse("abc"), parse("")];
}

export function case_if_tag(): string[] {
  const show = (result: Parsed): string => {
    if (result.ok) return `value ${result.value}`;
    return `error ${result.error}`;
  };
  return [show(parse("ab")), show(parse(""))];
}

export function case_if_not_tag(): i32[] {
  const valueOr = (result: Parsed, fallback: i32): i32 => {
    if (!result.ok) return fallback;
    return result.value;
  };
  return [valueOr(parse("abcd"), -1), valueOr(parse(""), -1)];
}

export function case_compare_tag(): string[] {
  const show = (result: Parsed): string => {
    if (result.ok === false) return result.error;
    return `${result.value}`;
  };
  return [show(parse("a")), show(parse(""))];
}

export function case_switch_tag(): string[] {
  const show = (result: Parsed): string => {
    switch (result.ok) {
      case true:
        return `+${result.value}`;
      case false:
        return `-${result.error}`;
    }
  };
  return [show(parse("abc")), show(parse(""))];
}

export function case_ternary(): i32 {
  let total: i32 = 0;
  for (const text of ["a", "", "bb"]) {
    const result = parse(text);
    total += result.ok ? result.value : 100;
  }
  return total;
}

export function case_logical_guard(): boolean[] {
  const long = (result: Parsed): boolean => result.ok && result.value > 2;
  return [long(parse("abc")), long(parse("a")), long(parse(""))];
}

export function case_tag_as_value(): boolean[] {
  return ["x", ""].map((text) => parse(text).ok);
}

export function case_write_member(): Parsed {
  const result = parse("abc");
  if (result.ok) result.value += 1;
  return result;
}

type Toggle = { on: true; since: i32 } | { on: false };

export function case_reassigned(): Toggle[] {
  const seen: Toggle[] = [];
  let toggle: Toggle = { on: false };
  for (let i: i32 = 0; i < 3; i++) {
    toggle = toggle.on ? { on: false } : { on: true, since: i };
    seen.push(toggle);
  }
  return seen;
}
