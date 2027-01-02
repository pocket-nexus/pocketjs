// A type argument is found inside arrays, tuples, unions, records and functions of the arguments.
import { type Cap, type f64, type i32, type u8 } from "@pocketjs/framework/solid/std";

interface Ok<T> { ok: true; value: T }
interface Err<E> { ok: false; error: E }

type Result<T, E> = Ok<T> | Err<E>;

interface Tree<T> { value: T; kids: Tree<T>[] }

const ok = <T, E>(value: T): Result<T, E> => ({ ok: true, value });
const or = <T, E>(r: Result<T, E>, other: T): T => (r.ok ? r.value : other);
const second = <A, B>(pair: readonly [A, B]): B => pair[1];
const swap = <A, B>([a, b]: readonly [A, B]): [B, A] => [b, a];
const fold = <T, R>(t: Tree<T>, f: (value: T, kids: R[]) => R): R => f(t.value, t.kids.map((kid) => fold(kid, f)));

const keep = <T,>(xs: readonly (T | undefined)[]): T[] => {
  const out: T[] = [];
  for (const x of xs) if (x !== undefined) out.push(x);
  return out;
};

const compose = <A, B, C>(f: (a: A) => B, g: (b: B) => C): ((a: A) => C) => (a) => g(f(a));
const size = <T extends { length: i32 }>(x: T): i32 => x.length;
const firstOf = <T,>(xs: readonly T[], fallback: T): T => xs[0] ?? fallback;
const pairs = <K extends string, V>(keys: readonly K[], value: (k: K) => V): [K, V][] => keys.map((k): [K, V] => [k, value(k)]);
const same = <T,>(a: T, b: T): T[] => [a, b];

export function case_union_argument(): i32[] {
  const a: Result<i32, string> = ok(4);
  const b: Result<i32, string> = { ok: false, error: "x" };
  return [or(a, 0), or(b, 9)];
}

export function case_tuple_argument(): string {
  return second([1, "b"]) + second<boolean, string>([true, "c"]);
}

export function case_tuple_swap(): [string, i32] {
  const p: [i32, string] = [1, "a"];
  return swap(p);
}

export function case_recursive_type(): i32 {
  const t: Tree<i32> = { value: 1, kids: [{ value: 2, kids: [] }, { value: 3, kids: [{ value: 4, kids: [] }] }] };
  return fold(t, (v, kids: i32[]) => kids.reduce((a, b) => a + b, v));
}

export function case_element_or_undefined(): i32[] {
  const xs: (i32 | undefined)[] = [1, undefined, 3];
  return keep(xs);
}

export function case_functions(): string {
  const f = compose((n: i32) => n * 2, (n) => `<${n}>`);
  return f(21);
}

export function case_length_constraint(): i32 {
  return size([1, 2, 3]) + size("ab");
}

export function case_literal_elements(): [("x" | "y"), i32][] {
  const keys: readonly ("x" | "y")[] = ["x", "y"];
  return pairs<"x" | "y", i32>(keys, (k) => (k === "x" ? 1 : 2));
}

export function case_explicit_arguments(): f64[] {
  return same<f64>(1, 2.5);
}

export function case_first_or_fallback(): string {
  const none: string[] = [];
  return firstOf(none, "d") + firstOf(["e"], "d");
}

export function case_through_capacity(): i32 {
  const xs: Cap<u8[], 8> = [1, 2];
  return size(xs);
}

export function case_nested_instances(): i32 {
  const t: Tree<[i32, string]> = { value: [1, "a"], kids: [] };
  return fold(t, (v, kids: i32[]) => v[0] + v[1].length + kids.length);
}

export function case_option_argument(): string {
  const show = <T,>(x: T | undefined, f: (x: T) => string): string => (x === undefined ? "-" : f(x));
  const n: i32 | undefined = [7 as i32][0];
  return show(n, (k) => `${k + 1}`) + show<string>(undefined, (s) => s);
}

export function case_default_type_argument(): i32 {
  interface Box<T = i32> { v: T }
  const b: Box = { v: 3 };
  const c: Box<string> = { v: "abc" };
  return b.v + c.v.length;
}
