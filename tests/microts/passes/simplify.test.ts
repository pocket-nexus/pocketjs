import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { simplify } from "../../../microts/compiler/passes/simplify.ts";
import type { MirPhase } from "../../../microts/compiler/mir/nodes.ts";
import { printFn, printProgram } from "../../../microts/compiler/mir/print.ts";
import { capsByFn, check, expectValid, functions, moduleState, parse } from "./kit.ts";
import { SAMPLES } from "../mir/samples.ts";

/** The lines of the body of `@f` after the pass. */
function body(text: string): readonly string[] {
  const parsed = parse(text);
  // `simplify` recomputes the capabilities of a program it changes only.
  computeEffects(parsed.program);
  expectValid(parsed);
  simplify(parsed.program, { types: parsed.types });
  expectValid(parsed);
  const fn = [...parsed.program.fns].find(({ name }) => name === "f");
  if (fn === undefined) throw new Error("the program has no function f");
  return printFn(fn, parsed.program, parsed.types).split("\n").slice(1, -1).map((line) => line.trim());
}

/** The body of a function `f(signature)` with some callees at hand. */
function simplified(signature: string, statements: string, phase: MirPhase = "repr-selected"): readonly string[] {
  return body(
    functions(
      `struct Point { x: i32, y: i32 }
cap %host host
fn @f${signature} role=function {
${statements}
}
fn @effect() -> i32 role=function {
  eval rt host.log("x") : unit
  return 1i32
}
fn @id(_0: i32) -> i32 role=function {
  return read _0
}
fn @grow(_0: &mut i32) -> i32 role=function {
  _0 = add read _0, 1i32
  return read _0
}`.replaceAll("read ", phase === "owned" ? "copy " : "read "),
      phase,
    ),
  );
}

/** The body is as it was. */
function unchanged(signature: string, statements: string, phase: MirPhase = "repr-selected"): void {
  const lines = statements.trim().split("\n").map((line) => line.trim());
  expect(simplified(signature, statements, phase)).toEqual(lines);
}

describe("copy propagation", () => {
  test("a temporary for a place, for a constant and for a part of a place", () => {
    check(
      functions(`struct Point { x: i32, y: i32 }
// CHECK: fn @f
// CHECK-NEXT: let _1:sum: i32 = add read _0.x, read _0.y
// CHECK-NEXT: let _2:more: i32 = add read _1, 1i32
// CHECK-NEXT: return read _2
fn @f(_0:p: & Point) -> i32 role=function {
  let _1: i32 = read _0.x
  let _2: i32 = read _0.y
  let _3:sum: i32 = add read _1, read _2
  let _4: i32 = 1i32
  let _5:more: i32 = add read _3, read _4
  return read _5
}`),
      simplify,
    );
  });

  test("a chain of copies, and a copy with several uses in nested blocks", () => {
    const lines = simplified("(_0:c: bool, _1:x: i32) -> i32", `
  let _2: i32 = read _1
  let _3: i32 = read _2
  if read _0 {
    return read _3
  }
  let _4: i32 = call @id(read _3)
  return read _4`);
    // The call is between the first use and the last, and the read does not pass it.
    expect(lines).toEqual(["if read _0 {", "return read _1", "}", "let _2: i32 = call @id(read _1)", "return read _2"]);
  });

  test("a projection of a copied aggregate becomes one of its source", () => {
    expect(simplified("(_0:p: Point) -> i32", "  let _1: Point = read _0\n  return read _1.y")).toEqual(["return read _0.y"]);
  });

  test("an index, which has to stay a constant or a whole local", () => {
    const xs = "(_0:xs: & [i32], _1:i: i32, _2:p: & Point) -> i32";
    expect(simplified(xs, "  let _3: i32 = read _1\n  return read _0[read _3]")).toEqual(["return read _0[read _1]"]);
    expect(simplified(xs, "  let _3: i32 = 2i32\n  return read _0[read _3]")).toEqual(["return read _0[2i32]"]);
    unchanged(xs, "  let _3: i32 = read _2.x\n  return read _0[read _3]");
  });

  test("the result of an evaluation goes to the target of the next statement", () => {
    expect(
      simplified("(_0:xs: &mut [i32], _1:i: i32) -> unit", `
  let _2: i32 = call @effect()
  let mut _3:n: i32 = read _2
  let _4: i32 = add read _3, 1i32
  _3 = read _4
  let _5: i32 = mul read _3, 2i32
  _0[read _1] = read _5`),
    ).toEqual(["let mut _2:n: i32 = call @effect()", "_2 = add read _2, 1i32", "_0[read _1] = mul read _2, 2i32"]);
  });

  test("a named local and a local that is assigned again stay", () => {
    unchanged("(_0:x: i32) -> i32", "  let _1:y: i32 = read _0\n  return read _1");
    unchanged("(_0:x: i32) -> i32", "  let mut _1: i32 = read _0\n  _1 = add read _1, 1i32\n  return read _1");
  });

  test("a reference local is not a copy, and no reference to a copied value becomes one to its source", () => {
    unchanged("(_0:p: &mut Point) -> i32", "  let _1: &i32 = ref _0.x\n  return read _1");
    unchanged("(_0:p: &mut Point) -> i32", "  let _1: i32 = read _0.x\n  let _2: &i32 = ref _1\n  _0.x = 1i32\n  return read _2");
  });
});

