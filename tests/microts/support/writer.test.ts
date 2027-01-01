import { expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { Writer } from "../../../microts/compiler/support/writer.ts";

test("indents nested blocks and leaves blank lines empty", () => {
  const w = new Writer();
  w.enclose("fn f() {", "}", () => {
    w.line("a;").line().line("if x {").block(() => w.line("b;\nc;")).line("}");
  }).line();
  expect(w.toString()).toBe("fn f() {\n    a;\n\n    if x {\n        b;\n        c;\n    }\n}\n");
});

test("removes blanks at line ends but not inside a line", () => {
  const w = new Writer("\t");
  w.indent().write("a  ").write("b \t\n").write("  ").write("\n").write("c ");
  expect(w.toString()).toBe("\ta  b\n\n\tc");
});

test("join separates items on one line or on several", () => {
  const w = new Writer("  ");
  w.write("(").join(["a", "b"], ", ", (s) => w.write(s)).line(")");
  w.join([], ", ", () => w.write("never"));
  w.block(() => w.join([1, 2], ",\n", (n, i) => w.write(`${i}:${n}`)));
  expect(w.toString()).toBe("(a, b)\n  0:1,\n  1:2");
});

test("empty output and unbalanced dedent", () => {
  expect(new Writer().toString()).toBe("");
  expect(() => new Writer().dedent()).toThrow(CompilerBug);
});

test("the indent of a line is the depth at its first character", () => {
  const w = new Writer("  ");
  w.write("a").indent().write("b\n").write("").dedent().write("c\n\n").indent().write("\n\nd");
  expect(w.toString()).toBe("ab\nc\n\n\n\n  d");
});
