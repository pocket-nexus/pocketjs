// Function values that are stored: closures in variables, properties and arrays, closures
// with a state of their own, and functions that return closures. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("closures in a property, in an array and in a chosen variable", () => {
  const { text } = agree(
    `
    interface Button { label: string; press: (n: i32) => i32 }
    const double = (n: i32): i32 => n * 2;
    export function property(k: i32): i32[] { const b: Button = { label: "a", press: (n) => n + k }; const c: Button = { label: "b", press: double }; return [b.press(1), c.press(k), b.label.length]; }
    export function array(k: i32): i32[] { const fs: ((n: i32) => i32)[] = [double, (n) => n - k, (n) => n * k]; const out: i32[] = []; for (const f of fs) out.push(f(10)); out.push(fs[1]!(5)); return out; }
    export function chosen(k: i32): i32 { let f: (n: i32) => i32 = double; if (k > 2) f = (n) => n + k; return f(100); }
    export function optional(k: i32): i32[] { interface H { on?: (n: i32) => i32 } const hs: H[] = [{}, { on: (n) => n * k }]; return hs.map((h) => h.on?.(3) ?? -1); }
    `,
    [["property", "3"], ["array", "3"], ["chosen", "2"], ["chosen", "3"], ["optional", "4"]],
  );
  expectMir(
    text,
    `
    // The class of the property has one variant per function, with what the function captures.
    // CHECK: sum ButtonPressFn
    `,
  );
});

test("a closure with a variable of its own keeps it between calls", () => {
  const { text } = agree(
    `
    const counter = (start: i32): (() => i32) => { let n = start; return () => { n += 1; return n; }; };
    const pair = (): { add: (v: i32) => i32 } => { const seen: i32[] = []; return { add: (v) => { seen.push(v); return seen.length; } }; };
    export function two(): i32[] { const a = counter(0); const b = counter(10); return [a(), a(), b(), a(), b()]; }
    export function list(): i32[] { const cs = [counter(0), counter(5)]; cs[0]!(); cs[1]!(); cs[1]!(); return cs.map((c) => c()); }
    export function object(): i32[] { const p = pair(); p.add(4); return [p.add(5), p.add(6)]; }
    `,
    [["two"], ["list"], ["object"]],
  );
  expectMir(
    text,
    `
    // The function value is called through its place, so the state stays in it.
    // CHECK-LABEL: fn @list(
    // CHECK: [[CS:_[0-9]+]]:cs: [TwoAFn] = read
    // CHECK: call @counter.lambda(read [[CS]][0i32] as lambda::n)
    `,
  );
  expect(text).not.toContain("clone");
});

test("module state that closures share", () => {
  agree(
    `
    let count: i32 = 0;
    const handlers: (() => void)[] = [];
    const on = (by: i32): void => { handlers.push(() => { count += by; }); };
    on(1);
    on(10);
    export function fire(): i32 { for (const h of handlers) h(); handlers[0]!(); return count; }
    `,
    [["fire"], ["fire"]],
  );
});

test("a closure that calls a closure, and arguments the closure writes", () => {
  agree(
    `
    interface P { x: i32 }
    interface Rule { apply: (p: P) => void }
    const all = (rules: Rule[], p: P): void => { for (const rule of rules) rule.apply(p); };
    const then = (f: (n: i32) => i32, g: (n: i32) => i32): ((n: i32) => i32) => (n) => g(f(n));
    export function write(k: i32): i32 { const p: P = { x: 1 }; all([{ apply: (q) => { q.x += k; } }, { apply: (q) => { q.x *= 2; } }], p); return p.x; }
    export function composed(k: i32): i32 { const f = then((n) => n + k, (n) => n * 2); return then(f, f)(1); }
    `,
    [["write", "4"], ["composed", "3"]],
  );
});
