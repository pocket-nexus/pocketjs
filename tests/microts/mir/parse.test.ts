import { describe, expect, test } from "bun:test";
import { MirBuilder, proj } from "../../../microts/compiler/mir/builder.ts";
import type { MirProgram, MirStmt } from "../../../microts/compiler/mir/nodes.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import { type FileId, type FnId, idOf } from "../../../microts/compiler/support/ids.ts";
import { SourceMap, Span } from "../../../microts/compiler/support/span.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { field, optional } from "../types/helpers.ts";
import { coverageSample } from "./coverage.ts";
import { programDifferences } from "./equal.ts";
import { randomMir } from "./random-mir.ts";
import { counterSample, pushSample, type Sample, SAMPLES } from "./samples.ts";

const ROUNDS = 500;

function parsed(text: string, file?: FileId): Sample {
  const result = parseMir(text, file === undefined ? {} : { file });
  if ("errors" in result) throw new Error(result.errors.map(formatParseError).join("\n"));
  return result;
}

function expectRoundTrip(sample: Sample): void {
  const text = printProgram(sample.program, sample.types);
  const again = parsed(text);
  expect(printProgram(again.program, again.types)).toBe(text);
  expect(programDifferences(sample, again)).toEqual([]);
}

/** A program with one function `f` that has the given body. */
function withBody(body: string): string {
  return `mir phase=built dialect=solid\nentry init=@f\nfn @f() -> unit role=entry {\n${body}\n}\n`;
}

function stmts(program: MirProgram): MirStmt[] {
  return [...program.fns].flatMap(({ body }) => {
    const found: MirStmt[] = [];
    if (body !== null) forEachStmt(body, (stmt) => found.push(stmt));
    return found;
  });
}

test("the two absences of an option are two types", () => {
  const text = "mir phase=built dialect=solid\nentry init=@f\nfn @f(_0:a: i32?, _1:b: i32?null, _2:c: [i32?null?]) -> unit role=entry {}\n";
  const again = parsed(text);
  const printed = printProgram(again.program, again.types);
  expect(printed).toContain("_0:a: i32?, _1:b: i32?null, _2:c: [i32?null?]");
  expectRoundTrip(again);
  const { types } = again;
  const params = [...again.program.fns].flatMap((fn) => [...fn.locals].map(({ ty }) => ty));
  expect(params).toEqual([
    types.option(types.i32),
    types.option(types.i32, "null"),
    types.array(types.option(types.option(types.i32, "null"))),
  ]);
});

