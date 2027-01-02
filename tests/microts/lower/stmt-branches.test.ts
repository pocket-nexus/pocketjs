// `if`, `switch`, variables without an initialiser, `return` and `throw`. Lowers one
// program per group.

import { expect, test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const each = (fn: string, ...args: readonly string[]): readonly Call[] => args.map((arg): Call => [fn, arg]);

test("if, and variables that get their value on each path", () => {
  const { text } = agree(
    `
    export function sign(n: i32): string { let s: string; if (n > 0) s = "+"; else if (n < 0) s = "-"; else s = "0"; return s; }
    export function later(n: i32): i32 | undefined { let r: i32 | undefined; if (n > 1) r = n; return r; }
    export function list(n: i32): i32[] { let xs: i32[]; if (n > 0) { xs = [n]; } else { xs = []; } xs.push(0); return xs; }
    export function shadow(n: i32): i32 { const x = n; { const x = 5; n += x; } return n * 10 + x; }
    export function both(a: i32): i32 { if (a > 0 && a < 5) return 1; if (!(a > 0) || a === 7) return 2; return 3; }
    `,
    ["sign", "later", "list", "shadow", "both"].flatMap((fn) => each(fn, "3", "0", "-2", "7", "9")),
  );
  expectMir(text, `// CHECK-LABEL: fn @sign(\n// CHECK: let [[S:_[0-9]+]]:s: str{{$}}\n// CHECK: [[S]] = "+"`);
});

test("a switch over integers, strings, literal unions, booleans and floats", () => {
  const { text } = agree(
    `
    type Mode = "off" | "slow" | "fast";
    export function int(n: i32): string { switch (n) { case 0: return "zero"; case 1: case 2: return "few"; case -1: return "minus"; default: return "many"; } }
    export function text(s: string): i32 { switch (s) { case "a": return 1; case "b": return 2; } return 0; }
    export function mode(m: Mode): i32 { switch (m) { case "off": return 0; case "slow": return 1; case "fast": return 2; } }
    export function flag(b: boolean): i32 { switch (b) { case true: return 1; case false: return 0; } }
    export function float(x: f64): i32 { switch (x) { case 0: return 1; case 0.5: return 2; default: return 3; } }
    export function absent(n: i32 | undefined): i32 { switch (n) { case undefined: return -1; case 1: return 1; default: return 2; } }
    export function inferred(n: i32): i32 { let r: i32 = 0; switch (n) { case 1: r = 5; break; case 2: { const k = n * 3; r = k; break; } default: r = 9; } return r; }
    `,
    [
      ...["int", "inferred"].flatMap((fn) => each(fn, "0", "1", "2", "-1", "7")),
      ...each("text", '"a"', '"b"', '""'),
      ...each("mode", '"off"', '"slow"', '"fast"'),
      ...each("flag", "true", "false"),
      ...each("float", "0", "-0", "0.5", "NaN"),
      ...each("absent", "undefined", "1", "2"),
    ],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @int(
    // CHECK: match _0 exhaustive {
    // CHECK: const 1, 2 => {
    // CHECK: default => {
    // CHECK-LABEL: fn @mode(
    // CHECK: match _0 exhaustive {
    // CHECK-NOT: default =>
    // CHECK-LABEL: fn @flag(
    `,
  );
});

test("clauses that run into the next one, and a default that is not the last", () => {
  agree(
    `
    export function fall(n: i32): string { let s = ""; switch (n) { case 1: s += "1"; case 2: s += "2"; break; case 3: s += "3"; default: s += "d"; case 4: s += "4"; } return s; }
    export function early(n: i32): string { let s = ""; switch (n) { default: s += "d"; case 1: s += "1"; break; case 2: s += "2"; } return s; }
    export function partly(n: i32, b: boolean): string { let s = ""; switch (n) { case 1: if (b) break; s += "1"; case 2: s += "2"; } return s; }
    export function inLoop(n: i32): string { let s = ""; for (let i: i32 = 0; i < n; i++) { switch (i) { case 1: continue; case 3: s += "!"; break; default: s += i; } s += ","; } return s; }
    export function labelled(n: i32): i32 { let c: i32 = 0; all: while (true) { c++; switch (c) { case 2: continue all; case 5: break all; } if (c > n) break; } return c; }
    export function empty(n: i32): i32 { switch (n) { } switch (n) { default: } return n; }
    `,
    [
      ...["fall", "early", "inLoop", "labelled", "empty"].flatMap((fn) => each(fn, "0", "1", "2", "3", "4", "5")),
      ["partly", "1", "true"],
      ["partly", "1", "false"],
      ["partly", "2", "true"],
      ["partly", "3", "true"],
    ],
  );
});

test("the clauses are tested in order, and only until one is equal", () => {
  agree(
    `
    const log: string[] = [];
    const t = (name: string, v: i32): i32 => { log.push(name); return v; };
    export function order(n: i32): string { log.splice(0); let r = ""; switch (t("s", n)) { case t("a", 1): r = "A"; break; case t("b", 2): r = "B"; break; default: r = "D"; break; case t("c", 3): r = "C"; } return r + log.join(""); }
    `,
    each("order", "1", "2", "3", "4"),
  );
});

test("a switch over the discriminant of a union gives each clause its member", () => {
  const { text } = agree(
    `
    type Event = { kind: "key"; code: i32 } | { kind: "move"; x: i32; path: i32[] } | { kind: "tick" } | { kind: "quit"; code: i32 };
    export function run(e: Event): Event { switch (e.kind) { case "key": e.code += 1; break; case "move": e.path.push(e.x); break; case "quit": e.code = 0; case "tick": break; } return e; }
    export function shared(e: Event): i32 { switch (e.kind) { case "key": case "quit": return e.code; default: return -1; } }
    export function all(e: Event): i32 { switch (e.kind) { case "key": return 1; case "move": return e.path.length; case "tick": return 3; case "quit": return e.code; } }
    `,
    ["run", "shared", "all"].flatMap((fn) => each(fn, '{kind:"key",code:4}', '{kind:"move",x:5,path:[1]}', '{kind:"tick"}', '{kind:"quit",code:6}')),
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @all(
    // CHECK: match _0 exhaustive {
    // CHECK-NOT: default =>
    // CHECK: return read _0
    `,
  );
});

test("throw is a trap with the message of the error", () => {
  const { text, call } = agree(
    `
    export function check(n: i32): i32 { if (n < 0) { throw new RangeError("negative"); } return n; }
    export function never(n: i32): i32 { const fail = (why: string): never => { throw new RangeError(why); }; return n > 0 ? n : fail(\`n is \${n}\`); }
    `,
    [...each("check", "1", "-1"), ...each("never", "1", "0")],
  );
  expect(() => call("never", "-5")).toThrow("n is -5");
  expectMir(text, `// CHECK-LABEL: fn @check(\n// CHECK: trap throw "negative"`);
});

test("only the side a condition of `true` and `false` selects has code", () => {
  const { text } = agree(
    `
    export function decided(n: i32): i32 { const a = false ? n++ : n * 2; const b = true ? a + 1 : n++; return a * 100 + b * 10 + n; }
    export function operands(n: i32): string { const a = false && n++ > 0; const b = true || n++ > 0; return \`\${a} \${b} \${n > 0 && false ? n++ : n}\`; }
    export function returns(n: i32): i32 { if (true) { return n; } }
    export function otherwise(n: i32): i32 { if (false) { n++; } else { return n; } }
    `,
    ["decided", "operands", "returns", "otherwise"].flatMap((fn) => each(fn, "3", "-2")),
  );
  for (const fn of ["decided", "returns", "otherwise"]) {
    const body = text.slice(text.indexOf(`fn @${fn}(`)).split("\n}")[0];
    expect(body).not.toMatch(/\bif\b|trap/);
  }
});

test("what follows a call that does not return is not run", () => {
  agree(
    `
    function fail(why: string): never { throw new RangeError(why); }
    function id(n: i32): i32 { return n; }
    export function behind(n: i32): i32 { return n > 0 ? n : id(fail("low")) + n++; }
    `,
    each("behind", "3", "1"),
  );
});