describe("a read does not pass what changes its place", () => {
  test("a write to the place, above it or below it", () => {
    unchanged("(mut _0:x: i32) -> i32", "  let _1: i32 = read _0\n  _0 = 1i32\n  return read _1");
    unchanged("(_0:p: &mut Point) -> i32", "  let _1: i32 = read _0.x\n  _0 = make struct Point { x = 1i32, y = 2i32 }\n  return read _1");
    unchanged("(_0:p: &mut Point) -> i32", "  let _1: Point = read _0\n  _0.x = 1i32\n  return read _1.x");
  });

  test("but it passes a write to another field, element or local", () => {
    expect(simplified("(_0:p: &mut Point) -> i32", "  let _1: i32 = read _0.x\n  _0.y = 1i32\n  return read _1")).toEqual(["_0.y = 1i32", "return read _0.x"]);
    expect(simplified("(_0:t: &mut [i32; 3]) -> i32", "  let _1: i32 = read _0[0i32]\n  _0[1i32] = 1i32\n  return read _1")).toEqual(["_0[1i32] = 1i32", "return read _0[0i32]"]);
  });

  test("a write to the index", () => {
    unchanged("(_0:t: & [i32; 3], mut _1:i: i32) -> i32", "  let _2: i32 = read _0[read _1]\n  _1 = 0i32\n  return read _2");
  });

  test("a write to the local that selects a unit instance", () => {
    const text = (statements: string) => `mir phase=repr-selected dialect=solid
cap %row unit row
unit row {
  kind component
  storage arena
  cap %row
  cells age
  setup @setup
  dispose @dispose
}
cell age: i32 unit row kind plain
entry init=@init
fn @init() -> unit role=entry {}
fn @setup() -> unitref<row> role=unit-setup {
  trap unreachable
}
fn @dispose(_0: unitref<row>) -> unit role=unit-dispose {}
fn @f(mut _0: unitref<row>, _1: unitref<row>) -> i32 role=function {
${statements}
}`;
    const lines = ["let _2: i32 = read cap(%row).unit(read _0).cell(age)", "_0 = read _1", "return read _2"];
    expect(body(text(lines.join("\n")))).toEqual(lines);
  });

  test("a write in a nested block or in a later turn of a loop", () => {
    unchanged("(_0:c: bool, mut _1:x: i32) -> i32", "  let _2: i32 = read _1\n  if read _0 {\n    _1 = 1i32\n  }\n  return read _2");
    unchanged("(_0:n: i32, mut _1:x: i32) -> i32", "  let _2: i32 = read _1\n  for 'l0 _3: i32 in range(0i32, read _0) {\n    _1 = add read _1, read _2\n  }\n  return read _1");
  });

  test("a write in the branch the read would move into, or after the condition that is the read", () => {
    unchanged("(_0:c: bool, mut _1:x: i32) -> i32", "  let _2: i32 = read _1\n  if read _0 {\n    _1 = 1i32\n    return read _2\n  }\n  return 0i32");
    expect(simplified("(mut _0:c: bool) -> i32", "  let _1: bool = read _0\n  if read _1 {\n    _0 = false\n  }\n  return 0i32")).toEqual(["if read _0 {", "_0 = false", "}", "return 0i32"]);
  });

  test("a write through a reference that may name the place", () => {
    unchanged("(mut _0:p: Point) -> i32", "  let _1: &mut i32 = ref mut _0.x\n  let _2: i32 = read _0.x\n  _1 = 1i32\n  return read _2");
    unchanged("(_0:a: &mut i32, _1:b: &i32) -> i32", "  let _2: i32 = read _1\n  _0 = 1i32\n  return read _2");
    expect(simplified("(_0:a: &mut i32, _1:x: i32) -> i32", "  let _2: i32 = read _1\n  _0 = 1i32\n  return read _2")).toEqual(["_0 = 1i32", "return read _1"]);
  });

  test("a call, an operation with an effect, and a mut argument", () => {
    unchanged("(_0:x: i32) -> i32", "  let _1: i32 = read _0\n  eval call @effect()\n  return read _1");
    unchanged("(_0:x: i32) -> i32", '  let _1: i32 = read _0\n  eval rt host.log("x") : unit\n  return read _1');
    unchanged("(mut _0:x: i32) -> i32", "  let _1: i32 = read _0\n  let _2: i32 = call @grow(read _0)\n  let _3:sum: i32 = add read _1, read _2\n  return read _3");
  });

  test("module state is not read inside a call, which may take the state exclusively", () => {
    const state = (statements: string) =>
      body(moduleState("", `fn @f() -> i32 role=function {\n${statements}\n}\nfn @add(_0: i32) -> i32 role=function {\n  cell(count @ singleton<main>, raw) = read _0\n  return read _0\n}`));
    const call = ["let _0: i32 = read cell(count @ singleton<main>, raw)", "let _1:r: i32 = call @add(read _0)", "return read _1"];
    expect(state(call.join("\n"))).toEqual(call);
    const write = ["let _0: i32 = read cell(count @ singleton<main>, raw)", "cell(count @ singleton<main>, raw) = 1i32", "return read _0"];
    expect(state(write.join("\n"))).toEqual(write);
    expect(state("let _0: i32 = read cell(count @ singleton<main>, raw)\ncell(total @ singleton<other>, raw) = 1i32\nreturn read _0")).toEqual([
      "cell(total @ singleton<other>, raw) = 1i32",
      "return read cell(count @ singleton<main>, raw)",
    ]);
  });

  test("a tracked read records a dependency where it is, and is not removed", () => {
    const program = (statements: string) =>
      moduleState("cell on: i32 unit main kind signal(identity)", `fn @f() -> i32 role=function {\n${statements}\n}`, "built").replace("cells count, items", "cells count, items, on");
    const read = ["let _0: i32 = read cell(on @ singleton<main>)", "cell(count @ singleton<main>, raw) = 1i32", "return read _0"];
    expect(body(program(read.join("\n")))).toEqual(read);
    expect(body(program("let _0: i32 = read cell(on @ singleton<main>)\nreturn 1i32"))).toEqual(["eval read cell(on @ singleton<main>)", "return 1i32"]);
  });

  test("the index of a target does not pass the evaluation that changes it", () => {
    unchanged("(_0:xs: &mut [i32], mut _1:i: i32) -> unit", "  let _2: i32 = call @grow(read _1)\n  _0[read _1] = read _2");
    expect(simplified("(_0:xs: &mut [i32], _1:i: i32) -> unit", "  let _2: i32 = call @effect()\n  _0[read _1] = read _2")).toEqual(["_0[read _1] = call @effect()"]);
  });
});

