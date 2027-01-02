// Types that are a number, a text or a flag with a name of their own.
import { type f64, type i32, i32 as toI32 } from "@pocketjs/framework/solid/std";

type UserId = i32 & { readonly __newtype?: "UserId" };
type Name = string & { readonly __newtype?: "Name" };
type Flag = boolean & { readonly __newtype?: "Flag" };
type Meters = f64 & { readonly __newtype?: "Meters" };

interface User { id: UserId; name: Name; active: Flag }

const first: UserId = 7;

export function case_object(): User {
  return { id: 1, name: "ada", active: true };
}

export function case_arithmetic(): i32 {
  const a: UserId = 3;
  return a + 1;
}

export function case_sum_of_two(): i32 {
  const a: UserId = 3;
  const b: UserId = 4;
  return a * b;
}

export function case_compare(): boolean[] {
  const a: UserId = 3;
  const b: UserId = 4;
  return [a === b, a < b, a === 3, a !== first];
}

export function case_text(): string {
  const n: Name = "x";
  return `${first}:${n}`;
}

export function case_flag(): string {
  const f: Flag = true;
  return f ? "yes" : "no";
}

export function case_flag_not(): boolean {
  const f: Flag = false;
  return !f;
}

export function case_parameter(): i32 {
  const next = (id: UserId): UserId => (id + 1) as UserId;
  return next(next(first));
}

export function case_array(): i32 {
  const ids: UserId[] = [1, 2, 3];
  let s: i32 = 0;
  for (const id of ids) s += id;
  return s;
}

export function case_index(): string {
  const xs = ["a", "b", "c"];
  const i: UserId = 2;
  return xs[i] ?? "none";
}

export function case_update(): i32 {
  let id: UserId = 1;
  id++;
  id += 5;
  return id;
}

export function case_option(): string {
  const find = (ok: boolean): UserId | undefined => (ok ? 5 : undefined);
  return `${find(true) ?? 0} ${find(false) ?? 0}`;
}

export function case_truth(): string[] {
  const show = (id: UserId): string => (id ? "set" : "zero");
  return [show(0), show(4)];
}

export function case_negate(): i32 {
  const a: UserId = 3;
  return -a;
}

export function case_convert(): i32 {
  const m: Meters = 2.75;
  return toI32(m);
}

export function case_sort(): i32[] {
  const ids: UserId[] = [3, 1, 2];
  ids.sort((a, b) => a - b);
  return ids;
}

export function case_join(): string {
  const names: Name[] = ["a", "b"];
  return names.join("-");
}

export function case_includes(): boolean {
  const ids: UserId[] = [1, 2];
  return ids.includes(2);
}

export function case_spread(): User {
  const u: User = { id: 1, name: "a", active: false };
  return { ...u, id: 2 };
}

export function case_keys(): i32 {
  const u: User = { id: 1, name: "a", active: false };
  u.id = (u.id + 41) as UserId;
  return u.id;
}
