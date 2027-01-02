// The rule of simplify-fuse.ts: where a test of an option is decided by the statement that
// built the option, and where it stays. Each program runs before and after.

import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { Interpreter, MirTrap } from "../../../microts/compiler/mir/interp.ts";
import { printFn } from "../../../microts/compiler/mir/print.ts";
import { simplify } from "../../../microts/compiler/passes/simplify.ts";
import { expectValid, functions, parse, type Parsed } from "./kit.ts";

const ARGUMENTS = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 1], [1, 2], [5, 2], [2, 5], [3, 3]] as const;

function observe({ program, types }: Parsed): readonly string[] {
  return ARGUMENTS.flatMap((args) => {
    const seen: string[] = [];
    const interpreter = new Interpreter(program, types, { log: (text) => void seen.push(text), random: () => 0, now: () => 0 }, { stepLimit: 100_000 });
    try {
      interpreter.init();
      seen.push(`= ${interpreter.text(interpreter.callExport("f", args))}`);
    } catch (e) {
      if (!(e instanceof MirTrap)) throw e;
      seen.push(`trap ${e.reason}`);
    }
    return seen;
  });
}

/** The body of `f(_0: i32, _1: i32) -> i32` after the pass. */
function simplified(body: string): string {
  const text = functions(
    `cap %host host
export fn f = @f
fn @f(_0: i32, _1: i32) -> i32 role=function {
${numbered(body)}
}
fn @noted(_0: i32) -> i32 role=function {
  let _1: str = rt text.format(read _0) : str
  eval rt host.log(read _1) : unit
  return read _0
}`,
    "repr-selected",
  );
  const parsed = parse(text);
  computeEffects(parsed.program);
  expectValid(parsed);
  const before = observe(parsed);
  simplify(parsed.program, { types: parsed.types });
  expectValid(parsed);
  const fn = [...parsed.program.fns].find(({ name }) => name === "f");
  if (fn === undefined) throw new Error("the program has no function f");
  const printed = printFn(fn, parsed.program, parsed.types);
  expect(observe(parsed), `${text}\n\nafter:\n${printed}`).toEqual([...before]);
  return printed;
}

const BUILD = `  let _2: bool = lt read _0, read _1
  let _3: i32?
  if read _2 {
    let _4: i32 = call @noted(read _0)
    _3 = make some i32? { read _4 }
  } else {
    _3 = none:i32?
  }`;
const arms = (some: string, none: string) => `  match _3 exhaustive {
    some => {
${some}
    }
    none => {
${none}
    }
  }`;
const TEST = `  let _5: i32\n${arms("_5 = add read _3?, 1i32", "_5 = 7i32")}\n  return read _5`;

describe("the arm runs where the option would have been built", () => {
  test("the payload is a local, and no option is left", () => {
    expect(simplified(`${BUILD}\n${TEST}`).split("\n").slice(1, -1).map((line) => line.trim())).toEqual([
      "let _2: bool = lt read _0, read _1",
      "let _3: i32",
      "if read _2 {",
      "let _4: i32 = call @noted(read _0)",
      "_3 = add read _4, 1i32",
      "} else {",
      "_3 = 7i32",
      "}",
      "return read _3",
    ]);
  });

  test.each([
    ["a path that ends the function", `${BUILD.replace("_3 = none:i32?", "return 9i32")}\n${TEST}`],
    ["a path that stops the program", `${BUILD.replace("_3 = none:i32?", "trap unreachable")}\n${TEST}`],
    ["the option passes through a second local", `  let _2: bool = lt read _0, read _1
  let _3: i32?
  if read _2 {
    let _6: bool = lt read _0, 1i32
    let _4: i32?
    if read _6 {
      _4 = make some i32? { read _1 }
    } else {
      _4 = none:i32?
    }
    _3 = read _4
  } else {
    _3 = none:i32?
  }
${TEST}`],
    ["the statement before is the store, and others follow the test", `  let _3: i32?\n  _3 = make some i32? { read _1 }\n  let _5: i32\n${arms("_5 = add read _3?, 1i32", "_5 = 7i32")}\n  let _6: i32 = call @noted(read _5)\n  let _4: i32 = call @noted(3i32)\n  let _2: i32 = add read _6, read _4\n  return read _2`],
    ["the option is declared with its value", `  let _3: i32? = make some i32? { read _1 }\n  let _5: i32\n${arms("_5 = add read _3?, 1i32", "_5 = 7i32")}\n  let _4: i32 = call @noted(read _5)\n  let _2: i32 = add read _4, read _5\n  return read _2`],
    ["each arm is longer, and one path comes to it", `${BUILD}\n  let _5: i32\n${arms("let _6: i32 = call @noted(read _3?)\n_5 = call @noted(read _6)", "let _7: i32 = call @noted(1i32)\n_5 = call @noted(read _7)")}\n  return read _5`],
  ])("%s", (_, body) => {
    expect(simplified(body)).not.toContain("match");
  });
});

