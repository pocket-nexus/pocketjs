// `typeof` in a comparison, for values whose type tells the answer and for optional ones.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Id = i32 & { readonly __newtype?: "Id" };

export function case_option(): string[] {
  const f = (x: i32 | undefined): string => (typeof x === "number" ? `${x + 1}` : "none");
  return [f(1), f(undefined)];
}

export function case_undefined(): string[] {
  const f = (x?: string): string => (typeof x === "undefined" ? "none" : x + "!");
  return [f("a"), f()];
}

export function case_not_undefined(): string[] {
  const f = (x?: string): string => (typeof x !== "undefined" ? x + "!" : "none");
  return [f("a"), f()];
}

export function case_null_is_object(): boolean[] {
  const f = (x: string | null): boolean => typeof x === "object";
  return [f(null), f("a")];
}

export function case_function(): i32[] {
  const f = (g: (() => i32) | undefined): i32 => (typeof g === "function" ? g() : 0);
  return [f(() => 3), f(undefined)];
}

export function case_known(): boolean[] {
  const n: f64 = 1;
  const s = "a";
  const b = true as boolean;
  const o = { a: 1 };
  const xs = [1];
  const id: Id = 3;
  return [typeof n === "number", typeof s === "string", typeof b === "boolean", typeof o === "object", typeof xs === "object", typeof id === "number", typeof n === "string"];
}

export function case_effect_kept(): string {
  const log: string[] = [];
  const f = (): i32 => { log.push("run"); return 1; };
  const r = typeof f() === "number";
  return `${r}${log.length}`;
}

export function case_literal_union(): boolean[] {
  const f = (x: "a" | "b"): boolean => typeof x === "string";
  const g = (x: 1 | 2): boolean => "number" === typeof x;
  return [f("a"), g(1)];
}

export function case_generic(): boolean[] {
  const f = <T,>(x: T | undefined): boolean => typeof x === "undefined";
  return [f(1), f<string>(undefined)];
}
