import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import type { MirPhase } from "../../../microts/compiler/mir/nodes.ts";
import { lowerReactive } from "../../../microts/compiler/passes/lower-reactive.ts";
import { lowerTasks } from "../../../microts/compiler/passes/lower-tasks.ts";
import { lowerView } from "../../../microts/compiler/passes/lower-view.ts";
import { selectRepr } from "../../../microts/compiler/passes/repr.ts";
import { capsByFn, check, expectValid, functions, moduleState, parse, type Pass, rejection } from "./kit.ts";

const PASSES: { readonly name: string; readonly pass: Pass; readonly from: MirPhase; readonly to: MirPhase }[] = [
  { name: "lower-tasks", pass: lowerTasks, from: "built", to: "tasks-lowered" },
  { name: "lower-view", pass: lowerView, from: "tasks-lowered", to: "view-lowered" },
  { name: "lower-reactive", pass: lowerReactive, from: "view-lowered", to: "reactive-lowered" },
  { name: "repr", pass: selectRepr, from: "reactive-lowered", to: "repr-selected" },
];

/** A unit `main` with the given members; `tables` declares them. */
function unit(phase: MirPhase, members: string, tables: string, fns = ""): string {
  return `mir phase=${phase} dialect=solid
cap %main unit main
cap %sched sched
unit main {
  kind module
  storage singleton
  cap %main
${members}
  setup @setup
  dispose @dispose
}
${tables}
entry init=@init
fn @init() -> unit role=entry {}
fn @setup() -> unitref<main> role=unit-setup {
  return singleton<main>
}
fn @dispose(_0: unitref<main>) -> unit role=unit-dispose {}
${fns}`;
}

describe("the phases", () => {
  test.each(PASSES)("$name advances $from to $to and leaves the bodies", ({ pass, from, to }) => {
    const { program } = check(
      functions(
        `// CHECK: mir phase=${to}
// CHECK: fn @twice(_0:n: i32) -> i32
// CHECK-NEXT: let _1: i32 = mul read _0, 2i32
// CHECK-NEXT: return read _1
fn @twice(_0:n: i32) -> i32 role=function {
  let _1: i32 = mul read _0, 2i32
  return read _1
}`,
        from,
      ),
      pass,
    );
    expect(program.phase).toBe(to);
  });

  test.each(PASSES)("$name rejects every other phase", ({ name, pass, from }) => {
    for (const phase of ["built", "tasks-lowered", "view-lowered", "reactive-lowered", "repr-selected", "owned"] as const) {
      if (phase !== from) expect(rejection(functions("", phase), pass)).toBe(`the pass runs on the phase ${from}, not ${phase}`);
    }
  });
});

describe("lower-tasks", () => {
  test("rejects a task, an async function and an await", () => {
    const body = "{\n  eval await frames(1i32)\n}";
    expect(rejection(unit("built", "  tasks blink", "task blink unit main fn @run result unit", `fn @run(_0: unitref<main>) -> unit role=task-start async ${body}`), lowerTasks)).toContain('the task "blink"');
    expect(rejection(functions(`fn @run() -> unit role=function async ${body}`), lowerTasks)).toContain('the async function "run"');
    expect(rejection(functions(`fn @run() -> unit role=function ${body}`), lowerTasks)).toContain('an await in "run"');
  });
});

describe("lower-view", () => {
  const reaction = (role: string) =>
    unit("tasks-lowered", "  reactions show", `reaction show {\n  unit main\n  role ${role}\n  body @dispose\n  dynamicDeps false\n  info solid firstRun=immediate explicitDeps=false defer=false\n}`);

  test("rejects a handler, the reactions of a view and the storage of nodes", () => {
    const handler = unit("tasks-lowered", "", 'handler press unit main fn @on on press "press"', "fn @on(_0: unitref<main>) -> unit role=handler {}");
    expect(rejection(handler, lowerView)).toContain('the handler "press"');
    expect(rejection(reaction("render"), lowerView)).toContain('the render reaction "show"');
    expect(rejection(reaction("region"), lowerView)).toContain('the region reaction "show"');
    expect(rejection(unit("tasks-lowered", "  cells root", "cell root: noderef unit main kind node"), lowerView)).toContain('the node cell "root"');
  });

  test("leaves an effect to the reactive lowering", () => {
    const { program, types } = parse(reaction("effect"));
    lowerView(program, { types });
    expect(program.phase).toBe("view-lowered");
  });
});

