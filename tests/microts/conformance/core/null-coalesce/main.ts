// `??`, `??=` and `?.` take `null` and `undefined` alike, and `?.` gives `undefined` for both.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Leaf {
  label: string | null;
  size?: i32 | null;
}
interface Branch {
  leaf: Leaf | null;
  other?: Leaf | null;
}
interface Root {
  branch: Branch | null;
  readonly name: () => string | null;
}

const leaf = (label: string | null): Leaf => ({ label });

export function case_coalesce(): i32[] {
  const or = (value: i32 | null): i32 => value ?? 7;
  const both = (value: i32 | null | undefined): i32 => value ?? 8;
  return [or(null), or(0), both(null), both(undefined), both(0)];
}

export function case_coalesce_to_an_absent_value(): (i32 | null | undefined)[] {
  const a = (value: i32 | undefined): i32 | null => value ?? null;
  const b = (value: i32 | null): i32 | undefined => value ?? undefined;
  return [a(undefined), a(1), b(null), b(2)];
}

export function case_coalesce_chain(): i32[] {
  const first = (a: i32 | null, b: i32 | undefined, c: i32 | null | undefined): i32 => a ?? b ?? c ?? -1;
  return [first(1, 2, 3), first(null, 2, 3), first(null, undefined, 3), first(null, undefined, null)];
}

export function case_right_side_runs_when_needed(): i32[] {
  let calls: i32 = 0;
  const next = (): i32 => {
    calls++;
    return calls * 10;
  };
  const read = (value: i32 | null): i32 => value ?? next();
  return [read(1), calls, read(null), calls];
}

export function case_assign_local(): (i32 | null)[] {
  let a: i32 | null = null;
  a ??= 3;
  const first = a;
  a ??= 4;
  let b: i32 | null | undefined = null;
  b ??= 5;
  let c: i32 | null | undefined;
  c ??= 6;
  return [first, a, b, c];
}

export function case_assign_null(): (i32 | null)[] {
  let a: i32 | null | undefined;
  a ??= null;
  let b: i32 | null | undefined = 1;
  b ??= null;
  return [a, b];
}

export function case_assign_property(): Leaf[] {
  const empty: Leaf = { label: null };
  const zero: Leaf = { label: "", size: 0 };
  const cleared: Leaf = { label: "x", size: null };
  for (const item of [0, 1, 2]) {
    const target = item === 0 ? empty.size : item === 1 ? zero.size : cleared.size;
    if (target == null) {
      if (item === 0) empty.size ??= 1;
      else cleared.size ??= 2;
    }
  }
  empty.label ??= "named";
  zero.label ??= "unused";
  zero.size ??= 9;
  return [empty, zero, cleared];
}

export function case_assign_object(): Branch[] {
  const a: Branch = { leaf: null };
  const made = (a.leaf ??= leaf("new"));
  made.size = 1;
  const b: Branch = { leaf: leaf("old"), other: null };
  const kept = (b.leaf ??= leaf("unused"));
  kept.size = 2;
  const filled = (b.other ??= leaf("other"));
  filled.size = 3;
  return [a, b];
}

export function case_chain(): (string | null | undefined)[] {
  const label = (branch: Branch | null): string | null | undefined => branch?.leaf?.label;
  return [label(null), label({ leaf: null }), label({ leaf: leaf(null) }), label({ leaf: leaf("l") })];
}

export function case_chain_is_undefined(): boolean[] {
  const missing = (branch: Branch | null): boolean[] => [branch?.leaf === undefined, branch?.leaf === null];
  return [...missing(null), ...missing({ leaf: null }), ...missing({ leaf: leaf("l") })];
}

export function case_chain_through_both(): (i32 | null | undefined)[] {
  const size = (branch: Branch | null | undefined): i32 | null | undefined => branch?.other?.size;
  return [
    size(null),
    size(undefined),
    size({ leaf: null }),
    size({ leaf: null, other: null }),
    size({ leaf: null, other: { label: null } }),
    size({ leaf: null, other: { label: null, size: null } }),
    size({ leaf: null, other: { label: null, size: 4 } }),
  ];
}

export function case_chain_with_fallback(): string[] {
  const label = (root: Root | null): string => root?.branch?.leaf?.label ?? "none";
  const name = (): string | null => null;
  return [label(null), label({ branch: null, name }), label({ branch: { leaf: null }, name }), label({ branch: { leaf: leaf("deep") }, name })];
}

export function case_chain_of_calls(): (i32 | undefined)[] {
  const size = (text: string | null): i32 | undefined => text?.trim().length;
  const named = (root: Root | null): i32 | undefined => root?.name()?.length;
  const branch = null;
  return [size(null), size(" ab "), named(null), named({ branch, name: () => null }), named({ branch, name: () => "abc" })];
}

export function case_chain_of_elements(): (i32 | null | undefined)[] {
  const rows: (i32[] | null)[] = [[1, 2], null];
  return [rows[0]?.[1], rows[0]?.[5], rows[1]?.[0], rows[2]?.[0]];
}

export function case_optional_call(): (i32 | undefined)[] {
  const call = (fn: ((n: i32) => i32) | null): i32 | undefined => fn?.(3);
  return [call(null), call((n) => n + 1)];
}

export function case_writes_through_a_chain(): Branch[] {
  const write = (branch: Branch | null): void => {
    branch?.leaf?.label?.trim();
    const target = branch?.leaf;
    if (target) target.size = 9;
  };
  const a: Branch = { leaf: null };
  const b: Branch = { leaf: leaf("b") };
  write(null);
  write(a);
  write(b);
  return [a, b];
}

export function case_asserted_chain(): i32 {
  const branch: Branch = { leaf: { label: "l", size: 5 } };
  return branch.leaf!.size!;
}

export function case_trap_asserted_null(): i32 {
  const branch: Branch = { leaf: { label: null } };
  return branch.leaf!.label!.length;
}

type Result = { readonly ok: true; readonly value: i32 | null } | { readonly ok: false; readonly error: string | null };

export function case_chain_to_a_discriminant(): (string | null | undefined)[] {
  const run = (n: i32): Result | null => (n === 0 ? null : n > 1 ? { ok: true, value: null } : { ok: false, error: "failed" });
  const error = (n: i32): string | null | undefined => {
    const result = run(n);
    return result?.ok === false ? result.error : undefined;
  };
  return [error(0), error(1), error(2)];
}

export function case_call_of_a_keyed_function(): string {
  const table: Record<"a" | "b", (() => string) | null> = { a: () => "A", b: null };
  const keys: ("a" | "b")[] = ["a", "b"];
  return keys.map((key) => table[key]?.() ?? "none").join();
}
