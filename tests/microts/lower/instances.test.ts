// The functions of the output: one per source function, static bindings and form.

import { describe, expect, test } from "bun:test";
import { compileCase, expectMir } from "./kit.ts";

const names = (fns: readonly { readonly name: string }[]) => fns.map(({ name }) => name);

describe("static bindings", () => {
  test("two lambdas give two instances, and each calls its lambda directly", () => {
    const lowered = compileCase(`
      function twice(n: i32, f: (v: i32) => i32): i32 { return f(f(n)); }
      export function a(n: i32): i32 { return twice(n, (v) => v + 1); }
      export function b(n: i32): i32 { return twice(n, (v) => v * 3); }
    `);
    expect(names(lowered.fns("twice"))).toEqual(["twice[a.lambda]", "twice[b.lambda]"]);
    expect(lowered.call("a", "5")).toBe("7");
    expect(lowered.call("b", "5")).toBe("45");
    expect(lowered.program.types.sums.length).toBe(0);
    expectMir(
      lowered.text,
      `
      // CHECK: fn @"twice[a.lambda]"(
      // CHECK-NEXT: call @a.lambda(read _0)
      // CHECK-NEXT: call @a.lambda(read _1)
      `,
    );
  });

  test("one function bound twice is one instance", () => {
    const { fns } = compileCase(`
      function inc(v: i32): i32 { return v + 1; }
      function twice(n: i32, f: (v: i32) => i32): i32 { return f(f(n)); }
      export function f(n: i32): i32 { return twice(n, inc) + twice(n + 1, inc); }
    `);
    expect(names(fns("twice"))).toEqual(["twice[inc]"]);
  });

  test("a variable two lambdas capture is one parameter, and a captured variable that is assigned is a place", () => {
    const lowered = compileCase(`
      function both(f: (v: i32) => void, g: (v: i32) => void): void { f(1); g(2); f(3); }
      export function run(k: i32): i32 {
        let total: i32 = 0;
        both((v) => { total = total * 10 + v * k; }, (v) => { total = total * 10 + v; });
        return total;
      }
    `);
    expect(lowered.call("run", "1")).toBe("123");
    const [both] = lowered.fns("both");
    expect(both?.params.map((id) => both.locals.get(id)).map(({ name, binding }) => `${name} ${binding}`)).toEqual(["k value", "total mut"]);
  });

  test("a recursion that passes its parameter on ends in one instance", () => {
    const lowered = compileCase(`
      function repeat(n: i32, f: (v: i32) => void): void { if (n > 0) { f(n); repeat(n - 1, f); } }
      export function sum(n: i32): i32 { let t: i32 = 0; repeat(n, (v) => { t += v; }); return t; }
    `);
    expect(lowered.call("sum", "4")).toBe("10");
    expect(names(lowered.fns("repeat"))).toEqual(["repeat[sum.lambda]"]);
  });

  test("a lambda of an outer activation keeps the variable of that activation", () => {
    const lowered = compileCase(`
      function rec(n: i32, f: (v: i32) => void): i32 {
        let x: i32 = n;
        if (n > 0) { rec(n - 1, (v) => { x = x * 10 + v; }); }
        f(x);
        return x;
      }
      export function run(): i32 { let t: i32 = 0; rec(2, (v) => { t = v; }); return t; }
    `);
    // 0 → f(0): x of n=1 is 10; f(10): x of n=2 is 30.
    expect(lowered.call("run")).toBe("30");
    expect(names(lowered.fns("rec["))).toEqual(["rec[run.lambda]", "rec[rec.lambda]"]);
  });

  test("a lambda that captures a bound parameter is specialised with it", () => {
    const lowered = compileCase(`
      function apply(n: i32, f: (v: i32) => i32): i32 { return f(n); }
      function outer(n: i32, g: (v: i32) => i32): i32 { return apply(n, (v) => g(v) + 1); }
      export function run(k: i32): i32 { return outer(k, (v) => v * k) * 100 + outer(k, (v) => v - 1); }
    `);
    expect(lowered.call("run", "3")).toBe("1003");
    expect(lowered.fns("apply[").length).toBe(2);
    expect(lowered.program.types.sums.length).toBe(0);
  });

  test("a parameter that also gets a dynamic value has an instance for it", () => {
    const lowered = compileCase(`
      function call(f: () => i32): i32 { return f(); }
      function pick(n: i32): () => i32 { return () => n; }
      export function run(): i32 { const held = pick(4); return call(held) * 10 + call(() => 5); }
    `);
    expect(lowered.call("run")).toBe("45");
    expect(names(lowered.fns("call"))).toEqual(["call", "call[run.lambda]"]);
  });

  test("a local that stands for a function has no code of its own", () => {
    const lowered = compileCase(`
      export function run(n: i32): i32 {
        let total: i32 = 0;
        const add = (v: i32): void => { total += v; };
        add(n); add(n);
        return total;
      }
    `);
    expect(lowered.call("run", "4")).toBe("8");
    expect(lowered.program.types.sums.length).toBe(0);
  });
});

test("a variable without an initialiser that a static lambda assigns has a value at the call", () => {
  const { call } = compileCase(`
    export function run(n: i32): i32 {
      let out: i32;
      const set = (v: i32): void => { out = v; };
      out = 1;
      set(n);
      return out;
    }
  `);
  expect(call("run", "6")).toBe("6");
});

test("two lowerings of one source print the same program", () => {
  const source = `function twice(n: i32, f: (v: i32) => i32): i32 { return f(f(n)); } export function a(n: i32): i32 { return twice(n, (v) => v + 1); }`;
  expect(compileCase(source).text).toBe(compileCase(source).text);
});

test("the instances of a generic function have the names of their types", () => {
  const { fns, call } = compileCase(`
    function id<T>(v: T): T { return v; }
    export function run(): i32 { id(true); return id(4); }
  `);
  expect(names(fns("id"))).toEqual(["id<boolean>", "id<i32>"]);
  expect(call("run")).toBe("4");
});

test("mutual recursion ends", () => {
  const { call } = compileCase(`
    function even(n: i32): boolean { if (n === 0) return true; return odd(n - 1); }
    function odd(n: i32): boolean { if (n === 0) return false; return even(n - 1); }
    export function run(n: i32): boolean { return even(n); }
  `);
  expect(call("run", "7")).toBe("false");
});
