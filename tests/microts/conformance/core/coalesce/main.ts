import type { i32 } from "@pocketjs/framework/solid/std";

const maybe = (present: boolean, value: i32): i32 | undefined => (present ? value : undefined);

export function case_number(): i32[] {
  return [maybe(true, 5) ?? 1, maybe(false, 5) ?? 1, maybe(true, 0) ?? 1];
}

export function case_keeps_empty_string(): string[] {
  const text = (value: string | undefined): string => value ?? "default";
  return [text(""), text(undefined), text("a")];
}

export function case_keeps_false(): boolean[] {
  const flag = (value: boolean | undefined): boolean => value ?? true;
  return [flag(false), flag(undefined), flag(true)];
}

export function case_chain(): i32 {
  return maybe(false, 1) ?? maybe(false, 2) ?? maybe(true, 3) ?? 4;
}

export function case_right_side_not_evaluated(): i32[] {
  let calls: i32 = 0;
  const fallback = (): i32 => {
    calls += 1;
    return 100;
  };
  const a = maybe(true, 7) ?? fallback();
  const b = maybe(false, 7) ?? fallback();
  return [a, b, calls];
}

export function case_index_default(): i32[] {
  const values: i32[] = [10, 20];
  return [values[1] ?? -1, values[2] ?? -1];
}

export function case_assignment(): i32[] {
  let a: i32 | undefined = undefined;
  let b: i32 | undefined = maybe(true, 3);
  a ??= 9;
  b ??= 9;
  return [a, b];
}

export function case_object_default(): string {
  interface Theme {
    name: string;
  }
  const pick = (theme: Theme | undefined): Theme => theme ?? { name: "light" };
  return `${pick(undefined).name} ${pick({ name: "dark" }).name}`;
}
