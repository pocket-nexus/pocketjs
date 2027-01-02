// The functions that leave the program because no call reaches them. They do so in the
// phase "owned" alone.

import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { Interpreter } from "../../../microts/compiler/mir/interp.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { assignOwnership } from "../../../microts/compiler/passes/ownership/index.ts";
import { simplify } from "../../../microts/compiler/passes/simplify.ts";
import { stateProgram } from "../ownership/state.ts";
import { expectValid, functions, parse, type Parsed } from "./kit.ts";

/** The program after the pass, which has given each function the number of its position. */
function simplified(text: string): Parsed {
  const parsed = parse(text);
  computeEffects(parsed.program);
  expectValid(parsed);
  simplify(parsed.program, { types: parsed.types });
  expectValid(parsed);
  return parsed;
}

const names = ({ program }: Parsed): readonly string[] => [...program.fns].map(({ name }) => name);
const exporting = (text: string, ...exported: readonly string[]): string =>
  functions(text, "owned").replace("\nentry ", `\n${exported.map((name) => `export fn ${name} = @${name}`).join("\n")}\nentry `);

describe("functions no call reaches", () => {
  test("an export stays with what it calls, and nothing else does", () => {
    const text = exporting(
      `fn @unused() -> i32 role=function {
  let _0: i32 = call @shared()
  return copy _0
}
fn @shared() -> i32 role=function {
  return 7i32
}
fn @main() -> i32 role=function {
  let _0: i32 = call @between()
  return copy _0
}
fn @between() -> i32 role=function {
  let _0: i32 = call @shared()
  return copy _0
}`,
      "main",
    );
    const { program, types } = simplified(text);
    expect(names({ program, types })).toEqual(["init", "shared", "main", "between"]);
    const interpreter = new Interpreter(program, types, { log: () => {}, random: () => 0, now: () => 0 });
    expect(interpreter.text(interpreter.callExport("main", []))).toBe("7");
  });

  test("functions that call each other and that nothing else calls go", () => {
    const pair = `fn @even(_0: i32) -> i32 role=function {
  let _1: i32 = call @odd(copy _0)
  return copy _1
}
fn @odd(_0: i32) -> i32 role=function {
  let _1: i32 = call @even(copy _0)
  return copy _1
}`;
    expect(names(simplified(exporting(`${pair}\nfn @f() -> i32 role=function {\n  return 1i32\n}`, "f")))).toEqual(["init", "f"]);
    expect(names(simplified(exporting(`${pair}\nfn @f() -> i32 role=function {\n  let _0: i32 = call @odd(1i32)\n  return copy _0\n}`, "f")))).toEqual(["init", "even", "odd", "f"]);
  });

  test("a function whose last call is in code that is never run goes", () => {
    const text = `fn @rare() -> unit role=function {
  trap unreachable
}
fn @f() -> unit role=function {
  if false {
    eval call @rare()
  }
}`;
    expect(names(simplified(exporting(text, "f")))).toEqual(["init", "f"]);
  });

  test("the lambdas of a closure class stay with the function that calls the class", () => {
    const closures = (call: string) => `sum Step closure-set { add { by: i32 }, twice }
fn @Step.add(_0: i32, _1: i32) -> i32 role=closure {
  let _2: i32 = add copy _0, copy _1
  return copy _2
}
fn @Step.twice(_0: i32) -> i32 role=closure {
  let _1: i32 = mul copy _0, 2i32
  return copy _1
}
fn @Step.call(_0: Step, _1: i32) -> i32 role=dispatch {
  match _0 exhaustive {
    variant add (by = _2: i32) => {
      let _3: i32 = call @Step.add(copy _2, copy _1)
      return copy _3
    }
    variant twice => {
      let _4: i32 = call @Step.twice(copy _1)
      return copy _4
    }
  }
}
fn @f() -> i32 role=function {
  let _0: Step = make sum Step::add { by = 3i32 }
  ${call}
}`;
    expect(names(simplified(exporting(closures("let _1: i32 = call @Step.call(copy _0, 4i32)\n  return copy _1"), "f")))).toEqual(["init", "Step.add", "Step.twice", "Step.call", "f"]);
    expect(names(simplified(exporting(closures("return 0i32"), "f")))).toEqual(["init", "f"]);
  });

  test("the original of a specialised function goes unless something still calls it", () => {
    const program = (more: string) =>
      stateProgram(
        `fn @bump(_0: &mut Item) -> unit role=function {
  _0.n = add read _0.n, read cap(%main).unit(singleton<main>).cell(count)
}
fn @f() -> unit role=function {
  eval call @bump(read cap(%main).unit(singleton<main>).cell(current))
${more}
}`,
        ["f"],
      );
    const after = (text: string) => {
      const parsed = parse(text);
      computeEffects(parsed.program);
      assignOwnership(parsed.program, { types: parsed.types });
      expect(names(parsed)).toContain("bump");
      expect(names(parsed)).toContain("bump.in_current");
      simplify(parsed.program, { types: parsed.types });
      expectValid(parsed);
      return names(parsed).filter((name) => name.startsWith("bump"));
    };
    expect(after(program(""))).toEqual(["bump.in_current"]);
    expect(after(program('  let mut _0: Item = call @item("x", 1i32)\n  eval call @bump(read _0)'))).toEqual(["bump", "bump.in_current"]);
  });

  test("before the phase owned every function stays", () => {
    const text = functions("fn @unused() -> unit role=function {}", "repr-selected");
    expect(names(simplified(text))).toEqual(["init", "unused"]);
  });
});

test("what the tables name stays, under its new number", () => {
  // `first` moves every function behind it by one.
  const text = `mir phase=owned dialect=solid
cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  cells seen
  reactions watch
  setup @main.setup
  dispose @main.dispose
}
cell seen: i32 unit main kind signal(@same)
reaction watch {
  unit main
  role effect
  body @main.watch
  dynamicDeps false
  info solid firstRun=immediate explicitDeps=false defer=false
}
entry init=@init runReaction=@react
fn @first() -> unit role=function {}
fn @same(_0: i32, _1: i32) -> bool role=function {
  let _2: bool = eq copy _0, copy _1
  return copy _2
}
fn @init() -> unit role=entry {}
fn @react(_0: u32, _1: instance) -> unit role=entry {}
fn @main.watch(_0: unitref<main>) -> unit role=reaction {}
fn @main.setup() -> unitref<main> role=unit-setup {
  return singleton<main>
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}`;
  const parsed = simplified(text);
  expect(names(parsed)).toEqual(["same", "init", "react", "main.watch", "main.setup", "main.dispose"]);
  const printed = printProgram(parsed.program, parsed.types);
  for (const part of ["signal(@same)", "body @main.watch", "init=@init", "runReaction=@react", "setup @main.setup", "dispose @main.dispose"]) expect(printed).toContain(part);
});
