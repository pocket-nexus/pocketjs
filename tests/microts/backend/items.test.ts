// Types with their traits, statics, the state, and the signatures of functions.

import { describe, expect, test } from "bun:test";
import { emitCaseUnit } from "../../../microts/compiler/backend/rust/emit-case.ts";
import { emitModule } from "../../../microts/compiler/backend/rust/emit.ts";
import { fileCheck, formatFailures } from "../../../microts/compiler/testing/filecheck.ts";
import { emitted, expectRust, functions, withState } from "./kit.ts";
import { programOf } from "./observe.ts";

const PROGRAM = "mir phase=owned dialect=solid\n";
const INIT = "entry init=@init\nfn @init() -> unit role=entry {}\n";

describe("types", () => {
  test("a struct is Copy only when every field is, and has Clone only when the program clones it", () => {
    expectRust(`${PROGRAM}struct Point { x: i32, y: f32 }
struct Job { name: str, at: Point }
struct Log { job: Job }
${INIT}
fn @copy(_0:log: &Log) -> Job role=function {
  let _1: Job = clone[borrowed-source](&_0.job)
  return move _1
}
// CHECK:      #[derive(Clone, Copy)]
// CHECK-NEXT: pub struct Point {
// CHECK-NEXT:     pub x: i32,
// CHECK-NEXT:     pub y: f32,
// CHECK:      #[derive(Clone)]
// CHECK-NEXT: pub struct Job {
// CHECK-NEXT:     pub name: microts::Text,
// CHECK-NEXT:     pub at: Point,
// CHECK-NOT:  derive
// CHECK:      pub struct Log {
// CHECK:      fn copy(log: &Log) -> Job {
// CHECK-NEXT:     log.job.clone()
`);
  });

  test("an equality is implemented where values are compared, down to the fields", () => {
    expectRust(`${PROGRAM}struct Inner { n: f64 }
struct Outer { inner: Inner, names: [str] }
struct Other { m: f64 }
${INIT}
fn @same(_0:a: &Outer, _1:b: &Outer, _2:c: Other) -> bool role=function {
  let _3: bool = rt val.equals(&_0, &_1) : bool
  return copy _3
}
// CHECK-DAG: impl microts::val::JsEq for Inner {
// CHECK-DAG: impl microts::val::JsEq for Outer {
// CHECK-NOT: for Other
// CHECK: microts::val::equals(a, b)
`);
  });

  test("a field that holds its own type is a link", () => {
    expectRust(`${PROGRAM}recursive struct Node#0 { value: i32, boxed optional next: Node? }
sum Expr closure-set { leaf, neg { boxed of: Expr } }
${INIT}
fn @push(_0:next: Node?, _1:e: Expr) -> Expr role=function {
  let _2: Node = make struct Node { value = 1i32, next = move _0 }
  let _3: Node? = make some Node? { move _2 }
  let _4: Expr = make sum Expr::neg { of = move _1 }
  return move _4
}
// CHECK:     pub next: Option<microts::Link<Node, NodeLinks>>,
// CHECK:     Neg { of: microts::Link<Expr, ExprLinks> },
// CHECK:     fn push(next: Option<microts::Link<Node, NodeLinks>>, e: Expr) -> Expr {
// CHECK-NEXT:  Some(
// CHECK-NEXT:    microts::Link::new(Node { value: 1, next }),
// CHECK-NEXT:  );
// CHECK-NEXT:  Expr::Neg { of: microts::Link::new(e) }
`);
  });

  test("a link that nothing types but the variable keeps the variable", () => {
    expectRust(`${PROGRAM}recursive struct Node#0 { value: i32, boxed optional next: Node? }
${INIT}
fn @asked() -> bool role=function {
  let _0: Node = make struct Node { value = 1i32, next = none:Node? }
  let _1: Node? = make some Node? { move _0 }
  match _1 {
    some => {
      return true
    }
    default => {
    }
  }
  return false
}
// CHECK:      fn asked() -> bool {
// CHECK:          let t_2: Option<microts::Link<Node, NodeLinks>> = Some(
// CHECK:          if t_2.is_some() {
`);
  });

  test("a field with an array of its own type is a nest, and a type without a cycle has neither", () => {
    expectRust(`${PROGRAM}recursive struct Node#0 { text: str, children: [Node] }
struct Shelf { nodes: [Node], names: [str] }
${INIT}
fn @use(_0:shelf: &Shelf) -> unit role=function {}
// CHECK:      pub children: microts::Nest<Vec<Node>, NodeLinks>,
// CHECK:      pub nodes: Vec<Node>,
// CHECK-NEXT: pub names: Vec<microts::Text>,
// CHECK:      pub struct NodeLinks {
// CHECK-NEXT:     list: Option<Vec<Node>>,
// CHECK-NOT:  ShelfLinks
`);
  });

  test("the values of two types that hold each other in turn have a list for each type", () => {
    expectRust(`${PROGRAM}recursive struct Row#0 { boxed optional first: Cell? }
recursive struct Cell#1 { boxed optional right: Cell?, boxed optional inside: Row? }
${INIT}
fn @use(_0:row: &Row) -> unit role=function {}
// CHECK:      pub first: Option<microts::Link<Cell, CellLinks>>,
// CHECK:      list_1: Option<Option<microts::Link<Cell, CellLinks>>>,
// CHECK-NEXT: list_2: Option<Option<microts::Link<Row, CellLinks>>>,
// CHECK-NEXT: }
`);
  });

  test("a value without a place of its own type keeps the list in the values of the other type", () => {
    expectRust(`${PROGRAM}recursive struct Folder#0 { shelves: [Shelf] }
recursive struct Shelf#1 { folders: [Folder] }
${INIT}
fn @use(_0:folder: &Folder) -> unit role=function {}
// CHECK:      impl microts::link::Place<ShelfLinks> for Vec<Shelf> {
// CHECK:      fn own(&mut self) -> Option<&mut Self> {
// CHECK-NEXT:     None
// CHECK:      fn next(&mut self) -> Option<&mut Self> {
// CHECK:      microts::link::through::<Vec<Folder>, Vec<Shelf>, ShelfLinks>(
// CHECK:      fn rest(&mut self, lists: &mut ShelfLinks) {
// CHECK-NEXT:     self.open(lists);
// CHECK:      impl microts::link::Leads<Vec<Shelf>, ShelfLinks> for Vec<Folder> {
`);
  });

  test("the release checks the stack where three types hold each other and no ring", () => {
    expectRust(`${PROGRAM}recursive struct Red#0 { greens: [Green], blues: [Blue] }
recursive struct Green#1 { reds: [Red]? }
recursive struct Blue#2 { reds: [Red]?, greens: [Green]? }
${INIT}
fn @use(_0:red: &Red) -> unit role=function {}
// CHECK:      pub struct
// CHECK:      fn rest(
// CHECK-NEXT:     microts::link::nested(self, lists);
`);
  });

  test("the release of three types in a ring checks nothing", () => {
    expectRust(`${PROGRAM}recursive struct Red#0 { greens: [Green] }
recursive struct Green#1 { blues: [Blue] }
recursive struct Blue#2 { reds: [Red] }
${INIT}
fn @use(_0:red: &Red) -> unit role=function {}
// CHECK:      fn rest(
// CHECK-NEXT:     self.open(lists);
// CHECK-NOT:  link::nested
`);
  });

  test("enums: a unit variant per literal, integers as discriminants", () => {
    expectRust(`${PROGRAM}enum Level { low = "low", high = "very high" }
enum Code { a = 3, b = -4 }
${INIT}
fn @text(_0:level: Level, _1:code: Code) -> str role=function {
  let _2: str = rt text.format(&_0, &_1) : str
  return move _2
}
// CHECK:      pub enum Level {
// CHECK-NEXT:     Low,
// CHECK-NEXT:     High,
// CHECK:      impl microts::val::JsEnum for Level {
// CHECK:      Self::High => microts::lit("very high"),
// CHECK:      microts::js_enum!(Level);
// CHECK:      A = 3,
// CHECK-NEXT: B = -4,
`);
  });

  test("a union holds the struct of each member, and a newtype its base", () => {
    expectRust(`${PROGRAM}enum Tag_a { a = "a" }
enum Tag_b { b = "b" }
struct A { kind: Tag_a, x: i32 }
struct B { kind: Tag_b, name: str }
union Shape by kind { A = "a": A, B = "b": B }
newtype Width = f32 unit px
${INIT}
fn @make(_0:w: Width, _1:x: i32) -> Shape role=function {
  let _2: A = make struct A { kind = Tag_a::a, x = copy _1 }
  let _3: Shape = make union Shape::A { move _2 }
  return move _3
}
// CHECK:      pub struct Width(pub f32);
// CHECK:      pub enum Shape {
// CHECK-NEXT:     A(A),
// CHECK-NEXT:     B(B),
// CHECK:      Shape::A(A { kind: TagA::A, x })
`);
  });

  test("names of the program that Rust gives a meaning get another spelling", () => {
    expectRust(`${PROGRAM}struct String { "type": i32, self: i32 }
struct App { ok: bool }
${INIT}
fn @match(_0:fn: String, _1:self: App) -> i32 role=function {
  return copy _0."type"
}
// CHECK:     pub struct String2 {
// CHECK-NEXT:   pub r#type: i32,
// CHECK-NEXT:   pub self_: i32,
// CHECK:     pub struct App2 {
// CHECK:     pub struct App<H: microts::Host> {
// CHECK:     fn r#match(r#fn: String2, self_: App2) -> i32 {
// CHECK-NEXT:   r#fn.r#type
`);
  });
});