describe("traps", () => {
  const xs = "(_0:xs: & [i32], _1:c: bool) -> i32";

  test("an unused read that can trap stays, one that cannot goes", () => {
    expect(simplified(xs, "  let _2: i32 = read _0[3i32]\n  return 0i32")).toEqual(["eval read _0[3i32]", "return 0i32"]);
    expect(simplified("(_0:t: & [i32; 3]) -> i32", "  let _1: i32 = read _0[2i32]\n  return 0i32")).toEqual(["return 0i32"]);
    expect(simplified("(_0:t: & [i32; 3]) -> i32", "  let _1: i32 = read _0[3i32]\n  return 0i32")).toEqual(["eval read _0[3i32]", "return 0i32"]);
    expect(simplified("(_0:o: &i32?) -> i32", "  let _1: i32 = read _0?\n  return 0i32")).toEqual(["eval read _0?", "return 0i32"]);
    unchanged(xs, "  let _2:x: &i32 = ref _0[3i32]\n  return 0i32");
  });

  test("a read that can trap does not move into a branch or past a statement that ends the function or traps", () => {
    unchanged(xs, "  let _2: i32 = read _0[3i32]\n  if read _1 {\n    return read _2\n  }\n  return 0i32");
    unchanged(xs, "  let _2: i32 = read _0[3i32]\n  if read _1 {\n    return 0i32\n  }\n  return read _2");
    unchanged("(_0:xs: & [i32], _1:o: &i32?) -> i32", "  let _2: i32 = read _0[3i32]\n  let _3:y: i32 = read _1?\n  let _4:sum: i32 = add read _2, read _3\n  return read _4");
  });

  test("it moves to its one use on the same path", () => {
    expect(simplified(xs, "  let _2: i32 = read _0[3i32]\n  let _3:y: i32 = add read _2, 1i32\n  return read _3")).toEqual(["let _2:y: i32 = add read _0[3i32], 1i32", "return read _2"]);
  });

  test("a trap ends its block", () => {
    expect(simplified(xs, "  if read _1 {\n    trap unreachable\n    return 1i32\n  }\n  return 0i32")).toEqual(["if read _1 {", "trap unreachable", "}", "return 0i32"]);
  });
});

