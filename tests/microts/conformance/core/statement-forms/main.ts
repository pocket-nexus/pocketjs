// Forms of statements that other cases use in one arrangement only.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_empty(): i32 {
  let n: i32 = 0;
  for (; n < 3; n++);
  ;
  if (n > 5) {} else n += 10;
  {}
  return n;
}

export function case_comma(): i32 {
  let a: i32 = 0;
  let b: i32 = 0;
  for (a = 0, b = 10; a < b; a++, b--) {}
  return (a++, a * 100 + b);
}

export function case_void(): string {
  let n: i32 = 0;
  const f = (): i32 => ++n;
  void f();
  const u = void f();
  return `${n} ${u === undefined}`;
}

export function case_declaration_list(): i32 {
  let a: i32 = 1, b = a + 1, c: i32;
  c = a + b;
  return a * 100 + b * 10 + c;
}

export function case_two_loop_variables(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0, j: i32 = 5; i < j; i += 2, j--) out.push(i * 10 + j);
  return out;
}

export function case_labels(): i32[] {
  const out: i32[] = [];
  a: for (const x of [1, 2, 3] as i32[]) {
    b: while (true) {
      if (x === 2) continue a;
      if (x === 3) break a;
      break b;
    }
    out.push(x);
  }
  return out;
}

export function case_label_on_switch(): string[] {
  const f = (n: i32): string => {
    let s = "";
    out: switch (n) { case 1: for (;;) { s += "x"; if (s.length > 2) break out; } case 2: s = "two"; }
    return s;
  };
  return [f(1), f(2), f(3)];
}

export function case_continue_do(): i32 {
  let i: i32 = 0;
  let s: i32 = 0;
  do {
    i++;
    if (i % 2 === 0) continue;
    s += i;
  } while (i < 7);
  return s;
}

export function case_continue_in_switch(): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < 5; i++) { switch (i) {
    case 1: continue;
    case 3: break;
    default: s += i;
  } s += 100; }
  return s;
}

export function case_default_first(): string[] {
  const f = (n: i32): string => {
    let s = "";
    switch (n) {
      default: s += "d";
      case 1: s += "1"; break;
      case 2: s += "2";
    }
    return s;
  };
  return [f(0), f(1), f(2)];
}

export function case_default_between(): string[] {
  const f = (n: i32): string => {
    let s = "";
    switch (n) {
      case 1: s += "1";
      default: s += "d";
      case 2: s += "2";
    }
    return s;
  };
  return [f(0), f(1), f(2)];
}

export function case_only_default(): i32 {
  let n: i32 = 1;
  switch (n) { default: n = 5; }
  return n;
}

export function case_empty_switch(): i32 {
  let n: i32 = 1;
  switch (n++) {}
  return n;
}

export function case_switch_of_expressions(): string[] {
  const a: i32 = 2;
  const f = (n: i32): string => { switch (n) {
    case a: return "a";
    case a + 1: return "b";
    default: return "-";
  } };
  return [f(2), f(3), f(4)];
}

export function case_nested_return(): i32 {
  for (let i: i32 = 0; ; i++) for (let j: i32 = 0; j < i; j++) if (i * j > 10) return i * 10 + j;
}

export function case_throw_not_reached(): i32 {
  const f = (n: i32): i32 => { switch (n) { case 1: return 5; } throw new Error("other"); };
  return f(1);
}

export function case_while_with_assignment(): string {
  const xs = ["a", "b", ""];
  let i: i32 = 0;
  let s: string;
  let out = "";
  while ((s = xs[i++] ?? "") !== "") out += s;
  return out + i;
}

export function case_while_element(): i32 {
  const xs: i32[] = [3, 4];
  let x: i32 | undefined;
  let s: i32 = 0;
  while ((x = xs.pop()) !== undefined) s = s * 10 + x;
  return s;
}

export function case_shadowed(): string {
  const a = "o";
  let s = "";
  {
    const a = 1;
    s += a;
    {
      const a = true;
      s += a;
    }
  }
  for (const a of ["f"]) s += a;
  return s + a;
}

export function case_function_in_block(): i32 {
  let r: i32 = 0;
  if (r === 0) {
    const g = (n: i32): i32 => h(n) + 1;
    function h(n: i32): i32 { return n * 2; }
    r = g(4);
  }
  return r;
}

export function case_conditional_statement(): i32 {
  let n: i32 = 0;
  const bump = (k: i32): i32 => (n += k);
  n === 0 ? bump(3) : bump(5);
  n > 2 && bump(10);
  n > 100 || bump(100);
  return n;
}

export function case_bounds(): f64 {
  let t: f64 = 0;
  for (let x: f64 = 0; x <= 1; x += 0.25) t += x;
  return t;
}

export function case_early_exit_from_for_of(): string {
  let s = "";
  for (const c of "a,b") { if (c === ",") break; s += c; }
  return s;
}