describe("round trip", () => {
  for (const { name, build } of SAMPLES) test(`the sample "${name}"`, () => expectRoundTrip(build()));

  test("the coverage program", () => expectRoundTrip(coverageSample()));

  test("the coverage program with span comments", () => {
    const { program, types } = coverageSample();
    const again = parsed(printProgram(program, types, { spans: true }));
    expect(printProgram(again.program, again.types)).toBe(printProgram(program, types));
  });

  test(`${ROUNDS} random programs`, () => {
    for (let seed = 1; seed <= ROUNDS; seed++) {
      try {
        expectRoundTrip(randomMir(seed));
      } catch (e) {
        throw new Error(`seed ${seed}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  });

  test("the random programs have every kind of statement and rvalue", () => {
    const all = Array.from({ length: 50 }, (_, seed) => stmts(randomMir(seed + 1).program)).flat();
    const rvalues = all.flatMap((stmt) => rvalueOf(stmt)?.kind ?? []);
    expect([...new Set(all.map((stmt) => stmt.kind))].sort()).toEqual(
      ["assign", "block", "break", "continue", "eval", "forEach", "forRange", "if", "let", "loop", "match", "note", "return", "sortBy", "trap", "unwrap"],
    );
    expect([...new Set(rvalues)].sort()).toEqual(
      ["aggregate", "array", "await", "binary", "call", "cast", "clone", "ref", "replace", "rt", "take", "unary", "use"],
    );
  });

  test("names and fields whose text was ambiguous or incomplete", () => {
    const t = new TypeInterner();
    const b = new MirBuilder(t, "solid");
    // `&mut` before a type is the binding "mut", so a type "mut" is written in the long form.
    const mut = b.addStructOf(t.internShape([field("\u2028", t.i32), optional("x", t.never)]), "mut");
    b.addStructOf(t.internShape([field("\u2028", t.i32), optional("x", t.unit)]), "other");
    const init = b.addFn({ name: "f", role: "entry", params: [{ name: "", ty: mut }], ret: t.unit }, (f, x) => {
      f.fn.locals.get(x).binding = "ref";
    });
    const sample = { types: t, program: b.finish({ init }) };
    expect(printProgram(sample.program, t)).toContain('struct mut { "\\u2028": i32, optional x: never }');
    expect(printProgram(sample.program, t)).toContain("fn @f(_0: &struct mut#0)");
    expectRoundTrip(sample);
  });

  test("a sort of a field that has the name of a projection", () => {
    const t = new TypeInterner();
    const b = new MirBuilder(t, "solid");
    const names = ["inner", "unit", "cell"];
    const box = b.addStructOf(t.internShape(names.map((name) => field(name, t.array(t.i32)))), "Box");
    const init = b.addFn({ name: "f", role: "entry", params: [{ name: "box", ty: box, binding: "mut" }], ret: t.unit }, (f, x) => {
      for (const name of names) f.sortBy({ target: f.local(x, proj.field(name)), result: { ty: t.i32 } }, () => {});
    });
    const sample = { types: t, program: b.finish({ init }) };
    expect(printProgram(sample.program, t)).toContain("sortBy _0.unit (_4:a: &i32, _5:b: &i32) -> _6:order: i32 {");
    expectRoundTrip(sample);
  });

  test("binds of fields that have the name of a local or of a flag", () => {
    const text = `mir phase=owned dialect=solid

sum S task-state { a { mut: i32, _1: i32, boxed boxed: S } }

entry init=@f

fn @f(_0: &S) -> unit role=entry {
  match _0 exhaustive {
    variant a (mut = mut _1: i32, _1 = _2: i32, boxed = _3: &S) => {
    }
  }
}
`;
    const { program, types } = parsed(text);
    expect(printProgram(program, types)).toBe(text);
  });

  test("the number of a type is the position of its declaration", () => {
    const t = new TypeInterner();
    const b = new MirBuilder(t, "solid");
    t.internShape([field("unused", t.i32)]);
    for (const ty of [t.i32, t.str]) b.addStructOf(t.internShape([field("a", ty)]), "Twin");
    const init = b.addFn({ name: "f", role: "entry", ret: t.unit }, () => {});
    const sample = { types: t, program: b.finish({ init }) };
    expect(printProgram(sample.program, t)).toContain("struct Twin#0 { a: i32 }\nstruct Twin#1 { a: str }");
    expectRoundTrip(sample);
  });

  test("one seed gives one program", () => {
    const [a, b] = [randomMir(5), randomMir(5)];
    expect(programDifferences(a, b)).toEqual([]);
    expect(programDifferences(a, randomMir(6))).not.toEqual([]);
  });
});

describe("the structural comparison", () => {
  test("finds a changed statement, local, cell and entry", () => {
    const changed = counterSample();
    const increment = [...changed.program.fns].find((fn) => fn.name === "increment");
    increment?.body?.stmts.pop();
    const double = changed.program.fns.get(idOf(0));
    double.locals.get(idOf(1)).mutable = true;
    changed.program.entry.unmount = idOf<FnId>(0);
    expect(programDifferences(counterSample(), changed)).toEqual(["entry", "fn #0 main.doubled", "fn #2 increment"]);
  });

  const coverage = coverageSample();
  const text = printProgram(coverage.program, coverage.types);
  test.each([
    ["lexical View#1", "lexical row"],
    ["link link#0", "link link#1"],
    ["refresh @main.init", "refresh @refresh"],
    ["label#3@up(2)", "label#3@up(1)"],
    ["count@singleton", "count@self"],
    ["length[length]", "length[*]"],
    ["rowItem(lent)", "rowItem(owned)"],
    ["reactive(deep)", "reactive(shallow)"],
    ["reactionState(effect)", "computed(effect)"],
    ['boxed "the next"', '"the next"'],
    ["kind { On = true", 'kind { "on" = true'],
    ["Two = 2", "Two = 3"],
    ["retref=param(_0)", ""],
    ["retref=cap(%row)", "retref=cap(%main)"],
    [", untracked)", ")"],
    [", raw)", ", tracked)"],
    ["_4 as add::by", '_4 as add::"the next"'],
    ["match _2 exhaustive", "match _2"],
    ["(by = mut _7", "(mut _7"],
    ["trap assert-variant", "trap unreachable"],
    ['throw "no value"', "throw"],
    ["take _6", "read _6"],
    ['with "new"', 'with "old"'],
    ["animation(", "request("],
  ])("finds the edit of %s to %s", (before, after) => {
    const at = text.indexOf(before);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(programDifferences(coverage, parsed(text.replace(before, after)))).not.toEqual([]);
  });
});

describe("spans", () => {
  const source = `mir phase=built dialect=solid
entry init=@f
fn @f(_0:x: bool) -> unit role=entry {
  let _1: i32 = 1i32 // one
  if read _0 {
    return
  } else {
    _1 = 2i32
  }
}
`;

  test("a statement has the span of its text, a structured one of its head", () => {
    const sources = new SourceMap();
    sources.addFile("first.mir", "");
    const file = sources.addFile("test.mir", source);
    const { program } = parsed(source, file);
    expect(stmts(program).map(({ span }) => sources.text(span))).toEqual(["let _1: i32 = 1i32", "if read _0", "return", "_1 = 2i32"]);
    expect(stmts(program).map(({ span }) => sources.format(span))).toEqual(["test.mir:4:3", "test.mir:5:3", "test.mir:6:5", "test.mir:8:5"]);
    const fn = program.fns.get(idOf(0));
    expect(sources.text(fn.origin.span)).toBe("fn @f(_0:x: bool) -> unit role=entry");
    expect([...fn.locals].map(({ span }) => sources.text(span))).toEqual(["_0:x: bool", "_1: i32"]);
  });

  test("the head of an exhaustive match, of a sort and a whole unwrap", () => {
    const heads = ["match _0 exhaustive", "unwrap some (_1: i32) = _0 else trap assert-present", "sortBy _2 (_3: &i32, _4: &i32) -> _5: i32"];
    const [match, unwrap, sort] = heads;
    const text = withBody(`let _0: i32?\n${match} {\n}\n${unwrap}\nlet _2: [i32]\n${sort} {\n}`);
    const spans = stmts(parsed(text).program).map(({ span }) => text.slice(span.start, span.end));
    expect(spans).toEqual(["let _0: i32?", heads[0], heads[1], "let _2: [i32]", heads[2]]);
  });

  test("without a file option the text is file 0", () => {
    const [first] = stmts(parsed(source).program);
    expect(first?.span).toEqual(Span.of(idOf<FileId>(0), source.indexOf("let"), source.indexOf(" // one")));
  });
});

describe("text the printer does not write", () => {
  test("comments, blank lines and other indentation", () => {
    const { program, types } = pushSample();
    const text = printProgram(program, types);
    const noisy = text.split("\n").map((line) => `\t ${line.trimStart()}   // CHECK: ${line}\r\n  // CHECK-NEXT: "{\n`).join("\n");
    expect(printProgram(...args(parsed(noisy)))).toBe(text);
  });

  test("declarations in another order", () => {
    const { program, types } = counterSample();
    const text = printProgram(program, types);
    const [header = "", ...rest] = text.trimEnd().split("\n\n");
    const fns = rest.filter((part) => part.startsWith("fn"));
    const tables = rest.filter((part) => !part.startsWith("fn"));
    expect(printProgram(...args(parsed([header, ...fns, ...tables.reverse()].join("\n\n"))))).toBe(text);
  });

  test("structs declared after their use, without numbers", () => {
    const { program, types } = parsed(`mir phase=built dialect=solid
struct A { b: B?, list: List? }
struct B { x: i32 }
recursive struct List { boxed next: List?, a: A? }
entry init=@f
fn @f() -> A role=entry
`);
    expect([...program.types.structs.values()].map(({ name }) => name)).toEqual(["A", "B", "List"]);
    expect(printProgram(program, types)).toContain("recursive struct List#2 { boxed next: List?, a: A? }");
  });

  test("the structs of classes, whose source name can differ from the name of the layout", () => {
    const text = `mir phase=built dialect=solid

class struct Point#0 { x: i32 }
class struct Point_f64#1 of "Point" { x: f64, "#hidden": i32 }
anonymous struct Point2#2 of "(anonymous class)" { x: i32 }
struct Record { x: i32 }

entry init=@f

fn @f() -> Record role=entry
`;
    const { program, types } = parsed(text);
    const shapes = [...program.types.structs.keys()];
    expect(shapes.map((shape) => types.className(shape))).toEqual(["Point", "Point", null, null]);
    expect(shapes.map((shape) => types.isClass(shape))).toEqual([true, true, true, false]);
    expect(printProgram(program, types)).toBe(text);
  });

  test("the label count follows from the labels", () => {
    const { program } = parsed(withBody("loop 'l2 {\nbreak 'l2\n}"));
    expect(program.fns.get(idOf(0)).labelCount).toBe(3);
  });

  test("an empty block on one line", () => {
    const { program } = parsed(withBody("if true {} else {}\nblock {}"));
    expect(stmts(program).map(({ kind }) => kind)).toEqual(["if", "block"]);
  });

  test("a place before the declaration of its local, and a local declared twice", () => {
    const text = withBody("  _0 = 1i32\n  let _0: i32 = 2i32\n  let _0: i32 = 3i32");
    expect(stmts(parsed(text).program).map(({ kind }) => kind)).toEqual(["assign", "let", "let"]);
  });

  test("a place before the declarations of an arm, an unwrap and a sort", () => {
    const text = withBody(`  _0 = add read _1, read _4
  match _5 {
    some (_0: i32) => {
    }
  }
  unwrap some (_1: i32) = _5 else trap assert-present
  sortBy _6[read _1].list as a::b? (_2: &i32, _3: &i32) -> _4: i32 {
  }
  let _5: i32?
  let _6: [R]`).replace("entry init", "struct R { list: S }\nsum S cell-set { a { b: [i32]? } }\nentry init");
    expect(stmts(parsed(text).program).map(({ kind }) => kind)).toEqual(["assign", "match", "unwrap", "sortBy", "let", "let"]);
  });

  test("the access of a cell in full", () => {
    const { program, types } = counterSample();
    const text = printProgram(program, types);
    expect(printProgram(...args(parsed(text.replaceAll("@ read _0)", "@ read _0, tracked)"))))).toBe(text);
  });

  test("a type with a second spelling is interned in its one form", () => {
    const { program, types } = parsed(withBody("let _0: (i32, i32)\nlet _1: i32??\nlet _2: unit?\nlet _3: [str; 0]"));
    const tys = [...program.fns.get(idOf(0)).locals].map(({ ty }) => ty);
    expect(tys).toEqual([types.fixed(types.i32, 2), types.option(types.i32), types.unit, types.tuple([])]);
  });
});

function args({ program, types }: Sample): [Sample["program"], Sample["types"]] {
  return [program, types];
}