describe("the test stays", () => {
  test.each([
    ["a statement in between", `${BUILD}\n  let _6: i32 = call @noted(4i32)\n${TEST}`],
    ["the option is used after it", `${BUILD}\n${TEST.replace("return read _5", "let _6: i32? = read _3\n  let _7: i32\n  match _6 exhaustive {\n    some => {\n_7 = read _6?\n}\n    none => {\n_7 = read _5\n}\n  }\n  return read _7")}`],
    ["the arm uses the whole option", `${BUILD}\n  let _5: i32?\n${arms("_5 = read _3", "_5 = make some i32? { read _1 }")}\n  let _6: i32 = call @noted(read _5?)\n  return read _6`],
    ["a path keeps the option of an earlier store", `  let _2: bool = lt read _0, read _1\n  let mut _3: i32? = make some i32? { read _1 }\n  if read _2 {\n    _3 = none:i32?\n  } else {\n  }\n${TEST}`],
    ["the store is not the last statement of its path", `${BUILD.replace("_3 = none:i32?", "_3 = none:i32?\n    eval call @noted(8i32)")}\n${TEST}`],
    ["two paths come to an arm that declares a local", `${BUILD.replace("_3 = none:i32?", "_3 = make some i32? { 3i32 }")}\n  let _5: i32\n${arms("let _6: i32 = call @noted(read _3?)\nlet _7: i32 = call @noted(read _6)\n_5 = add read _6, read _7", "_5 = 7i32")}\n  return read _5`],
  ])("%s", (_, body) => {
    expect(simplified(body)).toContain("match");
  });
});

/** A random statement that gives `_2` a value on each of its paths. */
class Builder {
  next = 3;
  private seed: number;
  constructor(seed: number) {
    this.seed = seed;
  }
  below(n: number): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) & 0x7fffffff;
    return (this.seed >>> 8) % n;
  }
  local(): string {
    return `_${this.next++}`;
  }
  number(): string {
    return ["read _0", "read _1", `${this.below(5)}i32`][this.below(3)] ?? "0i32";
  }
  store(option: string, depth: number): string {
    switch (this.below(depth > 0 ? 8 : 4)) {
      case 0:
        return `${option} = none:i32?`;
      case 1: {
        const value = this.local();
        return `let ${value}: i32 = call @noted(${this.number()})\n${option} = make some i32? { read ${value} }`;
      }
      case 2:
        return `${option} = make some i32? { ${this.number()} }`;
      case 3:
        return this.below(3) === 0 ? "return 99i32" : `eval call @noted(${this.number()})\n${option} = none:i32?`;
      case 4: {
        const inner = this.local();
        return `let ${inner}: i32?\n${this.store(inner, depth - 1)}\n${option} = read ${inner}`;
      }
      case 5: {
        const inner = this.local();
        const tested = `let ${inner}: i32?\n${this.store(inner, depth - 1)}`;
        return `${tested}\nmatch ${inner} exhaustive {\nsome => {\n${this.store(option, depth - 1)}\n}\nnone => {\n${this.store(option, depth - 1)}\n}\n}`;
      }
      default: {
        const test = this.local();
        return `let ${test}: bool = lt ${this.number()}, ${this.number()}\nif read ${test} {\n${this.store(option, depth - 1)}\n} else {\n${this.store(option, depth - 1)}\n}`;
      }
    }
  }
}

test("random programs", () => {
  let decided = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const builder = new Builder(seed);
    const store = builder.store("_2", 3);
    const [result, step] = [builder.local(), builder.local()];
    const some = builder.below(2) === 0 ? `${result} = add read _2?, 1i32` : `let ${step}: i32 = call @noted(read _2?)\n${result} = add read ${step}, read _2?`;
    const body = `let _2: i32?\n${store}\nlet ${result}: i32\nmatch _2 exhaustive {\nsome => {\n${some}\n}\nnone => {\n${result} = 7i32\n}\n}\n${some.startsWith("let") ? "" : `let ${step}: i32 = call @noted(read ${result})\n`}return read ${result}`;
    // A program that returns on every path has no value to test.
    if (!body.includes("none:") && !body.includes("make some")) continue;
    if (!simplified(body).includes("match")) decided++;
  }
  expect(decided).toBeGreaterThan(200);
});

/** The locals in the order of their declarations, which is that of the text. */
function numbered(body: string): string {
  const numbers = new Map([["_0", "_0"], ["_1", "_1"]]);
  return body.replace(/\b_\d+\b/g, (local) => {
    const known = numbers.get(local) ?? `_${numbers.size}`;
    numbers.set(local, known);
    return known;
  });
}