describe("statics and state", () => {
  test("a capability gives way to a function with its name, and so does a parameter to what its function calls", () => {
    const text = emitted(withState(`
fn @main() -> i32 role=function caps=[%main shared] {
  return copy cap(%main).unit(singleton<main>).cell(count)
}
fn @host(_0:host: i32) -> i32 role=function caps=[%main shared] {
  let _1:main: i32 = call @main()
  let _2: i32 = add copy _0, copy _1
  return copy _2
}`, "export fn host = @host"));
    expect(text).toContain("fn main(main_2: &MainState) -> i32");
    expect(text).toContain("fn host_2(main_2: &MainState, host: i32) -> i32");
    expect(text).toContain("main(main_2)");
    expect(text).toContain("host_2(&self.main_2, host)");
  });

  test("an exported function can have a parameter with its name", () => {
    const text = emitted(functions(`
export fn size = @size
fn @size(_0:size: i32) -> i32 role=function {
  return copy _0
}`));
    expect(text).toContain("pub fn size(&mut self, size_2: i32) -> i32 {\n        size(size_2)\n    }");
  });

  test("a static array and a static string are references, every other static is a value", () => {
    expectRust(`${PROGRAM}struct Range { low: i32, high: i32 }
static TABLE: [i32] = const [1, 2]
static NAME: str = const "x"
static RANGE: Range = const [3, 4]
static BYTES: [u8] = bytes "data.bin"
${INIT}
fn @read(_0:i: i32) -> i32 role=function {
  let _1: i32 = add copy static(TABLE)[copy _0], copy static(RANGE).high
  return copy _1
}
// CHECK:      static TABLE: &[i32] = &[1, 2];
// CHECK-NEXT: static NAME: microts::Str<'static> = microts::lit("x");
// CHECK-NEXT: static RANGE: Range = Range { low: 3, high: 4 };
// CHECK:      static BYTES: &[u8] = include_bytes!("assets/0-data.bin");
// CHECK:      TABLE[i as usize].wrapping_add(RANGE.high)
`, { assetRoot: "/assets" });
  });

  test("the output does not depend on where the application is, and names the files it includes", () => {
    const { program, types } = programOf(functions(`
fn @byte(_0:i: i32) -> u8 role=function {
  return copy static(FIRST)[copy _0]
}`).replace("entry init", 'static FIRST: [u8] = bytes "a/data.bin"\nstatic SECOND: [u8] = bytes "../b/data.bin"\nentry init'));
    const [here, there] = ["/one", "/two/three"].map((assetRoot) => emitModule(program, types, { assetRoot }));
    expect(here?.text).toBe(there?.text);
    expect(here?.text).toContain('include_bytes!("assets/1-data.bin")');
    expect(there?.files).toEqual([
      { source: "/two/three/a/data.bin", target: "assets/0-data.bin" },
      { source: "/two/three/../b/data.bin", target: "assets/1-data.bin" },
    ]);
  });

  test("the application owns the host and the units; an exported function is a method", () => {
    expectRust(withState(`
fn @add(_0:name: str) -> i32 role=function caps=[%main exclusive, %host exclusive] {
  eval rt host.log("add ", &_0) : unit
  eval rt seq.push(&mut cap(%main).unit(singleton<main>).cell(items), move _0) : unit
  return copy cap(%main).unit(singleton<main>).cell(count)
}
fn @first() -> str role=function retref=cap(%main) caps=[%main shared] {
  return &cap(%main).unit(singleton<main>).cell(items)[0i32]
}
// CHECK:      struct MainState {
// CHECK-NEXT:     count: i32,
// CHECK-NEXT:     items: Vec<microts::Text>,
// CHECK-NEXT:     title: Option<microts::Text>,
// CHECK:      pub struct App<H: microts::Host> {
// CHECK-NEXT:     pub host: H,
// CHECK-NEXT:     main: MainState,
// CHECK:      impl<H: microts::Host> App<H> {
// CHECK:          pub fn new(host: H) -> Self {
// CHECK-NEXT:         let mut app = Self {
// CHECK:              init(&mut app.main);
// CHECK:          pub fn add(&mut self, name: microts::Text) -> i32 {
// CHECK-NEXT:         add(&mut self.main, &mut self.host, name)
// CHECK:          pub fn first(&mut self) -> microts::Str<'_> {
// CHECK-NEXT:         first(&self.main)
// CHECK:      fn add(main: &mut MainState, host: &mut impl microts::Host, name: microts::Text) -> i32 {
// CHECK-NEXT:     host.log(microts::utf8(microts::lend(&microts::text::format((microts::lit("add "), &name)))));
// CHECK-NEXT:     main.items.push(name);
// CHECK-NEXT:     main.count
// CHECK:      fn first<'a>(main: &'a MainState) -> microts::Str<'a> {
// CHECK-NEXT:     &main.items[0]
`, "export fn add = @add\nexport fn first = @first"));
  });

  test("a reference to the only instance of a unit is the unit value", () => {
    expectRust(withState(`
fn @get(_0:self: unitref<main>) -> i32 role=function caps=[%main shared] {
  let _1:data: &unitdata<main> = ref cap(%main).unit(copy _0)
  return copy _1.cell(count)
}
fn @call() -> i32 role=function caps=[%main shared] {
  let _0: i32 = call @get(singleton<main>)
  return copy _0
}
// CHECK:      fn get(main: &MainState, self_: ()) -> i32 {
// CHECK-NEXT:     main.count
// CHECK:      get(main, ())
`));
  });
});

