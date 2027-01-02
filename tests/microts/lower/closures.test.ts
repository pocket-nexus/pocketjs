// Closure values: creation, environments, dispatch.

import { describe, expect, test } from "bun:test";
import { compileCase, expectMir } from "./kit.ts";

describe("dispatch", () => {
  test("a class with several members has one dispatch function with an arm per member", () => {
    const lowered = compileCase(`
      function one(v: i32): i32 { return v + 1; }
      export function run(k: i32, pick: boolean): i32 {
        let f: (v: i32) => i32 = one;
        if (pick) { f = (v) => v * k; }
        return f(10) + f(20);
      }
    `);
    expect(lowered.call("run", "3", "true")).toBe("90");
    expect(lowered.call("run", "3", "false")).toBe("32");
    expect(lowered.fns("").filter(({ role }) => role === "dispatch").length).toBe(1);
    expectMir(
      lowered.text,
      `
      // CHECK: sum RunFFn closure-set { one, lambda { k: i32 } }
      // CHECK: fn @RunFFn.call(_0:self: RunFFn, _1:v: i32) -> i32 role=dispatch
      // CHECK-NEXT: match _0 exhaustive {
      // CHECK: one =>
      // CHECK: call @one(read _1)
      // CHECK: lambda =>
      // CHECK: call @run.lambda(read _0 as lambda::k, read _1)
      `,
    );
  });

  test("the only member of a class is called without a dispatch function", () => {
    const lowered = compileCase(`
      function make(n: i32): () => i32 { return () => n; }
      export function run(): i32 { const f = make(6); return f(); }
    `);
    expect(lowered.call("run")).toBe("6");
    expect(lowered.fns("").filter(({ role }) => role === "dispatch").length).toBe(0);
  });

  test("a class without a member has a dispatch function that is never reached", () => {
    const lowered = compileCase(`
      interface Hooks { done: () => i32 }
      function make(): Hooks { return make(); }
      function use(hooks: Hooks): i32 { return hooks.done(); }
      export function run(n: i32): i32 { if (n < 0) return use(make()); return n; }
    `);
    expect(lowered.call("run", "1")).toBe("1");
    expectMir(
      lowered.text,
      `
      // CHECK: sum HooksDoneFn closure-set {
      // CHECK: fn @HooksDoneFn.call(
      // CHECK-NEXT: trap unreachable
      `,
    );
  });
});

describe("environments", () => {
  test("a variable that lives in the environment is written through the place of the closure", () => {
    const lowered = compileCase(`
      function counter(from: i32): () => i32 { let n = from; return () => { n += 1; return n; }; }
      export function run(): i32 {
        const a = counter(10);
        const b = counter(20);
        a(); a();
        return a() * 100 + b();
      }
    `);
    expect(lowered.call("run")).toBe("1321");
    expectMir(lowered.text, `// CHECK: fn @counter.lambda(_0:n: &mut i32) -> i32 role=closure`);
  });

  test("a stateful member makes the self parameter of the dispatch function a place", () => {
    const lowered = compileCase(`
      function counter(from: i32): () => i32 { let n = from; return () => { n += 1; return n; }; }
      function zero(): i32 { return 0; }
      export function run(fresh: boolean): i32 {
        let f: () => i32 = zero;
        if (fresh) { f = counter(1); }
        f();
        return f();
      }
    `);
    expect(lowered.call("run", "true")).toBe("3");
    expect(lowered.call("run", "false")).toBe("0");
    expectMir(lowered.text, `// CHECK: .call(_0:self: &mut`);
  });

  test("a closure holds a closure", () => {
    const lowered = compileCase(`
      function add(n: i32): (v: i32) => i32 { return (v) => v + n; }
      function compose(f: (v: i32) => i32, g: (v: i32) => i32): () => i32 { return () => f(g(1)); }
      export function run(): i32 { const h = compose(add(10), add(100)); return h(); }
    `);
    expect(lowered.call("run")).toBe("111");
  });

  test("a closure that names itself denotes the environment that runs", () => {
    const lowered = compileCase(`
      function make(step: i32): (n: i32) => i32 {
        function down(n: i32): i32 { if (n <= 0) return n; return down(n - step); }
        return down;
      }
      export function run(): i32 { const f = make(3); return f(10); }
    `);
    expect(lowered.call("run")).toBe("-2");
  });

  test("a function value in a property is called through the class of the property", () => {
    const lowered = compileCase(`
      interface Op { run: (v: i32) => i32 }
      function use(op: Op, v: i32): i32 { return op.run(v); }
      export function run(k: i32): i32 { return use({ run: (v) => v - k }, 9) * 10 + use({ run: (v) => v * v }, 2); }
    `);
    expect(lowered.call("run", "4")).toBe("54");
  });
});
