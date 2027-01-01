import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { capsByFn, expectValid, functions, moduleState, parse } from "./kit.ts";
import { SAMPLES } from "../mir/samples.ts";

function effectsOf(text: string) {
  const parsed = parse(text);
  expectValid(parsed, { capabilities: false });
  computeEffects(parsed.program);
  expectValid(parsed);
  return capsByFn(parsed.program);
}

describe("computeEffects", () => {
  test("a function without state needs nothing, whatever its list held before", () => {
    const caps = effectsOf(moduleState("", `fn @pure(_0: i32) -> i32 role=function caps=[%main exclusive] {
  return read _0
}`));
    expect(caps["pure"]).toEqual([]);
  });

  test("a read is shared, a write, a write below a cell and a mut operand are exclusive", () => {
    const caps = effectsOf(moduleState("", `
fn @read() -> i32 role=function {
  return read cell(count @ singleton<main>, raw)
}
fn @write() -> unit role=function {
  cell(count @ singleton<main>, raw) = 1i32
}
fn @element() -> unit role=function {
  cell(items @ singleton<main>, raw)[0i32] = 1i32
}
fn @push() -> unit role=function {
  eval rt seq.push(read cell(items @ singleton<main>, raw), 1i32) : unit
}
fn @length() -> i32 role=function {
  let _0: i32 = rt seq.length(read cell(items @ singleton<main>, raw)) : i32
  return read _0
}
fn @both() -> unit role=function {
  cell(count @ singleton<main>, raw) = read cell(total @ singleton<other>, raw)
}
fn @readAndWrite() -> i32 role=function {
  let _0: i32 = read cell(count @ singleton<main>, raw)
  cell(count @ singleton<main>, raw) = 0i32
  return read _0
}`));
    expect(caps).toMatchObject({
      read: ["main shared"],
      write: ["main exclusive"],
      element: ["main exclusive"],
      push: ["main exclusive"],
      length: ["main shared"],
      both: ["main exclusive", "other shared"],
      readAndWrite: ["main exclusive"],
    });
  });

  test("references and mut parameters: the function that makes the reference needs the storage", () => {
    const caps = effectsOf(moduleState("", `
fn @fill(_0: &mut [i32]) -> unit role=function {
  eval rt seq.push(read _0, 1i32) : unit
}
fn @look(_0: & [i32]) -> i32 role=function {
  return read _0[0i32]
}
fn @fillState() -> unit role=function {
  eval call @fill(read cell(items @ singleton<main>, raw))
}
fn @lookState() -> i32 role=function {
  let _0: i32 = call @look(read cell(items @ singleton<main>, raw))
  return read _0
}
fn @byReference() -> unit role=function {
  let _0: &mut [i32] = ref mut cell(items @ singleton<main>, raw)
  eval call @fill(read _0)
}
fn @loop() -> unit role=function {
  for 'l0 _0: &mut i32 in each read cell(items @ singleton<main>, raw) {
    _0 = 0i32
  }
}`));
    expect(caps).toMatchObject({
      fill: [],
      look: [],
      fillState: ["main exclusive"],
      lookState: ["main shared"],
      byReference: ["main exclusive"],
      loop: ["main exclusive"],
    });
  });

  test("a call chain that reaches a host operation, with the callee declared last", () => {
    const caps = effectsOf(moduleState("cap %host host", `
fn @outer() -> unit role=function {
  eval call @middle()
  let _0: i32 = read cell(total @ singleton<other>, raw)
}
fn @middle() -> unit role=function {
  if true {
    loop 'l0 {
      eval call @inner()
      break 'l0
    }
  }
}
fn @inner() -> unit role=function {
  eval rt host.log("x") : unit
}
fn @clock() -> f64 role=function {
  let _0: f64 = rt host.now() : f64
  return read _0
}
fn @clockAndLog() -> f64 role=function {
  let _0: f64 = call @clock()
  eval call @inner()
  return read _0
}`));
    expect(caps).toMatchObject({
      outer: ["host exclusive", "other shared"],
      middle: ["host exclusive"],
      inner: ["host exclusive"],
      clock: ["host shared"],
      clockAndLog: ["host exclusive"],
    });
  });

  test("recursion, mutual recursion, and a caller of the cycle", () => {
    const caps = effectsOf(moduleState("cap %host host", `
fn @self(_0: i32) -> unit role=function {
  eval call @self(read _0)
  cell(count @ singleton<main>, raw) = read _0
}
fn @even(_0: i32) -> i32 role=function {
  let _1: i32 = call @odd(read _0)
  return read cell(count @ singleton<main>, raw)
}
fn @odd(_0: i32) -> i32 role=function {
  let _1: i32 = call @third(read _0)
  cell(total @ singleton<other>, raw) = read _1
  return read _1
}
fn @third(_0: i32) -> i32 role=function {
  eval call @leaf()
  let _1: i32 = call @even(read _0)
  return read _1
}
fn @leaf() -> unit role=function {
  eval rt host.log("x") : unit
}
fn @caller() -> unit role=function {
  eval call @even(1i32)
}
fn @endless() -> unit role=function {
  eval call @endless()
}`));
    const cycle = ["host exclusive", "main shared", "other exclusive"];
    expect(caps).toMatchObject({ self: ["main exclusive"], even: cycle, odd: cycle, third: cycle, caller: cycle, leaf: ["host exclusive"], endless: [] });
  });

  test("an extern function and its callers need the capability of its module exclusively", () => {
    const caps = effectsOf(functions(`
cap %audio extern 3
extern Audio module 3 cap %audio { @play }
fn @play(_0: i32) -> unit role=extern
fn @start() -> unit role=function {
  eval call @play(1i32)
}`));
    expect(caps).toMatchObject({ play: ["audio exclusive"], start: ["audio exclusive"] });
  });

  test("an operation whose capability the program lacks is a defect of the lowering", () => {
    const { program } = parse(functions(`fn @log() -> unit role=function {
  eval rt host.log("x") : unit
}`));
    expect(() => computeEffects(program)).toThrow('"host.log" needs a capability the program does not have');
  });

  test.each(SAMPLES.map(({ name, build }) => [name, build] as const))("the verifier accepts the lists of the sample %s, and a second run changes nothing", (_, build) => {
    const sample = build();
    computeEffects(sample.program);
    expectValid(sample);
    const first = capsByFn(sample.program);
    computeEffects(sample.program);
    expect(capsByFn(sample.program)).toEqual(first);
  });
});