describe("dead code", () => {
  test("unused locals, and what only they used", () => {
    expect(simplified("(_0:x: i32) -> i32", "  let _1:a: i32 = add read _0, 1i32\n  let _2:b: i32 = mul read _1, 2i32\n  let _3:s: str = rt text.format(read _2) : str\n  return read _0")).toEqual(["return read _0"]);
  });

  test("a local that is only written goes with its assignments; their effects stay", () => {
    expect(simplified("(_0:c: bool) -> i32", "  let mut _1:x: i32 = 0i32\n  if read _0 {\n    _1 = call @effect()\n  } else {\n    _1 = 2i32\n  }\n  return 1i32")).toEqual(["if read _0 {", "eval call @effect()", "} else {", "}", "return 1i32"]);
  });

  test("an assignment to a reference local is a write to what it names", () => {
    unchanged("(mut _0:x: i32) -> i32", "  let _1: &mut i32 = ref mut _0\n  _1 = 2i32\n  return read _0");
  });

  test("take and replace change their place", () => {
    expect(simplified("(_0:x: &mut i32) -> i32", "  let _1: i32 = take _0\n  let _2: i32 = replace _0 with 4i32\n  return 0i32")).toEqual(["eval take _0", "eval replace _0 with 4i32", "return 0i32"]);
  });

  test("the result of a comparator is not dead", () => {
    unchanged("(_0:xs: &mut [i32]) -> unit", "  sortBy _0 (_1:a: &i32, _2:b: &i32) -> _3:r: i32 {\n    _3 = sub read _1, read _2\n  }");
  });

  test("a deleted read can end the use of a capability", () => {
    const parsed = parse(moduleState("", "fn @f() -> i32 role=function {\n  let _0: i32 = read cell(count @ singleton<main>, raw)\n  return 1i32\n}"));
    simplify(parsed.program, { types: parsed.types });
    expectValid(parsed);
    expect(capsByFn(parsed.program)["f"]).toEqual([]);
  });
});

