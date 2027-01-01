import { describe, expect, test } from "bun:test";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { assignOwnership, cloneReport } from "../../../microts/compiler/passes/ownership/index.ts";
import { fileCheck, formatFailures } from "../../../microts/compiler/testing/filecheck.ts";
import { rejection } from "../passes/kit.ts";
import { CASES } from "./cases.ts";
import { copiesOf, input, issuesOf, observe, owned } from "./kit.ts";
import { MAIN as M, stateProgram } from "./state.ts";

/** Each function follows its first line without a gap. */
function directives(after: string): string {
  return after.split("\n").map((line) => `// ${line.startsWith("fn ") ? "CHECK" : "CHECK-NEXT"}: ${line.trim()}`).join("\n");
}

describe("the program after the pass", () => {
  test.each(CASES.map((each) => [each.name, each] as const))("%s", (_, { source, after, clones }) => {
    const before = observe(input(source));
    const result = owned(source);
    const checked = fileCheck(directives(after), printProgram(result.program, result.types));
    if (!checked.ok) throw new Error(formatFailures(checked));
    expect(issuesOf(result)).toEqual([]);
    expect(copiesOf(result.program)).toEqual([...clones]);
    expect(before).not.toBeNull();
    expect(before).not.toContain("trap");
    expect(observe(result)).toEqual(before);
  });
});

describe("a call Rust has no form for", () => {
  test("two references to one place, one of them for writing", () => {
    const text = stateProgram(
      `fn @copyName(_0: &mut Item, _1: &Item) -> unit role=function {
  _0.name = read _1.name
}
fn @f() -> unit role=function {
  eval call @copyName(read ${M}.cell(current), read ${M}.cell(current))
}`,
      ["f"],
    );
    expect(rejection(text, assignOwnership)).toContain("two operands of a call are references to one place, and one is written");
  });

  test("another phase", () => {
    const text = stateProgram("fn @f() -> unit role=function {}", ["f"]).replace("phase=repr-selected", "phase=built");
    expect(rejection(text, assignOwnership)).toContain("repr-selected");
  });
});

describe("specialised functions", () => {
  const bump = `fn @bump(_0: &mut Item) -> unit role=function {
  _0.n = add read _0.n, read ${M}.cell(count)
}`;
  const names = (body: string) => [...owned(stateProgram(`${bump}\nfn @f(_0: i32) -> unit role=function {\n${body}\n}`, [])).program.fns].map(({ name }) => name).filter((name) => name.startsWith("bump."));

  test("one for a place, however often it is asked for", () => {
    expect(names(`eval call @bump(read ${M}.cell(current))\neval call @bump(read ${M}.cell(current))`)).toEqual(["bump.in_current"]);
  });

  test("one for every element a local selects", () => {
    expect(names(`let _1: i32 = add read _0, 1i32\neval call @bump(read ${M}.cell(items)[read _0])\neval call @bump(read ${M}.cell(items)[read _1])`)).toEqual(["bump.in_items"]);
  });

  test("another one for another place", () => {
    expect(names(`eval call @bump(read ${M}.cell(current))\neval call @bump(read ${M}.cell(items)[0i32])\neval call @bump(read ${M}.cell(items)[1i32])`)).toEqual(["bump.in_current", "bump.in_items", "bump.in_items"]);
  });

  test("the function stays as it is for the storage of a local", () => {
    expect(names(`let mut _1: Item = call @item("x", 1i32)\neval call @bump(read _1)`)).toEqual([]);
  });
});

test("the report names the function, the position, the type and the reason of each copy", () => {
  const text = stateProgram(
    `fn @f() -> unit role=function {
  ${M}.cell(current) = read ${M}.cell(items)[1i32]
  let _0: str = read ${M}.cell(current).name
  ${M}.cell(current).name = "later"
  eval rt host.log(read _0, read ${M}.cell(current).name) : unit
  eval rt seq.push(read ${M}.cell(current).tags, read ${M}.cell(items)[0i32].name) : unit
}`,
    ["f"],
  );
  const { program, types } = owned(text);
  const lines = cloneReport(program, types).split("\n");
  expect(lines.map((line) => line.replace(/\d+:\d+-\d+/, "AT"))).toEqual(["f AT Item borrowed-source", "f AT str borrowed-source", ""]);
});
