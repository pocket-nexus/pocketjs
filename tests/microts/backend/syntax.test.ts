// The forms of the Rust syntax tree and the names that the emitter added.

import { describe, expect, test } from "bun:test";
import { block, call, letElse, lit, macroBrackets, pat, path, structLit } from "../../../microts/compiler/backend/rust/build.ts";
import { file, fn } from "../../../microts/compiler/backend/rust/build-item.ts";
import { NameScope } from "../../../microts/compiler/backend/rust/names.ts";
import { printExpr, printFile } from "../../../microts/compiler/backend/rust/print.ts";
import type { Expr } from "../../../microts/compiler/backend/rust/ast.ts";

describe("let with an else", () => {
  const printed = (value: Expr) => printFile(file([fn("f", [], block([letElse(pat.tupleStruct("Some", pat.bind("x")), value, block([], call("stop")))]))]));

  test("has the block behind the value", () => {
    expect(printed(path("value"))).toBe("fn f() {\n    let Some(x) = value else {\n        stop()\n    };\n}\n");
  });

  test("has parentheses around a value that ends with a brace, which rustc rejects before else", () => {
    expect(printed(structLit("Point", []))).toContain("let Some(x) = (Point {}) else {");
  });
});

test("a macro with brackets", () => {
  expect(printExpr(macroBrackets("vec", [lit.int(1), path("x")]))).toBe("vec![1, x]");
});

describe("NameScope", () => {
  test("a reserved name counts as handed out, with and without the raw prefix", () => {
    const scope = new NameScope(["main", "r#type"]);
    expect([scope.unique("main"), scope.unique("r#type"), scope.unique("main"), scope.unique("other")]).toEqual(["main_2", "type_2", "main_3", "other"]);
  });

  test("camel case has the number without an underscore, except after a digit", () => {
    const scope = new NameScope(["Row", "V1", "Self_", "__"], "camel");
    expect(["Row", "Row", "V1", "Self_", "__"].map((name) => scope.unique(name))).toEqual(["Row2", "Row3", "V1_2", "Self2", "__2"]);
  });
});
