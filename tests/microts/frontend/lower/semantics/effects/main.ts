// Targets, operands and arguments with side effects.
import type { i32 } from "@pocketjs/framework/solid/std";

let trace = "";
function t<T>(name: string, value: T): T {
  trace += name;
  return value;
}
function taken(): string {
  const all = trace;
  trace = "";
  return all;
}

interface Part {
  v: i32;
  o?: { w?: i32 };
}

class Account {
  readonly parts: Part[] = [{ v: 1 }, { v: 2, o: {} }];
  readonly xs: i32[] = [1, 2, 3];
  private stored: i32 = 0;
  get n(): i32 {
    trace += "g";
    return this.stored;
  }
  set n(value: i32) {
    trace += "s";
    this.stored = value;
  }
  part(i: i32): Part {
    trace += "@";
    return this.parts[i]!;
  }
}

export function case_target_is_evaluated_once(): string {
  const a = new Account();
  a.part(t("i", 0)).v += t("r", 5);
  a.part(1).o!.w ??= t("d", 4);
  a.part(1).o!.w ??= t("x", 9);
  a.n += t("v", 2);
  a.n++;
  const old = a.n--;
  a.xs[t("k", 1)]! *= t("m", 3);
  return `${a.parts[0]!.v} ${a.parts[1]!.o?.w} ${a.n} ${old} ${a.xs.join()} ${taken()}`;
}

export function case_old_value_is_read_first(): string {
  let x = 1;
  const change = (): i32 => {
    x = 10;
    return 5;
  };
  x += change();
  let y = 2;
  const sum = y + (y = 7) + y++ * y;
  const xs = [1, 2, 3];
  let i = 0;
  xs[i++] = xs[i++]! + i;
  const both = (a: i32, b: i32): string => `${a}-${b}`;
  return `${x} ${y} ${sum} ${xs.join()} ${both(i, (i = 9))} ${i}`;
}

export function case_parts_of_literals(): string {
  const base: { a: i32; b?: i32; c: i32 } = { a: 1, c: 3 };
  const o = { b: t("b", 9), ...base, a: t("a", 7), ...{ c: t("c", 5) }, d: t("d", 1) };
  const xs = [t("1", 1), ...[t("2", 2), 3], t("4", 4)];
  return `${o.a}${o.b}${o.c}${o.d} ${xs.join()} ${taken()}`;
}

function part(present: boolean): { n?: { v: i32; f: (x: i32) => i32 } } {
  trace += "p";
  return present ? { n: { v: 1, f: (x) => x + 1 } } : {};
}

export function case_chain_skips_arguments(): string {
  const a = part(true).n?.f(t("a", 1));
  const b = part(false).n?.f(t("b", 2));
  const c = (part(false).n?.v ?? t("c", 9)) + (part(true)?.n?.v ?? t("d", 8));
  return `${a} ${b} ${c} ${taken()}`;
}
