// A value of a set of literals, narrowed to a part that another set has as well, is a value of that set.
import type { i32 } from "@pocketjs/framework/solid/std";

type A = "x" | "y" | "z";
type N = 1 | 2 | 3;

export function case_if(): string {
  const f = (a: A): "x" | "no" => { if (a === "y" || a === "z") return "no"; return a; };
  return f("x") + f("y");
}

export function case_sw(): string {
  const f = (a: A): "x" | "no" => { switch (a) { case "x": return a; default: return "no"; } };
  return f("x") + f("z");
}

export function case_assign(): string {
  const f = (a: A): string => {
    let r: "x" | "no" = "no";
    if (a === "x") r = a;
    return r;
  };
  return f("x") + f("z");
}

export function case_two(): string {
  const f = (a: A): "x" | "y" | "no" => a === "z" ? "no" : a;
  return f("x") + f("y") + f("z");
}

export function case_field(): string {
  const o: { a: A } = { a: "y" };
  const f = (): "y" | "q" => { if (o.a !== "y") return "q"; return o.a; };
  const r = f();
  o.a = "x";
  return r + f();
}

export function case_option(): string {
  const f = (a: A | undefined): "x" | "no" => a === undefined || a === "y" || a === "z" ? "no" : a;
  return f("x") + f(undefined);
}

export function case_option_kept(): string {
  const f = (a: A | undefined): "x" | "no" | undefined => a === "y" || a === "z" ? "no" : a;
  return `${f("x")}${f(undefined)}${f("y")}`;
}

export function case_number(): i32 {
  const f = (n: N): 1 | 9 => { if (n !== 1) return 9; return n; };
  return f(1) * 10 + f(3);
}

export function case_bool(): boolean {
  const f = (n: boolean): true | 0 => { if (!n) return 0; return n; };
  return f(true) === true;
}

export function case_arg(): string {
  const g = (v: "x" | "k"): string => `<${v}>`;
  const f = (a: A): string => a === "x" ? g(a) : "-";
  return f("x") + f("y");
}

export function case_element(): string {
  const list: ("x" | "k")[] = ["k"];
  const f = (a: A): void => { if (a === "x") list.push(a); };
  f("x");
  f("y");
  return list.join();
}

export function case_discriminant(): string {
  type U = { k: "a"; n: i32 } | { k: "b"; s: string } | { k: "c" };
  const f = (u: U): "a" | "other" => { if (u.k === "b" || u.k === "c") return "other"; return u.k; };
  return f({ k: "a", n: 1 }) + f({ k: "c" });
}

export function case_predicate(): string {
  const is = (a: A): a is "x" => a === "x";
  const f = (a: A): "x" | "no" => is(a) ? a : "no";
  return f("x") + f("y");
}
