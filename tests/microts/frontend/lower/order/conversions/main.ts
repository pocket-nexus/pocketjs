// Operators on operands that change each other, and conditions used for their value.
import type { i32 } from "@pocketjs/framework/solid/std";

let trace = "";
let state: i32 = 0;

function at(name: string, value: i32): i32 {
  trace += name;
  return value;
}

function bump(): i32 {
  state += 1;
  return state;
}

function text(name: string, value: string | undefined): string | undefined {
  trace += name;
  return value;
}

function taken(): string {
  const all = trace;
  trace = "";
  return all;
}

export function case_operands(): i32[] {
  state = 1;
  const a = state + bump();
  const b = bump() * 10 + state;
  const c = state < bump() ? state : -state;
  return [a, b, c];
}

export function case_short_circuit_values(): string {
  const a = text("a", "") || text("b", "x");
  const b = text("c", undefined) ?? text("d", "y");
  const c = text("e", "z") && text("f", "w");
  const d = at("g", 0) || at("h", 2);
  return `${taken()} ${a} ${b} ${c} ${d}`;
}

export function case_chain_stops(): string {
  const list: { f?: (n: i32) => i32; n: i32 }[] = [{ n: 1 }, { n: 2, f: (n) => n * 2 }];
  const a = list[at("a", 0)]?.f?.(at("b", 1));
  const b = list[at("c", 1)]?.f?.(at("d", 5));
  const c = list[at("e", 9)]?.n;
  return `${taken()} ${a} ${b} ${c}`;
}

export function case_literals(): string {
  const o = { z: at("a", 1), a: at("b", 2), ...{ m: at("c", 3) }, z2: [at("d", 4), ...[at("e", 5)], at("f", 6)] };
  return `${taken()} ${o.z}${o.a}${o.m}${o.z2.join("")}`;
}

export function case_switch_tests(): string {
  let out = "";
  for (let i: i32 = 0; i < 4; i++) {
    switch (at("s", i)) {
      case 2:
        out += "two";
      case 0:
        out += "zero";
        break;
      default:
        out += "other";
      case 3:
        out += "three";
    }
  }
  return `${taken()} ${out}`;
}

export function case_loop_header(): string {
  const fs: (() => i32)[] = [];
  for (let i: i32 = at("a", 0), n: i32 = at("b", 2); i < at("c", n); i += at("d", 1)) fs.push(() => i);
  return `${taken()} ${fs.map((f) => f()).join()}`;
}

export function case_comma(): i32 {
  const a = (at("a", 1), at("b", 2));
  return a * 10 + taken().length;
}
