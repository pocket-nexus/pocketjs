// A required property with the value `undefined` or `null` in a spread object replaces the earlier value.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Row {
  a: i32 | undefined;
  b: string | null;
  c: i32;
}

const absent: i32 | undefined = [1][3];
const row = (): Row => ({ a: 1, b: "x", c: 3 });

export function case_required(): Row {
  const next: { a: i32 | undefined } = { a: undefined };
  return { ...row(), ...next };
}

export function case_literal(): Row {
  return { ...row(), ...{ a: undefined, b: null } };
}

export function case_several(): Row {
  const a: { a: i32 | undefined } = { a: absent };
  const b: { b: string | null } = { b: null };
  return { ...row(), ...a, ...b, c: 9 };
}

export function case_null(): Row {
  const next: { b: string | null } = { b: null };
  return { ...row(), ...next };
}

function over<T>(base: { a: T | undefined; c: i32 }, next: { a: T | undefined }): { a: T | undefined; c: i32 } {
  return { ...base, ...next };
}

export function case_generic(): string {
  const r = over<i32>({ a: 1, c: 3 }, { a: absent });
  const t = over<string>({ a: "q", c: 3 }, { a: "r" });
  return `${r.a}/${r.c}/${t.a}`;
}

export function case_inferred(): string {
  const first = { a: 1 as i32 | undefined, k: 2 as i32 };
  const next: { a: i32 | undefined } = { a: absent };
  const both = { ...first, ...next };
  return `${both.a}/${both.k}`;
}

// An optional property has one absent state, and the guest tells a property without a value from one that
// is not there.
interface Patch {
  a?: i32;
}

const patched = (base: { a: i32; n: i32 }, patch: Patch): string => `${{ ...base, ...patch }.a}`;

// @differs: the guest replaces the value with undefined; native value "1"
export function case_optional_undefined(): string {
  return patched({ a: 1, n: 2 }, { a: undefined });
}

// @differs: the guest replaces the value with undefined; native value {w:1}
export function case_optional_assigned(): { w?: i32 } {
  const first: { w?: i32 } = { w: 1 };
  const next: { w?: i32 } = { w: undefined };
  return { ...first, ...next };
}
