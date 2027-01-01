import { describe, expect, test } from "bun:test";
import { MirBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { MirStmt } from "../../../microts/compiler/mir/nodes.ts";
import { printFn, printPlace, printProgram, printRvalue, printStmt, printType } from "../../../microts/compiler/mir/print.ts";
import { type CellId, type FnId, idOf } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { field } from "../types/helpers.ts";
import { coverageSample } from "./coverage.ts";
import { asyncSample, closureSetSample, counterSample, ownedSample, type Sample, SAMPLES } from "./samples.ts";

/** The functions with the given names, in id order. */
function printed({ program, types }: Sample, ...names: readonly string[]): string {
  const fns = [...program.fns].filter((fn) => names.includes(fn.name));
  return fns.map((fn) => printFn(fn, program, types)).join("\n\n");
}

describe("samples", () => {
  test("a module unit with a signal, a memo and an effect", () => {
    const { program, types } = counterSample();
    expect(printProgram(program, types)).toBe(`mir phase=built dialect=solid

cap %host host
cap %main unit main

unit main {
  kind module
  storage singleton
  cap %main
  cells count, doubled
  reactions doubled, log
  setup @main.setup
  dispose @main.dispose
}

cell count: i32 unit main kind signal(identity)
cell doubled: i32 unit main kind memo(doubled, identity)

reaction doubled {
  unit main
  role memo
  body @main.doubled
  reads count
  dynamicDeps false
  info solid firstRun=immediate explicitDeps=false defer=false
}
reaction log {
  unit main
  role effect
  body @main.log
  reads doubled
  dynamicDeps false
  info solid firstRun=after-setup explicitDeps=false defer=false
}

export state count = count writable
export fn increment = @increment

entry init=@init

fn @main.doubled(_0:self: unitref<main>) -> i32 role=reaction caps=[%main shared] {
  let _1: i32 = mul read cell(count @ read _0), 2i32
  return read _1
}

fn @main.log(_0:self: unitref<main>) -> unit role=reaction caps=[%host exclusive, %main exclusive] {
  eval rt host.log("doubled ", read cell(doubled @ read _0)) : unit
}

fn @increment() -> unit role=function caps=[%main exclusive] {
  let _0:next: i32 = add read cell(count @ singleton<main>), 1i32
  cell(count @ singleton<main>) = read _0
}

fn @main.setup() -> unitref<main> role=unit-setup caps=[%main exclusive] {
  cell(count @ singleton<main>) = 0i32
  return singleton<main>
}

fn @main.dispose(_0:self: unitref<main>) -> unit role=unit-dispose {
}

fn @init() -> unit role=entry caps=[%main exclusive] {
  eval call @main.setup()
}
`);
  });

  test("a closure set and its dispatch function", () => {
    const { program, types } = closureSetSample();
    expect(printProgram(program, types)).toBe(`mir phase=built dialect=solid

sum Step closure-set { add { by: i32 }, twice }

entry init=@init

fn @add(_0:by: i32, _1:x: i32) -> i32 role=closure {
  let _2: i32 = add read _1, read _0
  return read _2
}

fn @twice(_0:x: i32) -> i32 role=closure {
  let _1: i32 = mul read _0, 2i32
  return read _1
}

fn @call.Step(_0:callee: Step, _1:x: i32) -> i32 role=dispatch {
  match _0 {
    variant add => {
      let _2: i32 = call @add(read _0 as add.by, read _1)
      return read _2
    }
    variant twice => {
      let _3: i32 = call @twice(read _1)
      return read _3
    }
  }
  trap unreachable
}

fn @run(_0:flag: bool, _1:x: i32) -> i32 role=function {
  let _2:chosen: Step
  if read _0 {
    _2 = make sum Step::add { by = 10i32 }
  } else {
    _2 = make sum Step::twice {}
  }
  let _3: i32 = call @call.Step(read _2, read _1)
  return read _3
}

fn @init() -> unit role=entry {
}
`);
  });

  test("async functions", () => {
    expect(printed(asyncSample(), "blink", "watch")).toBe(`fn @blink(_0:self: unitref<main>, _1:times: i32) -> i32 role=task-start async caps=[%main exclusive] labels=1 {
  let mut _2:turns: i32 = 0i32
  for 'l0 _3:i: i32 in range(0i32, read _1) {
    eval await frames(10i32)
    if read cell(stop @ read _0) {
      break 'l0
    }
    let _4: bool = not read cell(on @ read _0)
    cell(on @ read _0) = read _4
    _2 = add read _2, 1i32
  }
  return read _2
}

fn @watch(_0:self: unitref<main>) -> unit role=task-start async caps=[%main exclusive] labels=1 {
  loop 'l0 {
    eval await until @isOn(read _0)
    let _1:task: task<i32> = call @blink(read _0, 3i32)
    let _2:turns: i32 = await task(read _1)
    let _3: bool = eq read _2, 0i32
    if read _3 {
      break 'l0
    }
    eval await any(after(250.0f64), flush)
  }
}`);
  });

  test("operand modes, bindings and clones", () => {
    expect(printed(ownedSample(), "greet", "record")).toBe(`fn @greet(_0:user: &User, _1:seen: &mut [str], _2:extra: str) -> str role=function labels=1 {
  let _3:name: &str = ref _0.name
  let _4:text: str = rt text.format("hi ", &_3) : str
  let _5:age: i32 = copy _0.age
  let _6: bool = ge copy _5, 18i32
  if copy _6 {
    let _7:kept: str = clone[borrowed-source](&_3)
    eval rt seq.push(&mut _1, move _7) : unit
  }
  for 'l0 _8:other: &str in each _1 {
    let _9: bool = rt text.eq(&_8, &_2) : bool
    if copy _9 {
      break 'l0
    }
  }
  eval rt seq.push(&mut _1, move _2) : unit
  return move _4
}

fn @record(_0:self: unitref<main>, _1:user: &User) -> unit role=function caps=[%main exclusive] {
  let _2:list: &mut [str] = ref mut cap(%main).unit(copy _0).cell(names)
  let _3:text: str = call @greet(&_1, &mut _2, "!")
  eval rt seq.push(&mut _2, move _3) : unit
}`);
  });

  test("the text does not depend on the run", () => {
    for (const { build } of SAMPLES) {
      const [a, b] = [build(), build()];
      expect(printProgram(a.program, a.types)).toBe(printProgram(b.program, b.types));
    }
  });
});

describe("the coverage program", () => {
  const { program, types } = coverageSample();
  const text = printProgram(program, types);
  const lines = new Set(text.split("\n").map((line) => line.trim()));

  test.each([
    // Declarations
    'recursive struct Point#0 { readonly x: i32, optional "y-z": str?, boxed optional next: Point? }',
    "struct Empty {}",
    'enum Mode { Idle = "idle", "Run now" = "run" }',
    "enum Circle { A = 0, A = -1.5 }",
    'union Shape by kind { Circle = "circle": struct Circle#1, Square = "square": struct view#2 }',
    "newtype Px = f32 unit px",
    'newtype UserId of "Id" = i32',
    "sum Step closure-set { add { by: i32 }, twice }",
    "sum Twin#1 cell-set {}",
    "sum Twin#2 task-state { Start }",
    "cap %branch unit View#2",
    "cap %store extern 2",
    "storage pool(3)",
    "parent View#1 via branch",
    "child View#1 via child",
    "child row via row controller effect",
    "def 3",
    "cell count: i32 unit main kind signal(never)",
    "cell label#1: str unit row kind ref(deep)",
    "cell memo: bool unit main kind memo(r#1, @main.init)",
    "cell computed: bool unit main kind computed(effect)",
    'reads count, label#1.items[*]."a b"',
    "writes count.x",
    "info vue flush=post explicitDeps=true immediate=false once=true",
    "info solid firstRun=after-setup explicitDeps=true defer=true",
    "task load unit main fn @main.init result i32",
    "task lowered unit main fn @main.init result unit state sum Twin#2 cell plain resume @main.init",
    'handler onAxis unit View#1 fn @main.init on axis "left stick"',
    "static table: [i32; 2] = const [1, -2]",
    "static tree: [Mode] = const none[none, enum(1), 3.0]",
    'static icon: [u8] = bytes "assets/icon.bin"',
    "extern store module 2 cap %store { @store.load }",
    "export state count = count writable",
    "export state frozen = count",
    "export fn start = @main.init",
    "entry init=@main.init unmount=@main.init runReaction=@main.init runHandler=@main.init resumeTask=@main.init",
    // Functions
    "fn @main.init() -> unit role=entry caps=[%host exclusive, %View shared] {",
    "fn @store.load(_0:key: str) -> str? role=extern",
    "fn @statements(mut _0:xs: [i32], _1:flag: bool) -> unit role=function labels=6 def=7 {",
    "fn @twin#17() -> unit role=task-resume {",
    'fn @"no identifier\\n"() -> unit role=handler {',
    "local mut _11:orphan: str",
    // Statements
    "let _2: i32",
    "for 'l1 _3:down: i32 in reverse range(-3i32, 3i32) {",
    "for 'l2 _4:up: usize in range(0usize, 9usize) {",
    "for 'l4 _6:x: &mut i32, _7:i: usize in each _0 {",
    "block 'l5 {",
    "block {",
    'const Mode::Idle, Mode::"Run now" => {',
    "const -1, 2 => {",
    "trap assert-present",
    // Rvalues
    "eval bitNot read _0",
    "eval ushr read _0, -2i32",
    "eval cast<f32>(read _0)",
    'eval make struct Point { x = read _0, "y-z" = none:str?, next = none:Point? }',
    "eval make union Shape::Circle { read _2 }",
    "eval make sum Step::twice {}",
    "eval make tuple (i32, str) { read _0, read _1 }",
    "eval make newtype Px { 1.0f32 }",
    "eval array<i32>[read _0, read _0]",
    "eval rt val.default<[i32], [i32; 2], (), cap<str, 8>, task<i32>, noderef, view, never, error, u8>" +
      '[cell count, reaction effect, unit main, task load, handler onPress, fn @main.init, static table, name "na me", int -4]() : unit',
    "eval await until @main.init(read _0)",
    "eval await all(flush, any())",
    "eval ref mut _1",
    "eval clone[cell-snapshot](&_1)",
    // Places
    'eval read _1[read _0]."y-z"?',
    "eval read _1[0usize].next?.x",
    "eval read _3.0.1",
    "eval read _4 as add.by",
    "eval read _6.inner()",
    "eval read cap(%row).unit(copy _2).cell(label#1)",
    "eval read static(table)[read _0]",
    "eval read cell(label#1 @ 0:unitref<row>)",
    // Constants
    'let _1:text: str = "a\\n\\"b\\" // c"',
    "eval true:Px",
    "eval 9223372036854775808u64",
    "eval 9223372036854775808:Px",
    "eval -0.0f32",
    "eval 1e+21f32",
    "eval nan:f32",
    "eval -inf:f32",
    "eval 2.0:Px",
    "eval none:[str]?",
    'eval Mode::"Run now"',
    "eval enum(1):enum Circle#1",
    "eval enum(9):Mode",
    "eval singleton<main>",
    "eval singleton:i32",
  ])("prints %s", (line) => {
    expect(lines.has(line)).toBe(true);
  });

  test("blocks are indented by two blanks and balanced", () => {
    let depth = 0;
    for (const line of text.split("\n")) {
      if (line === "") continue;
      if (line.trimStart().startsWith("}")) depth--;
      expect(line.length - line.trimStart().length).toBe(depth * 2);
      if (line.endsWith("{")) depth++;
    }
    expect(depth).toBe(0);
  });

  test("spans are comments and appear on request", () => {
    expect(text).not.toContain("1:3-9");
    const withSpans = printProgram(program, types, { spans: true });
    expect(withSpans).toContain("  return // 1:3-9\n");
    expect(withSpans).toContain("  if read _1 { // 0:10-20\n");
    const stripped = withSpans.split("\n").map((line) => line.replace(/ \/\/ \d+:\d+-\d+$/, ""));
    expect(stripped.join("\n")).toBe(text);
  });
});

describe("names", () => {
  function start() {
    const t = new TypeInterner();
    return { t, b: new MirBuilder(t, "solid") };
  }

  test("a nominal name that is unique among all nominal types stands alone", () => {
    const { t, b } = start();
    const a = b.addStructOf(t.internShape([field("a", t.i32)]), "A");
    expect(printType(t.array(t.option(a)), b, t)).toBe("[A?]");
    const sum = t.sum(b.addSum("A", "cell-set", []));
    expect(printType(a, b, t)).toBe("struct A#0");
    expect(printType(t.fixed(sum, 3), b, t)).toBe("[sum A#0; 3]");
  });

  test("a nominal type with the name of a keyword uses the long form", () => {
    const { t, b } = start();
    expect(printType(b.addStructOf(t.internShape([]), "i32"), b, t)).toBe("struct i32#0");
    expect(printType(t.i32, b, t)).toBe("i32");
  });

  test("an id without an entry prints as its number", () => {
    const { t, b } = start();
    expect(printType(t.object(t.internShape([])), b, t)).toBe("struct _#0");
    expect(printRvalue(rv.call(idOf<FnId>(7)), b, t)).toBe("call @_#7()");
  });

  test("types outside MIR still print", () => {
    const { t, b } = start();
    expect(printType(t.fn([t.i32], t.str, true), b, t)).toBe("async fn<(i32), str>");
    expect(printType(t.cell(t.i32, "read", "vue-ref"), b, t)).toBe("cellref<i32, read, vue-ref>");
    expect(printType(t.param(idOf(4)), b, t)).toBe("param<4>");
  });

  test("parts of a program under construction print through the builder", () => {
    const { t, b } = start();
    const unit = b.declareUnit({ name: "u", kind: "row", parent: null, storage: { kind: "arena" } });
    const cell = b.addCell({ name: "c", unit, ty: t.tuple([t.i32, t.str]), kind: { kind: "plain" } });
    const id = b.declareFn({ name: "f", role: "function", params: [{ name: "me", ty: t.unitref(unit) }], ret: t.unit });
    const f = b.fnBuilder(id);
    const place = f.cell(cell, f.read(f.param(0)), proj.tupleField(1));
    expect(printPlace(place, b, t)).toBe("cell(c @ read _0).1");
    const block = f.collect(() => f.if_(f.bool(true), () => f.let(t.str, rv.use(op.read(place)), "s")));
    expect(printStmt(block.stmts[0] as MirStmt, f.fn, b, t)).toBe("if true {\n  let _1:s: str = read cell(c @ read _0).1\n}");
    expect(printFn(f.fn, b, t)).toBe("fn @f(_0:me: unitref<u>) -> unit role=function");
  });

  test("the references of two cells with one name differ", () => {
    const { t, b } = start();
    const unit = b.declareUnit({ name: "u", kind: "module", parent: null, storage: { kind: "singleton" } });
    const cell = (): CellId => b.addCell({ name: "c", unit, ty: t.i32, kind: { kind: "plain" } });
    const cells = [cell(), cell()];
    const f = b.fnBuilder(b.declareFn({ name: "f", role: "function", ret: t.unit }));
    expect(cells.map((c) => printPlace(f.cell(c, f.singleton(unit)), b, t))).toEqual(["cell(c#0 @ singleton<u>)", "cell(c#1 @ singleton<u>)"]);
  });
});