describe("functions", () => {
  test("a parameter is passed by its binding, and a returned reference has the lifetime of its source", () => {
    expectRust(functions(`
fn @pick(_0:xs: &[str], _1:out: &mut str, _2:own: [i32], _3:text: &str, _4:n: i32) -> str role=function retref=param(_0) {
  return &_0[copy _4]
}
// CHECK:      fn pick<'a>(
// CHECK-NEXT:     xs: &'a [microts::Text],
// CHECK-NEXT:     out: &mut microts::Text,
// CHECK-NEXT:     own: Vec<i32>,
// CHECK-NEXT:     text: microts::Str<'_>,
// CHECK-NEXT:     n: i32,
// CHECK-NEXT: ) -> microts::Str<'a> {
// CHECK-NEXT:   &xs[n as usize]
`));
  });

  test("a parameter that is written is mut, and a function without a value has no result type", () => {
    expectRust(functions(`
fn @count(mut _0:n: i32, _1:unchanged: i32) -> unit role=function {
  _0 = add copy _0, copy _1
}
fn @stop() -> never role=function {
  trap throw "no"
}
// CHECK: fn count(mut n: i32, unchanged: i32) {
// CHECK: fn stop() -> ! {
`));
  });
});

describe("the output as a whole", () => {
  test("names each allowed lint with its reason, and has no unsafe code", () => {
    const text = emitted(functions(""));
    expect(text.startsWith("//! Generated by the MicroTS compiler.\n#![allow(")).toBe(true);
    for (const attribute of text.match(/#!\[allow\([^]*?\)\]/g) ?? []) expect(attribute).toContain("reason = ");
    for (const word of ["warnings", "unsafe", "RefCell", "Rc<", "dyn "]) expect(text).not.toContain(word);
  });

  test("the text of an instance has the name in the source, and no private name", () => {
    const { program, types } = programOf(functions(`
class struct Job_1#0 of "Job" { name: str, "#steps": [str] }
anonymous struct Anonymous#1 of "(anonymous class)" { n: i32 }
struct Jobs { all: [Job_1], other: Anonymous }
fn @case_jobs() -> Jobs role=function {
  let _4: [str] = array<str>[]
  let _0: Job_1 = make struct Job_1 { name = "a", "#steps" = move _4 }
  let _1: [Job_1] = array<Job_1>[move _0]
  let _2: Anonymous = make struct Anonymous { n = 1i32 }
  let _3: Jobs = make struct Jobs { all = move _1, other = move _2 }
  return move _3
}
export fn case_jobs = @case_jobs
`));
    const { rustModule } = emitCaseUnit(program, types, { name: "sample", functions: ["case_jobs"], probes: [] });
    const directives = `
// CHECK:      impl microts::canon::Canon for Job1 {
// CHECK:      out.push_str("Job");
// CHECK-NEXT: ObjectWriter::new().field("name", &self.name).finish(out);
// CHECK:      impl microts::canon::Canon for Anonymous {
// CHECK-NOT:  push_str
// CHECK:      .field("n", &self.n)
// CHECK:      impl microts::canon::Canon for Jobs {
// CHECK-NOT:  push_str
// CHECK:      .field("all", &self.all)
`;
    const failures = formatFailures(fileCheck(directives, rustModule));
    expect(failures === "" ? "" : `${failures}\n\n${rustModule}`).toBe("");
  });

  test("the unit of a case calls methods of the application and reads its state", () => {
    const { program, types } = programOf(withState(`
fn @case_a() -> [str] role=function caps=[%main exclusive] {
  let _0: [str] = take cap(%main).unit(singleton<main>).cell(items)
  return move _0
}
fn @case_b() -> never role=function {
  trap throw "b"
}
`, "export fn case_a = @case_a\nexport fn case_b = @case_b\nexport state shown = items"));
    const unit = emitCaseUnit(program, types, { name: "sample", functions: ["case_a", "case_b"], probes: ["shown"] });
    expect({ ...unit, rustModule: "" }).toEqual({
      name: "sample",
      rustModule: "",
      files: [],
      setup: "App::new(*host)",
      entries: [
        { fn: "case_a", call: "state.case_a()" },
        { fn: "case_b", call: "{ let value: core::convert::Infallible = state.case_b(); value }" },
      ],
      probes: [{ name: "shown", read: "state.main.items" }],
    });
    expect(() => emitCaseUnit(program, types, { name: "sample", functions: ["case_c"], probes: [] })).toThrow('does not export the function "case_c"');
  });
});