describe("control flow", () => {
  test("statements after return, break and continue", () => {
    expect(
      simplified("(_0:c: bool) -> i32", `
  loop 'l0 {
    if read _0 {
      continue 'l0
      eval call @effect()
    } else {
      break 'l0
      eval call @effect()
    }
    eval call @effect()
  }
  return 1i32
  eval call @effect()
  return 2i32`),
    ).toEqual(["loop 'l0 {", "if read _0 {", "continue 'l0", "} else {", "break 'l0", "}", "}", "return 1i32"]);
  });

  test("statements after an if, a match and a loop that do not end", () => {
    expect(simplified("(_0:c: bool) -> i32", "  if read _0 {\n    return 1i32\n  } else {\n    return 2i32\n  }\n  return 3i32")).not.toContain("return 3i32");
    expect(simplified("(_0:c: bool) -> i32", "  match _0 exhaustive {\n    const true => {\n      return 1i32\n    }\n    const false => {\n      return 2i32\n    }\n  }\n  return 3i32")).not.toContain("return 3i32");
    unchanged("(_0:c: bool) -> i32", "  match _0 {\n    const true => {\n      return 1i32\n    }\n    const false => {\n      return 2i32\n    }\n  }\n  return 3i32");
    expect(simplified("() -> i32", "  loop 'l0 {\n    eval call @effect()\n  }\n  return 3i32")).toEqual(["loop 'l0 {", "eval call @effect()", "}"]);
  });

  test("a block without a break is its statements; one with a break stays", () => {
    expect(simplified("() -> i32", "  block {\n    eval call @effect()\n    block 'l0 {\n      let _0:x: i32 = call @effect()\n      return read _0\n    }\n  }\n  return 0i32")).toEqual(["eval call @effect()", "let _0:x: i32 = call @effect()", "return read _0"]);
    unchanged("(_0:c: bool) -> i32", "  block 'l0 {\n    if read _0 {\n      break 'l0\n    }\n    eval call @effect()\n  }\n  return 0i32");
  });

  test("an if on a constant, after the constant is known", () => {
    expect(simplified("() -> i32", "  let _0: bool = lt 1i32, 2i32\n  let _1: bool = not read _0\n  if read _1 {\n    let _2:x: i32 = call @effect()\n    return read _2\n  } else {\n    return 5i32\n  }")).toEqual(["return 5i32"]);
    expect(simplified("() -> i32", "  if false {\n    eval call @effect()\n  }\n  return 0i32")).toEqual(["return 0i32"]);
  });
});

