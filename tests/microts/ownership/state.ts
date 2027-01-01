// The application state the tests of the ownership pass share: two module units with
// strings, arrays, an option and a sum. Every cell except `job` is exported. The functions
// that set the state up make no copies.

export const MAIN = "cap(%main).unit(singleton<main>)";
export const OTHER = "cap(%other).unit(singleton<other>)";

/** A program of the given functions around the state, in the phase "repr-selected". `exported` are the functions to run. */
export function stateProgram(fns: string, exported: readonly string[]): string {
  return `${DECLARATIONS(exported)}\n${fns}`;
}

const unit = (name: string, cells: readonly string[]) => `unit ${name} {
  kind module
  storage singleton
  cap %${name}
  cells ${cells.join(", ")}
  setup @${name}.setup
  dispose @${name}.dispose
}`;
const MAIN_CELLS = ["items", "current", "pick", "job", "count"];
const OTHER_CELLS = ["label", "archive"];
const TYPES: Readonly<Record<string, string>> = { items: "[Item]", current: "Item", pick: "Item?", job: "Job", count: "i32", label: "str", archive: "[Item]" };

const DECLARATIONS = (fns: readonly string[]) => `mir phase=repr-selected dialect=solid
struct Item { name: str, tags: [str], n: i32 }
sum Job task-state { Idle, Run { item: Item, left: i32 }, Done { text: str } }
cap %main unit main
cap %other unit other
cap %host host
${unit("main", MAIN_CELLS)}
${unit("other", OTHER_CELLS)}
${[...MAIN_CELLS, ...OTHER_CELLS].map((name) => `cell ${name}: ${TYPES[name]} unit ${MAIN_CELLS.includes(name) ? "main" : "other"} kind plain`).join("\n")}
${[...MAIN_CELLS, ...OTHER_CELLS].filter((name) => name !== "job").map((name) => `export state ${name} = ${name}`).join("\n")}
${fns.map((name) => `export fn ${name} = @${name}`).join("\n")}
entry init=@init
fn @init() -> unit role=entry {
  eval call @main.setup()
  eval call @other.setup()
}
fn @item(_0: str, _1: i32) -> Item role=function {
  let _2: str = rt text.format("#", read _0) : str
  let _5: str = rt text.format(read _0) : str
  let _3: [str] = array<str>[read _5, read _2]
  let _4: Item = make struct Item { name = read _0, tags = read _3, n = read _1 }
  return read _4
}
fn @main.setup() -> unitref<main> role=unit-setup {
  let _0: Item = call @item("a", 3i32)
  let _1: Item = call @item("b", 1i32)
  let _2: Item = call @item("c", 2i32)
  ${MAIN}.cell(items) = array<Item>[read _0, read _1, read _2]
  ${MAIN}.cell(current) = call @item("now", 5i32)
  let _3: Item = call @item("picked", 7i32)
  ${MAIN}.cell(pick) = make some Item? { read _3 }
  let _4: Item = call @item("job", 4i32)
  ${MAIN}.cell(job) = make sum Job::Run { item = read _4, left = 2i32 }
  ${MAIN}.cell(count) = 0i32
  return singleton<main>
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}
fn @other.setup() -> unitref<other> role=unit-setup {
  ${OTHER}.cell(label) = "label"
  let _0: Item = call @item("old", 9i32)
  let _1: Item = call @item("older", 8i32)
  ${OTHER}.cell(archive) = array<Item>[read _0, read _1]
  return singleton<other>
}
fn @other.dispose(_0: unitref<other>) -> unit role=unit-dispose {}`;
