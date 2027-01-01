import { expect, test } from "bun:test";
import { assert, bug, CompilerBug, unreachable } from "../../../microts/compiler/support/assert.ts";

function caught(fn: () => unknown): CompilerBug {
  try {
    fn();
  } catch (e) {
    if (e instanceof CompilerBug) return e;
  }
  throw new Error("expected a CompilerBug");
}

test("CompilerBug carries the pass and the node dump", () => {
  const e = caught(() => bug("bad node", { pass: "ownership", detail: "let x" }));
  expect(e).toBeInstanceOf(Error);
  expect([e.name, e.message, e.pass, e.detail]).toEqual(["CompilerBug", "bad node", "ownership", "let x"]);
  expect(caught(() => bug("plain")).pass).toBeUndefined();
});

test("assert throws only on a falsy condition", () => {
  assert(1, "unused");
  expect(caught(() => assert(0, "zero")).message).toBe("zero");
});

test("unreachable names the kind of a node", () => {
  const escaped = (x: unknown): never => unreachable(x as never, "expression");
  expect(caught(() => escaped({ kind: "call" })).message).toBe('unexpected expression: kind "call"');
  expect(caught(() => escaped("zz")).message).toBe("unexpected expression: zz");
  expect(caught(() => escaped(null)).message).toBe("unexpected expression: null");
});

test("unreachable describes an object that String cannot convert", () => {
  const node: object = Object.assign(Object.create(null), { tag: "x", value: 1 });
  expect(caught(() => unreachable(node as never)).message).toBe("unexpected value: object with keys [tag, value]");
});