describe("constant folding", () => {
  const folded = (type: string, value: string) => simplified(`() -> ${type}`, `  let _0: ${type} = ${value}\n  return read _0`);

  test.each([
    ["i32", "add 2147483647i32, 1i32", "-2147483648i32"],
    ["i32", "mul 65536i32, 65537i32", "65536i32"],
    ["i32", "neg -2147483648i32", "-2147483648i32"],
    ["u8", "sub 0u8, 1u8", "255u8"],
    ["i8", "add 100i8, 100i8", "-56i8"],
    ["u8", "bitNot 1u8", "254u8"],
    ["i64", "mul 4611686018427387904i64, 2i64", "-9223372036854775808i64"],
    ["i32", "shl 1i32, 33i32", "2i32"],
    ["i32", "shl 1i32, -1i32", "-2147483648i32"],
    ["i32", "shr -8i32, 1i32", "-4i32"],
    ["u32", "ushr 4294967295u32, 28u32", "15u32"],
    ["u32", "shr 4294967295u32, 1u32", "2147483647u32"],
    ["i32", "ushr -1i32, 1i32", "2147483647i32"],
    ["i32", "ushr -1i32, 0i32", "-1i32"],
    ["i16", "bitXor -1i16, 255i16", "-256i16"],
    ["usize", "add 2usize, 3usize", "5usize"],
    ["f64", "div 1.0f64, 0.0f64", "inf:f64"],
    ["f64", "rem -7.5f64, 2.0f64", "-1.5f64"],
    ["f64", "add 0.1f64, 0.2f64", "0.30000000000000004f64"],
    ["f32", "add 0.1f32, 0.2f32", `${Math.fround(Math.fround(0.1) + Math.fround(0.2))}f32`],
    ["f32", "mul 16777217.0f32, 1.0f32", "16777216.0f32"],
    ["bool", "eq nan:f64, nan:f64", "false"],
    ["bool", "eq -0.0f64, 0.0f64", "true"],
    ["bool", "eq 0.1f32, 0.10000000149011612f32", "true"],
    ["bool", "lt -1i32, 0i32", "true"],
    ["bool", "ge 4294967295u32, 1u32", "true"],
    ["u8", "cast<u8>(-1i32)", "255u8"],
    ["i32", "cast<i32>(4294967295u32)", "-1i32"],
    ["i32", "cast<i32>(-3.9f64)", "-3i32"],
    ["i32", "cast<i32>(1e300f64)", "2147483647i32"],
    ["u8", "cast<u8>(-5.0f64)", "0u8"],
    ["i32", "cast<i32>(nan:f64)", "0i32"],
    ["f32", "cast<f32>(16777217i32)", "16777216.0f32"],
    ["f64", "cast<f64>(0.1f32)", `${Math.fround(0.1)}f64`],
    ["f64", "cast<f64>(9007199254740993i64)", "9007199254740992.0f64"],
  ])("%s: %s", (type, value, result) => {
    expect(folded(type, value)).toEqual([`return ${result}`]);
  });

  test.each([
    ["usize", "sub 0usize, 1usize"],
    ["usize", "bitNot 1usize"],
    ["usize", "mul 65536usize, 65536usize"],
    ["usize", "shl 1usize, 40usize"],
    ["usize", "cast<usize>(-1i32)"],
    ["f32", "cast<f32>(9007199791611905i64)"],
    ["i32", "rt num.idiv(1i32, 0i32) : i32"],
    ["i32", "rt num.imod(7i32, 2i32) : i32"],
  ])("not folded, %s: %s", (type, value) => {
    unchanged(`() -> ${type}`, `  let _0: ${type} = ${value}\n  return read _0`);
  });

  test("enums: equality and the value of a variant, but no order", () => {
    const text = (type: string, value: string) => body(functions(`enum Mode { off = 0, on = 7 }\nenum Side { left = "l", right = "r" }\nfn @f() -> ${type} role=function {\n  let _0: ${type} = ${value}\n  return read _0\n}`));
    expect(text("bool", "eq Side::left, Side::left")).toEqual(["return true"]);
    expect(text("i32", "cast<i32>(Mode::on)")).toEqual(["return 7i32"]);
    expect(text("bool", "lt Mode::off, Mode::on")).toHaveLength(2);
  });

  test("a folded result feeds the next operation", () => {
    expect(folded("i32", "add 1i32, 2i32\n  let _1: i32 = mul read _0, 5i32\n  let _2: i32 = sub read _1, 1i32\n  if true {\n    return read _2\n  }")[0]).toBe("return 14i32");
  });
});

/** The functions in the phase "owned", with `f` exported: without a caller it goes. */
function ownedFunctions(text: string): string {
  return functions(text, "owned").replace("\nentry ", "\nexport fn f = @f\nentry ");
}

