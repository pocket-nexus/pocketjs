// A function whose result says what its argument, or its receiver, is.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Cat { kind: "cat"; lives: i32 }
interface Dog { kind: "dog"; tricks: string[] }
interface Fish { kind: "fish" }

type Pet = Cat | Dog | Fish;

const isCat = (p: Pet): p is Cat => p.kind === "cat";

function isDog(p: Pet): p is Dog {
  if (p.kind === "dog") return true;
  return false;
}

const isNotFish = (p: Pet): p is Cat | Dog => p.kind !== "fish";
const isText = (x: string | undefined): x is string => x !== undefined;
const isSet = <T,>(x: T | null): x is T => x !== null;
const isOn = (s: string): s is "on" | "off" => s === "on" || s === "off";

function check(x: i32 | undefined): asserts x is i32 {
  if (x === undefined) throw new Error("absent");
}

function ensure(ok: boolean): asserts ok {
  if (!ok) throw new Error("no");
}

const pets = (): Pet[] => [{ kind: "cat", lives: 9 }, { kind: "dog", tricks: ["sit"] }, { kind: "fish" }];

class Slot {
  item: string | null = null;

  full(): this is Slot & { item: string } { return this.item !== null; }
}

export function case_arrow(): i32[] {
  return pets().map((p) => (isCat(p) ? p.lives : -1));
}

export function case_block(): string[] {
  return pets().map((p) => (isDog(p) ? p.tricks.join() : p.kind));
}

export function case_negated(): string[] {
  return pets().map((p) => { if (!isDog(p)) return p.kind; return p.tricks[0] ?? "none"; });
}

export function case_members(): string[] {
  return pets().map((p) => (isNotFish(p) ? (p.kind === "cat" ? "c" : "d") : "f"));
}

export function case_and(): string[] {
  return pets().map((p) => (isDog(p) && p.tricks.length > 0 ? "trained" : "other"));
}

export function case_or(): string[] {
  return pets().map((p) => (isCat(p) || isDog(p) ? "warm" : "cold"));
}

export function case_filter(): i32 {
  let n: i32 = 0;
  for (const cat of pets().filter(isCat)) n += cat.lives;
  return n;
}

export function case_find(): string {
  const d = pets().find(isDog);
  return d?.tricks[0] ?? "none";
}

export function case_every(): boolean[] {
  const ps = pets();
  return [ps.every(isCat), ps.slice(0, 1).every(isCat), ps.some(isDog)];
}

export function case_option(): string {
  const f = (x: string | undefined): string => (isText(x) ? x.toUpperCase() : "-");
  return f("a") + f(undefined);
}

export function case_generic(): i32 {
  const f = (x: i32 | null): i32 => (isSet(x) ? x + 1 : 0);
  return f(4) * 10 + f(null);
}

export function case_literal(): string[] {
  const f = (s: string): "on" | "off" | "?" => (isOn(s) ? s : "?");
  return [f("on"), f("off"), f("x")];
}

export function case_asserts(): i32 {
  const f = (x: i32 | undefined): i32 => { check(x); return x * 2; };
  return f(4);
}

export function case_asserts_condition(): i32 {
  const f = (x: i32 | undefined): i32 => { ensure(x !== undefined); return x * 3; };
  return f(4);
}

export function case_compared_result(): string[] {
  return pets().map((p) => (isCat(p) === true ? "cat" : "no"));
}

export function case_in_while(): i32 {
  const ps = pets();
  let n: i32 = 0;
  let p = ps.pop();
  while (p !== undefined && !isCat(p)) { n++; p = ps.pop(); }
  return n;
}

export function case_kept_condition(): string[] {
  return pets().map((p) => { const cat = isCat(p); return cat ? `${p.lives}` : p.kind; });
}

export function case_receiver(): string[] {
  const f = (item: string | null): string => {
    const s = new Slot();
    s.item = item;
    return s.full() ? s.item.toUpperCase() : "empty";
  };
  return [f("a"), f(null)];
}