describe("lower-reactive", () => {
  test("module state read and written from several functions", () => {
    const { program } = check(
      moduleState(
        "",
        `
// CHECK: fn @increment() -> i32 role=function caps=[%main exclusive]
// CHECK-NEXT: let _0:old: i32 = read cap(%main).unit(singleton<main>).cell(count)
// CHECK-NEXT: let _1: i32 = add read _0, 1i32
// CHECK-NEXT: cap(%main).unit(singleton<main>).cell(count) = read _1
fn @increment() -> i32 role=function {
  let _0:old: i32 = read cell(count @ singleton<main>, raw)
  let _1: i32 = add read _0, 1i32
  cell(count @ singleton<main>, raw) = read _1
  return read _0
}
// CHECK: fn @current() -> i32 role=function caps=[%main shared]
// CHECK-NEXT: return read cap(%main).unit(singleton<main>).cell(count)
fn @current() -> i32 role=function {
  return read cell(count @ singleton<main>, raw)
}
// CHECK: fn @flush(_0:at: i32) -> unit role=function caps=[%main exclusive, %other exclusive]
// CHECK-NEXT: cap(%other).unit(singleton<other>).cell(total) = read cap(%main).unit(singleton<main>).cell(items)[read _0]
// CHECK-NEXT: eval rt seq.clear(read cap(%main).unit(singleton<main>).cell(items)) : unit
// CHECK-NEXT: if true {
// CHECK-NEXT: let _1: &mut i32 = ref mut cap(%main).unit(singleton<main>).cell(items)[0i32]
// CHECK-NEXT: _1 = 1i32
// CHECK-NOT: cell(items @
fn @flush(_0:at: i32) -> unit role=function {
  cell(total @ singleton<other>, raw) = read cell(items @ singleton<main>, raw)[read _0]
  eval rt seq.clear(read cell(items @ singleton<main>, raw)) : unit
  if true {
    let _1: &mut i32 = ref mut cell(items @ singleton<main>, raw)[0i32]
    _1 = 1i32
  }
}`,
      ),
      lowerReactive,
    );
    expect(capsByFn(program)).toMatchObject({ init: [], increment: ["main exclusive"], current: ["main shared"], flush: ["main exclusive", "other exclusive"] });
  });

  test("the lowering does not change what a function needs", () => {
    const parsed = parse(moduleState("", `fn @sum() -> unit role=function {
  cell(total @ singleton<other>, raw) = read cell(count @ singleton<main>, raw)
}`));
    computeEffects(parsed.program);
    const before = capsByFn(parsed.program);
    lowerReactive(parsed.program, { types: parsed.types });
    expectValid(parsed);
    expect(capsByFn(parsed.program)).toEqual(before);
  });

  test("the instance of a unit with several is the local that holds its reference", () => {
    check(
      `mir phase=view-lowered dialect=solid
cap %row unit row
unit row {
  kind component
  storage arena
  cap %row
  cells label
  setup @setup
  dispose @dispose
}
cell label: str unit row kind plain
entry init=@init
fn @init() -> unit role=entry {}
fn @setup() -> unitref<row> role=unit-setup {
  trap unreachable
}
fn @dispose(_0: unitref<row>) -> unit role=unit-dispose {}
// CHECK: fn @rename(_0: unitref<row>, _1:text: str)
// CHECK-NEXT: cap(%row).unit(read _0).cell(label) = read _1
fn @rename(_0: unitref<row>, _1:text: str) -> unit role=function {
  cell(label @ read _0, raw) = read _1
}`,
      lowerReactive,
    );
  });

  test("rejects what the reactive lowering has to do", () => {
    const access = (kind: string, word: string) =>
      unit("view-lowered", "  cells count", `cell count: i32 unit main kind ${kind}`, `fn @use() -> i32 role=function {\n  return read cell(count @ singleton<main>${word})\n}`);
    expect(rejection(access("signal(identity)", ", raw"), lowerReactive)).toContain('the signal cell "count"');
    expect(rejection(access("plain", ""), lowerReactive)).toContain('the tracked access to the cell "count" in "use"');
    expect(rejection(access("plain", ", untracked"), lowerReactive)).toContain('the untracked access to the cell "count" in "use"');
    const effect = unit("view-lowered", "  reactions log", "reaction log {\n  unit main\n  role effect\n  body @dispose\n  dynamicDeps false\n  info solid firstRun=immediate explicitDeps=false defer=false\n}");
    expect(rejection(effect, lowerReactive)).toContain('the effect reaction "log"');
    const notify = unit("view-lowered", "  cells count", "cell count: i32 unit main kind plain", "fn @tell() -> unit role=function {\n  eval rt cell.notify[cell count](singleton<main>) : unit\n}");
    expect(rejection(notify, lowerReactive)).toContain('the operation "cell.notify" in "tell"');
  });
});

test("lower-tasks drops the notes of the identity check", () => {
  const body = (note: string, makes: string): string => `fn @f(_0:xs: &[i32]) -> i32 role=function {${note}
  let _1: [i32] = read _0${makes}
  return read _1[0i32]
}`;
  check(functions(`// CHECK: fn @f(
// CHECK-NEXT: let _1: [i32] = read _0{{$}}
// CHECK-NEXT: return read _1[0i32]
${body("\n  note @0 = _0", " makes array").replace("read _0 makes", "read _0@0 makes")}`), lowerTasks);
});