describe("the phase owned", () => {
  test("modes are preserved: a move is forwarded as a move, a copy as a copy or a borrow", () => {
    check(
      ownedFunctions(
        `struct User { name: str, age: i32 }
fn @own(_0: str) -> unit role=function {}
fn @age(_0: &i32) -> unit role=function {}
// CHECK: fn @f
// CHECK-NEXT: eval call @age(&_0.age)
// CHECK-NEXT: let _1:n: i32 = copy _0.age
// CHECK-NEXT: eval call @own(move _0.name)
// CHECK-NEXT: return copy _1
fn @f(_0:user: User) -> i32 role=function {
  let _1: i32 = copy _0.age
  eval call @age(&_1)
  let _2: i32 = copy _0.age
  let _3:n: i32 = copy _2
  let _4: str = move _0.name
  eval call @own(move _4)
  return copy _3
}`,
      ),
      simplify,
    );
  });

  test("a temporary that is borrowed or cloned after a move stays", () => {
    const owned = (statements: string) =>
      body(ownedFunctions(`fn @own(_0: str) -> unit role=function {}\nfn @look(_0: & str) -> unit role=function {}\nfn @f(mut _0:s: str) -> unit role=function {\n${statements}\n}`));
    const borrowed = ["let _1: str = move _0", "eval call @look(&_1)", "eval call @own(move _1)"];
    expect(owned(borrowed.join("\n"))).toEqual(borrowed);
    const replaced = ["let _1: str = move _0", '_0 = "new"', "eval call @own(move _1)", "eval call @own(move _0)"];
    expect(owned(replaced.join("\n"))).toEqual(replaced);
    expect(owned('let _1: str = "a"\neval call @own(move _1)')).toEqual(['eval call @own("a")']);
  });

  test("a copy is not read in a statement that moves or borrows its source", () => {
    const owned = (signature: string, statements: readonly string[]) =>
      expect(body(ownedFunctions(`struct User { name: str, age: i32 }\nfn @use(_0: User, _1: i32) -> unit role=function {}\nfn @set(_0: &mut User, _1: i32) -> unit role=function {}\nfn @f${signature} role=function {\n${statements.join("\n")}\n}`))).toEqual(statements);
    owned("(_0:user: User) -> unit", ["let _1: i32 = copy _0.age", "eval call @use(move _0, copy _1)"]);
    owned("(_0:user: &mut User) -> unit", ["let _1: i32 = copy _0.age", "eval call @set(&mut _0, copy _1)"]);
  });

  test("a copy takes the value when the code that needed it afterwards is gone", () => {
    const owned = (statements: readonly string[]) => body(ownedFunctions(`fn @own(_0: str) -> unit role=function {}\nfn @f(_0:s: str) -> str role=function {\n${statements.join("\n")}\n}`));
    expect(owned(["let _1: str = clone[live-after-consume](&_0)", "let _2: str = move _0", "return move _1"])).toEqual(["return move _0"]);
    expect(owned(["let _1: str = clone[live-after-consume](&_0)", "eval call @own(move _1)", "if false {", "eval call @own(move _0)", "}", 'return ""'])).toEqual(["eval call @own(move _0)", 'return ""']);
  });

  test("a copy that is still needed stays", () => {
    const needed = ["let _1:copy: str = clone[live-after-consume](&_0)", "eval call @own(move _1)", "return move _0"];
    expect(body(ownedFunctions(`fn @own(_0: str) -> unit role=function {}\nfn @f(_0:s: str) -> str role=function {\n${needed.join("\n")}\n}`))).toEqual(needed);
  });

  test("a copy stays when an unwrap makes a reference into it, for the source may be written while that is in use", () => {
    const statements = ["let _1: i32? = copy _0", "unwrap some (_2: &i32) = _1 else trap assert-present", "_0 = none:i32?", "return copy _2"];
    expect(body(ownedFunctions(`fn @f(mut _0:n: i32?) -> i32 role=function {\n${statements.join("\n")}\n}`))).toEqual(statements);
  });

  test("a read through an exclusive reference stays before another use of what it borrows", () => {
    const owned = (statements: readonly string[]) =>
      expect(body(ownedFunctions(`struct User { name: str, age: i32 }\nfn @set(_0: &mut User, _1: i32) -> unit role=function {}\nfn @f(mut _0:user: User) -> i32 role=function {\n${statements.join("\n")}\n}`))).toEqual(statements);
    owned(["let _1:me: &mut User = ref mut _0", "let _2:age: i32 = copy _1.age", "_0.age = 3i32", "return copy _2"]);
    owned(["let _1:me: &mut User = ref mut _0", "let _2:age: &i32 = ref _1.age", "let _3:n: i32 = copy _2", "eval call @set(&mut _0, 1i32)", "return copy _3"]);
  });

  test("a reference that each path binds goes when nothing uses it, and stays when something does", () => {
    const owned = (...rest: readonly string[]) =>
      body(ownedFunctions(`fn @look(_0: &str) -> unit role=function {}\nfn @f(_0:a: str, _1:c: bool) -> unit role=function {\n${rest.join("\n")}\n}`));
    const bound = ['let _2:b: str = "b"', "let _3:r: &str", "if copy _1 {", "_3 = ref _0", "} else {", "_3 = ref _2", "}"];
    expect(owned(...bound, "return")).toEqual(["if copy _1 {", "} else {", "}", "return"]);
    expect(owned(...bound, "eval call @look(&_3)")).toEqual([...bound, "eval call @look(&_3)"]);
  });

  test("a path that is never taken takes its binding with it", () => {
    expect(
      body(ownedFunctions(`fn @look(_0: &str) -> unit role=function {}\nfn @f(_0:a: str) -> unit role=function {\nlet _1: &str\nif true {\n_1 = ref _0\n} else {\ntrap unreachable\n}\neval call @look(&_1)\n}`)),
    ).toEqual(["let _1: &str", "_1 = ref _0", "eval call @look(&_1)"]);
  });

  test("the locals of arms and unwraps are renumbered with the rest", () => {
    check(
      ownedFunctions(
        `// CHECK: fn @f(_0:o: &i32?) -> i32
// CHECK-NEXT: match _0 exhaustive {
// CHECK-NEXT: some (_1:v: &i32) => {
// CHECK-NEXT: return copy _1
// CHECK-NEXT: }
// CHECK-NEXT: none => {
// CHECK-NEXT: unwrap some (_2:w: &i32) = _0 else trap assert-present
// CHECK-NEXT: for 'l0 _3:i: i32 in range(0i32, copy _2) {
fn @f(_0:o: &i32?) -> i32 role=function {
  let _1:unused: i32 = 1i32
  match _0 exhaustive {
    some (_2:v: &i32) => {
      let _3: i32 = copy _2
      return copy _3
    }
    none => {
      unwrap some (_4:w: &i32) = _0 else trap assert-present
      for 'l0 _5:i: i32 in range(0i32, copy _4) {
        eval call @f(&_0)
      }
      return 0i32
    }
  }
}`,
      ),
      simplify,
    );
  });
});

describe("every sample", () => {
  test.each(SAMPLES.map(({ name, build }) => [name, build] as const))("%s stays valid, and a second run changes nothing", (_, build) => {
    const sample = build();
    const { phase, fns, exports } = sample.program;
    // Without a caller a function of the phase "owned" goes.
    if (phase === "owned") for (const { id, name, role } of fns) if (role === "function") exports.push({ kind: "fn", name: `test.${name}`, fn: id });
    simplify(sample.program, { types: sample.types });
    expectValid(sample);
    const once = printProgram(sample.program, sample.types);
    simplify(sample.program, { types: sample.types });
    expect(printProgram(sample.program, sample.types)).toBe(once);
  });
});
