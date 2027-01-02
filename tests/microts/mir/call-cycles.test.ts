import { expect, test } from "bun:test";
import { recursiveFns } from "../../../microts/compiler/mir/call-cycles.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";

/** The names of the functions of a program that can recurse. */
function recursive(fns: string, types = ""): readonly string[] {
  const parsed = parseMir(`mir phase=owned dialect=solid\n${types}\nentry init=@init\nfn @init() -> unit role=entry {}\n${fns}`);
  if ("errors" in parsed) throw new Error(parsed.errors.map(formatParseError).join("\n"));
  const { program, types: interner } = parsed;
  expect(verifyMir(program, interner)).toEqual([]);
  return [...recursiveFns(program)].map((id) => program.fns.get(id).name).sort();
}

const calls = (name: string, ...callees: readonly string[]): string => `fn @${name}(_0:n: i32) -> i32 role=function {
  let mut _1: i32 = copy _0
  let _2: bool = gt copy _0, 0i32
  if copy _2 {
${callees.map((callee) => `    _1 = call @${callee}(copy _1)`).join("\n")}
  }
  return copy _1
}
`;

test("a function that calls itself", () => {
  expect(recursive(calls("f", "f"))).toEqual(["f"]);
});

test("functions that call each other, without those before and behind the cycle", () => {
  expect(recursive(calls("before", "a") + calls("a", "b", "leaf") + calls("b", "c") + calls("c", "a") + calls("leaf"))).toEqual(["a", "b", "c"]);
});

test("a function that is called twice does not recurse", () => {
  expect(recursive(calls("f", "g", "h") + calls("g", "h") + calls("h"))).toEqual([]);
});

test("the call of a function value is a call of each function it can be", () => {
  const types = "sum Step closure-set { again, stop }";
  const dispatch = `fn @step(_0:f: Step, _1:n: i32) -> i32 role=dispatch {
  match _0 exhaustive {
    variant again => {
      let _2: i32 = call @run(copy _1)
      return copy _2
    }
    variant stop => {
      let _3: i32 = call @leaf(copy _1)
      return copy _3
    }
  }
}
fn @run(_0:n: i32) -> i32 role=function {
  let _1: Step = make sum Step::again {}
  let _2: i32 = call @step(move _1, copy _0)
  return copy _2
}
`;
  expect(recursive(dispatch + calls("leaf"), types)).toEqual(["run", "step"]);
});

test("the comparison of a sort belongs to the function with the sort", () => {
  const sorted = (name: string, callee: string) => `fn @${name}(_0:n: i32) -> i32 role=function {
  let mut _1: [i32] = array<i32>[copy _0, 1i32]
  sortBy _1 (_2:a: &i32, _3:b: &i32) -> _4:order: i32 {
    _4 = call @${callee}(copy _2)
  }
  return copy _0
}
`;
  expect(recursive(sorted("outer", "leaf") + sorted("again", "again") + calls("leaf"))).toEqual(["again"]);
});
