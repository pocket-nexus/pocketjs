import { describe, expect, test } from "bun:test";
import { dep, MirBuilder, op, proj, rv, via } from "../../../microts/compiler/mir/builder.ts";
import type { MirStmt } from "../../../microts/compiler/mir/nodes.ts";
import { printFn, printPlace, printProgram, printRvalue, printStmt, printType } from "../../../microts/compiler/mir/print.ts";
import { type CellId, type FnId, idOf } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { field } from "../types/helpers.ts";
import { coverageSample } from "./coverage.ts";
import {
  aliasSample,
  asyncSample,
  cellAccessSample,
  closureSetSample,
  counterSample,
  ownedSample,
  pathsSample,
  payloadsSample,
  rowsSample,
  type Sample,
  SAMPLES,
} from "./samples.ts";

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
  reads count@self
  dynamicDeps false
  info solid firstRun=immediate explicitDeps=false defer=false
}
reaction log {
  unit main
  role effect
  body @main.log
  reads doubled@self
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
  cell(count @ singleton<main>, raw) = 0i32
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
  match _0 exhaustive {
    variant add => {
      let _2: i32 = call @add(read _0 as add::by, read _1)
      return read _2
    }
    variant twice => {
      let _3: i32 = call @twice(read _1)
      return read _3
    }
  }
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
  for 'l0 _8:other: &str in each &_1 {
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

  test("a row unit linked to the component that contains it", () => {
    const sample = rowsSample();
    const text = printProgram(sample.program, sample.types);
    expect(text).toContain(`unit row {
  kind row
  lexical List
  link link
  storage arena
  cap %row
  cells link, item, key, open
  reactions text
  setup @row.setup
  dispose @row.dispose
}
`);
    expect(text).toContain("cell link: unitref<List> unit row kind link\n");
    expect(text).toContain("  reads items@self[length], items@self[*]\n");
    expect(text).toContain("  reads selected@up(1), open@self, item@self\n");
    expect(printed(sample, "row.press")).toBe(`fn @row.press(_0:self: unitref<row>) -> unit role=handler caps=[%List exclusive, %row exclusive] {
  let _1:outer: unitref<List> = read cell(link @ read _0, raw)
  cell(selected @ read _1) = read cell(key @ read _0, raw)
  let _2: bool = not read cell(open @ read _0, untracked)
  cell(open @ read _0) = read _2
}`);
  });

  test("the access modes of a cell", () => {
    expect(printed(cellAccessSample(), "bump", "main.watch")).toBe(`fn @bump(_0:self: unitref<main>) -> unit role=function caps=[%sched exclusive, %main exclusive] {
  let _1:before: i32 = read cell(count @ read _0, untracked)
  let _2:after: i32 = add read _1, 1i32
  cell(count @ read _0, raw) = read _2
  let _3: bool = ne read _2, read _1
  if read _3 {
    eval rt cell.notify[cell count](read _0) : unit
  }
}

fn @main.watch(_0:self: unitref<main>) -> unit role=reaction caps=[%host exclusive, %sched exclusive, %main exclusive] {
  eval rt cell.track[cell count](read _0) : unit
  let _1:seen: i32 = read cell(count @ read _0, raw)
  let _2: bool = gt read _1, read cell(limit @ read _0)
  eval rt host.log(read _1, read _2) : unit
}`);
  });

  test("reference bindings in the phase built", () => {
    expect(printed(aliasSample(), "toggle", "reset")).toBe(`fn @toggle(_0:todos: &mut [Todo], _1:i: usize) -> bool role=function {
  let _2:first: &Todo = ref _0[0usize]
  let _3: bool = not read _0[read _1].done
  _0[read _1].done = read _3
  let _4:item: &mut Todo = ref mut _0[read _1]
  _4.title = "seen"
  return read _2.done
}

fn @reset(_0:todos: &mut [Todo]) -> unit role=function labels=1 {
  for 'l0 _1:todo: &mut Todo in each read _0 {
    _1.done = false
  }
}`);
  });

  test("bound payloads, take, replace, sortBy and returned references", () => {
    expect(printed(payloadsSample(), "describe", "apply", "first", "pending", "rename", "drain", "summary")).toBe(`fn @describe(_0:command: &Command) -> str role=function {
  match _0 exhaustive {
    variant Add (_1:added: &Command_add) => {
      let _2: str = rt text.format("add ", &_1.name) : str
      return move _2
    }
    variant Clear => {
      return "clear"
    }
  }
}

fn @apply(_0:step: Step, _1:x: i32) -> i32 role=dispatch {
  match _0 exhaustive {
    variant add (by = _2:by: i32, label = _3:label: &str) => {
      let _4: i32 = rt text.length(&_3) : i32
      let _5: i32 = add copy _2, copy _4
      return copy _5
    }
    variant twice => {
      let _6: i32 = mul copy _1, 2i32
      return copy _6
    }
  }
}

fn @first(_0:jobs: &[Job]) -> Job role=function retref=param(_0) {
  let _1: usize = rt seq.length(&_0) : usize
  let _2: bool = eq copy _1, 0usize
  if copy _2 {
    trap throw "no job"
  }
  return &_0[0usize]
}

fn @pending(_0:self: unitref<main>) -> [Job] role=function retref=cap(%main) caps=[%main shared] {
  return &cap(%main).unit(copy _0).cell(queue)
}

fn @rename(_0:self: unitref<main>, _1:text: str) -> str? role=function caps=[%main exclusive] {
  let _2:data: &mut unitdata<main> = ref mut cap(%main).unit(copy _0)
  let _3:next: str? = make some str? { move _1 }
  let _4:old: str? = replace _2.cell(heading) with move _3
  return move _4
}

fn @drain(_0:self: unitref<main>) -> [Job] role=function caps=[%main exclusive] {
  let mut _1:all: [Job] = take cap(%main).unit(copy _0).cell(queue)
  sortBy _1 (_2:a: &Job, _3:b: &Job) -> _4:order: i32 {
    _4 = sub copy _2.size, copy _3.size
  }
  return move _1
}

fn @summary(_0:self: unitref<main>) -> str role=function caps=[%main shared] {
  unwrap some (_1:text: &str) = cap(%main).unit(copy _0).cell(heading) else trap assert-present
  let _2:list: &[Job] = call @pending(copy _0)
  let _3:next: &Job = call @first(&_2)
  let _4: str = rt text.format(&_1, &_3.name) : str
  return move _4
}`);
  });

  test("a reference that each path binds", () => {
    expect(printed(pathsSample(), "chosen")).toBe(`fn @chosen(_0:flag: bool, _1:xs: &[str], _2:ys: &[str]) -> i32 role=function {
  let mut _3:made: str
  let _4:text: &str
  if copy _0 {
    _4 = ref _1[0usize]
  } else {
    _3 = rt seq.join(&_2, ", ") : str
    _4 = ref _3
  }
  let _5: i32 = rt text.length(&_4) : i32
  return copy _5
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
    'sum Step closure-set { add { by: i32, boxed "the next": Step }, twice }',
    "sum InputEvent input-event { press }",
    "sum Twin#2 cell-set {}",
    "sum Twin#3 task-state { Start }",
    "union Switch by kind { On = true: Switch_true, Off = false: Switch_false }",
    'enum Level { Auto = "auto", True = true, Two = 2 }',
    "cap %branch unit View#2",
    "cap %store extern 2",
    "storage pool(3)",
    "lexical View#1",
    "link link#0",
    "child View#2 via branch",
    "child View#1 via child",
    "child row via row controller effect",
    "def 3",
    "cell count: i32 unit main kind signal(never)",
    "cell label#3: str unit row kind ref(deep)",
    "cell memo: bool unit main kind memo(r#1, @main.init)",
    "cell computed: bool unit main kind computed(effect)",
    'reads count@self, label#3@dynamic.items[*]."a b", label#3@up(2).length[length]',
    "writes count@singleton.x",
    "refresh @main.init",
    "cell link#0: unitref<View#1> unit View#2 kind link",
    "cell form#8: Shape unit main kind reactive(deep)",
    "cell form#9: Shape unit main kind reactive(shallow)",
    "cell item#10: str unit row kind rowItem(lent)",
    "cell item#11: str unit slot kind rowItem(owned)",
    "cell state: u32 unit main kind reactionState(effect)",
    "info vue flush=post explicitDeps=true immediate=false once=true",
    "info solid firstRun=after-setup explicitDeps=true defer=true",
    "task load unit main fn @main.init result i32",
    "task lowered unit main fn @main.init result unit state sum Twin#3 cell plain resume @main.init",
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
    "fn @twin#23() -> unit role=task-resume {",
    "fn @refresh() -> unit role=refresh {",
    "fn @lent(_0:self: &instance) -> instance role=function retref=param(_0) {",
    "fn @stored() -> str role=function retref=cap(%row) {",
    'fn @"no identifier\\n"() -> unit role=handler {',
    "local mut _11:orphan: str",
    // Statements
    "let _2: i32",
    "for 'l1 _3:down: i32 in reverse range(-3i32, 3i32) {",
    "for 'l2 _4:up: usize in range(0usize, 9usize) {",
    "for 'l4 _6:x: &mut i32, _7:i: usize in each &mut _0 {",
    "block 'l5 {",
    "block {",
    'const Mode::Idle, Mode::"Run now" => {',
    "const -1, 2 => {",
    "trap assert-present",
    'trap throw "no value"',
    "match _2 exhaustive {",
    'variant add (by = mut _7:by: i32, "the next" = _8: &mut Step) => {',
    "variant twice => {",
    "some (_9:text: &str) => {",
    "unwrap variant Circle (_10:circle: struct Circle#1) = _1 else trap assert-variant",
    "unwrap some = _3 else trap assert-present",
    "sortBy _0 (_11:p: &Point, _12:q: &Point) -> mut _13:sign: f64 {",
    "let _5:first: &Point = ref _0[0usize]",
    "let _6:data: &mut unitdata<row> = ref mut cap(%row).unit(copy _4)",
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
    "eval rt val.default<[i32], [i32; 2], (), cap<str, 8>, instance, unitdata<row>, task<i32>, noderef, view, never, error, u8>" +
      '[cell count, reaction effect, unit main, task load, handler onPress, fn @main.init, static table, name "na me", int -4]() : unit',
    "eval await until @main.init(read _0)",
    "eval await all(flush, any())",
    "eval await animation(read _4)",
    "eval await request(read _0)",
    "eval rt unit.cast[unit row](read _5) : unitref<row>",
    "eval ref mut _1",
    "eval take _6.cell(label#3)",
    'eval replace _6.cell(label#3) with "new"',
    "eval clone[cell-snapshot](&_1)",
    // Places
    'eval read _1[read _0]."y-z"?',
    "eval read _1[0usize].next?.x",
    "eval read _3.0.1",
    "eval read _4 as add::by",
    'eval read _4 as add::"the next" as add::by',
    "eval read _5 as Circle.radius",
    "eval read cell(count @ singleton<main>)",
    "eval read cell(count @ singleton<main>, untracked)",
    "eval read cell(label#3 @ read _2, raw)",
    "eval read _6.inner()",
    "eval read cap(%row).unit(copy _2).cell(label#3)",
    "eval read static(table)[read _0]",
    "eval read cell(label#3 @ 0:unitref<row>)",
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

  test("a nominal type with the name of an rvalue or of an instance type uses the long form", () => {
    const { t, b } = start();
    const names = ["take", "replace", "instance", "unitdata"];
    const structs = names.map((name, i) => b.addStructOf(t.internShape([field(`f${i}`, t.i32)]), name));
    expect(structs.map((ty) => printType(ty, b, t))).toEqual(names.map((name, i) => `struct ${name}#${i}`));
  });

  test("a field of a dependency path named length differs from the length of an array", () => {
    const { t, b } = start();
    const unit = b.declareUnit({ name: "u", kind: "module", lexical: null, storage: { kind: "singleton" } });
    const cell = b.addCell({ name: "c", unit, ty: t.array(t.i32), kind: { kind: "plain" } });
    const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, () => {});
    b.defineUnit(unit, { setup: init, dispose: init });
    const info = { dialect: "solid", firstRun: "immediate", explicitDeps: false, defer: false } as const;
    const mayRead = [dep.key(cell, via.self, dep.length), dep.key(cell, via.self, dep.field("length")), dep.key(cell, via.self, dep.field("*")), dep.key(cell, via.self, dep.elem)];
    b.addReaction({ name: "r", unit, role: "effect", body: init, mayRead, info });
    expect(printProgram(b.finish({ init }), t)).toContain('  reads c@self[length], c@self.length, c@self."*", c@self[*]\n');
  });

  test("types outside MIR still print", () => {
    const { t, b } = start();
    expect(printType(t.fn([t.i32], t.str, true), b, t)).toBe("async fn<(i32), str>");
    expect(printType(t.cell(t.i32, "read", "vue-ref"), b, t)).toBe("cellref<i32, read, vue-ref>");
    expect(printType(t.param(idOf(4)), b, t)).toBe("param<4>");
  });

  test("parts of a program under construction print through the builder", () => {
    const { t, b } = start();
    const unit = b.declareUnit({ name: "u", kind: "row", lexical: null, storage: { kind: "arena" } });
    const cell = b.addCell({ name: "c", unit, ty: t.tuple([t.i32, t.str]), kind: { kind: "plain" } });
    const id = b.declareFn({ name: "f", role: "function", params: [{ name: "me", ty: t.unitref(unit) }], ret: t.unit });
    const f = b.fnBuilder(id);
    const place = f.cell(cell, f.read(f.param(0)), "tracked", proj.tupleField(1));
    expect(printPlace(place, b, t)).toBe("cell(c @ read _0).1");
    const block = f.collect(() => f.if_(f.bool(true), () => f.let(t.str, rv.use(op.read(place)), "s")));
    expect(printStmt(block.stmts[0] as MirStmt, f.fn, b, t)).toBe("if true {\n  let _1:s: str = read cell(c @ read _0).1\n}");
    expect(printFn(f.fn, b, t)).toBe("fn @f(_0:me: unitref<u>) -> unit role=function");
  });

  test("the references of two cells with one name differ", () => {
    const { t, b } = start();
    const unit = b.declareUnit({ name: "u", kind: "module", lexical: null, storage: { kind: "singleton" } });
    const cell = (): CellId => b.addCell({ name: "c", unit, ty: t.i32, kind: { kind: "plain" } });
    const cells = [cell(), cell()];
    const f = b.fnBuilder(b.declareFn({ name: "f", role: "function", ret: t.unit }));
    expect(cells.map((c) => printPlace(f.cell(c, f.singleton(unit), "tracked"), b, t))).toEqual(["cell(c#0 @ singleton<u>)", "cell(c#1 @ singleton<u>)"]);
  });
});
