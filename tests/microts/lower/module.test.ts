// Module state, the order of the initialisers, and the exports. Each test lowers a program.

import { describe, expect, test } from "bun:test";
import { compileCase, expectMir } from "./kit.ts";

const NUMBERS = `import type { i32 } from "@pocketjs/framework/solid/std"; `;

describe("state", () => {
  test("a module-level binding is a plain cell of the unit of its module", () => {
    const lowered = compileCase(`
      let count: i32 = 5;
      export function add(n: i32): i32 { count = count + n; return count; }
    `);
    expectMir(
      lowered.text,
      `
      // CHECK: unit Main {
      // CHECK: kind module
      // CHECK: storage singleton
      // CHECK: cells count
      // CHECK: cell count: i32 unit Main kind plain
      // CHECK: fn @add
      // CHECK: read cell(count @ singleton<Main>, raw)
      `,
    );
    expect(lowered.call("add", "2")).toBe("7");
    expect(lowered.call("add", "1")).toBe("8");
  });

  test("modules run in evaluation order, each after the modules it imports", () => {
    const lowered = compileCase({
      "main.ts": `${NUMBERS}import { log, push } from "./log.ts"; import { b } from "./b.ts"; push(3); export const seen: i32 = b; export function trace(): i32 { return log; }`,
      "b.ts": `${NUMBERS}import { push } from "./log.ts"; push(2); export const b: i32 = 20;`,
      "log.ts": `${NUMBERS}export let log: i32 = 1; export function push(n: i32): void { log = log * 10 + n; }`,
    });
    expect(lowered.call("trace")).toBe("123");
    expect(lowered.state("seen")).toBe("20");
    expect([...lowered.program.units].map(({ name, kind }) => `${name} ${kind}`)).toEqual(["Log module", "B module", "Main module"]);
  });

  test("a binding that is read before its initialiser ran has the default value of its type", () => {
    const lowered = compileCase(`
      const first: i32 = read();
      let late: i32 = 7;
      let unread: i32 = 8;
      function read(): i32 { return late + 1; }
      export function f(): i32 { return first * 100 + late * 10 + unread; }
    `);
    expect(lowered.call("f")).toBe("178");
    expectMir(
      lowered.text,
      `
      // CHECK: fn @Main.setup()
      // CHECK-NEXT: cell(late @ singleton<Main>, raw) = rt val.default
      // CHECK-NEXT: return singleton<Main>
      `,
    );
  });

  test("a function that is stored first and called by a later statement counts as an early reader", () => {
    const lowered = compileCase(`
      function read(): i32 { return late; }
      let held: () => i32 = read;
      held = read;
      const first: i32 = held();
      let late: i32 = 7;
      export function f(): i32 { return first + late; }
    `);
    expect(lowered.call("f")).toBe("7");
  });

  test("a variable that closures of a module share is a cell", () => {
    const lowered = compileCase(`
      let step: i32 = 1;
      {
        let shared: i32 = 10;
        let up: () => void = () => { shared += step; };
        let get: () => i32 = () => shared;
        up = up; get = get;
        up(); up();
        step = get();
      }
      export function f(): i32 { return step; }
    `);
    expect(lowered.call("f")).toBe("12");
    expect([...lowered.program.cells].map(({ name }) => name)).toEqual(["step", "shared"]);
  });
});

describe("exports", () => {
  test("functions and variables are exported under their names", () => {
    const lowered = compileCase({
      "main.ts": `${NUMBERS}import { inner } from "./other.ts"; export { inner as renamed }; export let n: i32 = 3; export const fixed: i32 = 4; export function f(): i32 { return inner(); } function hidden(): i32 { return 1; } n = n + hidden();`,
      "other.ts": `${NUMBERS}export function inner(): i32 { return 9; }`,
    });
    expect(lowered.program.exports.map((item) => (item.kind === "state" ? `${item.name} state ${item.writable}` : `${item.name} fn`))).toEqual(["f fn", "renamed fn", "n state true", "fixed state false"]);
    expect(lowered.call("renamed")).toBe("9");
    expect(lowered.state("n")).toBe("4");
  });

  test("an export whose type contains a function is left out", () => {
    const lowered = compileCase(`
      export function apply(f: () => i32): i32 { return f(); }
      export const table = { run: (): i32 => 2 };
      export function f(): i32 { return apply(() => 3); }
    `);
    expect(lowered.program.exports.map(({ name }) => name)).toEqual(["f"]);
    expect(lowered.call("f")).toBe("3");
  });

  test("an export has the signature of the source, and the value of the host stays as it is", () => {
    const lowered = compileCase(`
      interface P { x: i32 }
      export function bump(p: P, by: i32): i32 { p.x += by; return p.x; }
      export function grown(xs: i32[], x: i32): i32[] { xs.push(x); return xs; }
      export function filled(p?: P): P { p ??= { x: 1 }; p.x += 1; return p; }
      export function clear(xs: i32[]): void { xs.length = 0; }
      export function f(): i32 { const p: P = { x: 1 }; bump(p, 1); return bump(p, 1); }
    `);
    expect([lowered.call("bump", "{x:1}", "2"), lowered.call("grown", "[1]", "2"), lowered.call("filled", "undefined"), lowered.call("filled", "{x:4}"), lowered.call("f")]).toEqual(["3", "[1,2]", "{x:2}", "{x:5}", "3"]);
    const exported = lowered.program.exports.flatMap((item) => (item.kind === "fn" ? [lowered.program.fns.get(item.fn)] : []));
    expect(exported.every(({ params, locals }) => params.every((id) => locals.get(id).binding === "value"))).toBe(true);
  });

  test("a function no body refers to is not in the output", () => {
    const { fns } = compileCase(`function unused(): i32 { return 1; } export function f(): i32 { return 2; }`);
    expect(fns("").map(({ name }) => name)).toEqual(["Main.setup", "Main.dispose", "main.init", "init", "f"]);
  });
});
