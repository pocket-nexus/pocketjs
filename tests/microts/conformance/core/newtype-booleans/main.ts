// A newtype over a boolean or a set of literals has the methods of its values, and is compared with them.
import type { i32 } from "@pocketjs/framework/solid/std";

type Flag = boolean & { readonly __newtype?: "Flag" };

const flagOf = (b: boolean): Flag => b;

export function case_flag(): string {
  const f = flagOf(true);
  return f.toString() + `${f}` + String(f);
}

export function case_flag_call(): string {
  return flagOf(false).toString();
}

export function case_bool(): string {
  const b: boolean = true;
  return b.toString() + (1 > 2).toString() + (!b).toString();
}

export function case_value_of(): boolean {
  const f = flagOf(true);
  return f.valueOf() === true;
}

export function case_once(): string {
  let n: i32 = 0;
  const f = (): boolean => { n += 1; return n === 1; };
  const t = f().toString();
  return `${t}${n}`;
}

export function case_optional(): string {
  const f = (n: i32): boolean | undefined => (n > 0 ? n === 1 : undefined);
  return `${f(1)?.toString()}${f(0)?.toString() ?? "-"}`;
}

export function case_same(): boolean[] {
  const f = flagOf(true);
  const g = flagOf(false);
  const b: boolean = true;
  return [f === true, f === g, f === b, b === f, false !== f, f !== false];
}

export function case_same_optional(): boolean[] {
  const f = (n: i32): Flag | undefined => (n > 0 ? flagOf(true) : undefined);
  const b: boolean = true;
  return [f(1) === true, f(0) === true, f(1) === b, f(0) === undefined];
}

type Side = ("left" | "right") & { readonly __newtype?: "Side" };
type Level = (1 | 2) & { readonly __newtype?: "Level" };

const sideOf = (b: boolean): Side => (b ? "left" : "right");
const levelOf = (b: boolean): Level => (b ? 1 : 2);
const plain = (b: boolean): "left" | "up" => (b ? "left" : "up");

export function case_sets(): boolean[] {
  const s = sideOf(true);
  const t: string = "left";
  return [s === "left", s === plain(true), plain(false) === s, s === t, s === sideOf(false), levelOf(true) === 1, levelOf(false) === levelOf(true)];
}
