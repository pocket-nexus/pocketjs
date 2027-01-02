import { describe, expect, test } from "bun:test";
import { lex } from "../../../microts/compiler/mir/lex.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { type FileId, idOf } from "../../../microts/compiler/support/ids.ts";
import { SourceMap } from "../../../microts/compiler/support/span.ts";
import { random } from "../support/random.ts";
import { coverageSample } from "./coverage.ts";

/** Marks the expected position in the input of a case. */
const MARK = "¦";

function errorsOf(text: string): string[] {
  const result = parseMir(text);
  return "errors" in result ? result.errors.map(formatParseError) : [];
}

/** Expects one error per mark, at the mark, with a message that contains the text. */
function expectErrors(marked: string, ...messages: readonly string[]): void {
  const parts = marked.split(MARK);
  const text = parts.join("");
  const sources = new SourceMap();
  const file = sources.addFile("case", text);
  let offset = 0;
  const positions = parts.slice(0, -1).map((part) => sources.position(file, (offset += part.length)));
  const result = parseMir(text);
  const errors = "errors" in result ? result.errors : [];
  expect(errors.map(({ line, column }) => ({ line, column }))).toEqual(positions);
  messages.forEach((message, i) => expect(errors[i]?.message).toContain(message));
  expect(errors.length).toBe(messages.length);
}

const HEADER = "mir phase=built dialect=solid";
const MAIN = "entry init=@f\nfn @f() -> unit role=entry {\n}";

/** Declarations next to a complete program. */
const decls = (text: string) => `${HEADER}\n${text}\n${MAIN}\n`;
/** A unit `u` with the signal `c`, and a declaration. */
const state = (text: string) =>
  decls(`cap %u unit u\nunit u {\n  kind module\n  storage singleton\n  cap %u\n  cells c\n  setup @f\n  dispose @f\n}\ncell c: i32 unit u kind plain\n${text}`);
/** The same with the lines of `f`. */
const stateBody = (text: string) => state("").replace("{\n}", `{\n  ${text}\n}`);
/** A reaction of the unit `u` with a line after its body. */
const reaction = (line: string) => state(`reaction r {\n  unit u\n  role memo\n  body @f\n  ${line}\n  dynamicDeps true\n  info solid firstRun=immediate explicitDeps=false defer=false\n}`);
const body = (text: string) => `${HEADER}\nentry init=@f\nfn @f(_0: i32, _1: bool) -> unit role=entry {\n  ${text}\n}\n`;

describe("the error of", () => {
  const cases: readonly (readonly [name: string, marked: string, message: string])[] = [
    // Characters and tokens
    ["an unknown character", body("eval ¦~1i32"), 'unexpected character "~"'],
    ["an open string", body('eval ¦"abc'), "the string is not closed on its line"],
    ["a wrong escape", body('eval ¦"\\q"'), "malformed string"],
    ["a wrong label", body("loop ¦'x {\n  }"), "expected a label such as 'l0"],
    // Header and entry
    ["an empty text", "¦", 'expected "mir", found the end of the text'],
    ["another phase", "mir phase=¦final dialect=solid\n", "expected a phase (built, tasks-lowered,"],
    ["a missing dialect", "mir phase=built¦\n", 'expected "dialect", found the end of the line'],
    ["a missing entry", `${HEADER}\n¦`, "expected an entry declaration, found the end of the text"],
    ["a second entry", `${HEADER}\n${MAIN}\n¦entry init=@f\n`, "the program has an entry already"],
    // Structure
    ["an unknown declaration", decls("¦interface A {}"), 'expected a declaration, found "interface"'],
    ["a class that is not a struct", decls("class ¦enum A {}"), 'expected "struct", found "enum"'],
    ["a word after a declaration", decls("struct A {} ¦B"), 'expected the end of the line, found "B"'],
    ["a brace without a partner", `${HEADER}\n${MAIN}\n¦}\n`, 'expected a declaration, found "}"'],
    ["a function without its closing brace", `${HEADER}\nentry init=@f\nfn @f() -> unit role=entry {\n¦fn @g() -> unit role=entry {\n}\n`, 'expected "}", found "fn"'],
    ["the last brace left out", `${HEADER}\nentry init=@f\nfn @f() -> unit role=entry ¦{\n  return\n`, '"{" has no matching "}"'],
    // References
    ["a wrong number in a declaration", decls("sum ¦A#1 cell-set {}"), "this is sum #0"],
    ["an unknown function", body("eval call ¦@g()"), 'unknown function "g"'],
    ["a number outside the table", body("eval call ¦@f#3()"), "there is no function #3"],
    ["a number with another name", body("eval call ¦@g#0()"), 'function #0 is named "f", not "g"'],
    ["an ambiguous name", decls("struct A {}\nstruct A { x: i32 }\nstatic s: ¦A = const 1"), 'more than one struct is named "A"'],
    ["an unknown capability", state("cap %x unit ¦v"), 'unknown unit "v"'],
    // Types
    ["an unknown type", body("let _2: ¦Foo"), 'unknown type "Foo"'],
    ["a type name of two kinds", decls("struct A {}\nsum A cell-set {}\nstatic s: ¦A = const 1"), '"A" names a struct and a sum'],
    ["a missing type", body("let _2: ¦= 1i32"), 'expected a type, found "="'],
    ["a negative length", body("let _2: [i32; ¦-1]"), "expected the length of a fixed array"],
    ["a capacity of an integer", body("let _2: cap<¦i32, 4>"), 'not to "int"'],
    ["a struct that contains itself", decls("struct A { b: B }\nstruct B { a: ¦A? }"), 'the struct "A" contains itself'],
    ["a field declared twice", decls("struct A { a: i32, ¦a: str }"), 'the field "a" is declared twice'],
    ["a second struct with the same fields", decls("struct A { a: i32 }\n¦struct B { a: i32 }"), 'the struct has the fields of "A"'],
    ["an enum without variants", decls("¦enum E {}"), "at least one variant"],
    ["an enum value used twice", decls("enum E { A = 0, B = ¦-0 }"), "has this value already"],
    ["a union with one member", decls('enum T { a = "a" }\nstruct A { kind: T }\n¦union U by kind { A = "a": A }'), "at least two members"],
    ["a union member without the tag", decls('enum T { a = "a" }\nstruct A { kind: T }\nunion U by kind { A = "a": A, B = "b": ¦A }'), 'the tag "b"'],
    ["an unknown sum origin", decls("sum S ¦closure {}"), "expected the origin of a sum (closure-set, cell-set, task-state, input-event)"],
    // State
    ["unit lines in another order", decls("cap %u unit u\nunit u {\n  ¦storage arena\n}"), 'expected "kind", found "storage"'],
    ["an unknown cell kind", state("cell d: i32 unit u kind ¦atom"), "expected the kind of a cell"],
    ["a reaction without its body", state("reaction r {\n  unit u\n  role effect\n  ¦dynamicDeps true\n}"), 'expected "body"'],
    ["a task state that is no sum", state("task t unit u fn @f result unit state ¦i32"), 'the state of a task is a sum, not "int"'],
    // Functions
    ["a missing role", `${HEADER}\nentry init=@f\nfn @f() -> unit¦\n`, 'expected "role", found the end of the line'],
    ["a local number left out", body("let _3: i32").replace("fn @f(_0: i32, _1: bool) -> unit role=entry {", "fn @f(_0: i32, _1: bool) -> unit role=entry ¦{"), "declares no _2"],
    ["a local declared in two ways", body("let _2: i32\n  let ¦_2: str"), "_2 is declared in another way before"],
    ["too few labels", body("loop 'l1 {\n  }").replace("role=entry", "role=entry labels=¦1"), "the function uses 2 labels"],
    // Statements
    ["an unknown statement", body("¦goto 'l0"), 'expected a statement, found "goto"'],
    ["two statements on a line", body("return ¦; return"), "expected a constant"],
    ["a loop without a label", body("loop ¦{\n  }"), "expected a label"],
    ["an unknown range", body("for 'l0 _2: i32 in ¦0i32 {\n  }"), 'expected "range", "reverse" or "each"'],
    ["an unknown pattern", body("match _0 {\n    ¦5 => {\n    }\n  }"), "expected a pattern (variant, some, none, const, default)"],
    ["an unknown trap reason", body("trap ¦assert"), "expected the reason of a trap"],
    // Rvalues, operands and places
    ["an unknown runtime operation", body("eval rt ¦math.sinh(read _0) : i32"), 'unknown runtime operation "math.sinh"'],
    ["a binary operator with one operand", body("eval add read _0¦"), 'expected ",", found the end of the line'],
    ["an untyped number", body("return 5¦"), "expected the type of the constant"],
    ["a fraction with an integer type", body("return 1.5¦i32"), "expected the type of the constant"],
    ["an unknown variant", decls('enum E { A = "a" }').replace("{\n}", "{\n  return E::¦B\n}"), 'the enum "E" has no variant "B"'],
    ["an undeclared local", body("return read ¦_7"), "the function declares no local _7"],
    ["a constant place", body("return read ¦5"), "expected a place"],
    ["a field of an integer", body("return read ¦_0.x"), '"field" does not apply to a place of kind "int"'],
    ["a cell without an instance", stateBody("return read cell(c¦)"), 'expected "@", found ")"'],
    // Nominal types: tags and boxes
    ["an enum value that is a word", decls("enum E { A = ¦yes }"), "expected the value of the variant: a string, a number or a truth value"],
    ["an enum value without a finite value", decls("enum E { A = ¦1e999 }"), "the value of the variant is a finite number"],
    ["an enum of both booleans", decls("¦enum E { A = true, B = false }"), "the enum of both booleans is the type bool"],
    ["a boolean tag that its member does not have", decls("enum T { t = true }\nstruct A { ok: T }\nunion U by ok { A = true: A, B = false: ¦A }"), "the tag false"],
    ["a number tag used twice", decls("enum T { t = 1 }\nstruct A { k: T }\nunion U by k { A = 1: A, B = ¦1: A }"), "the union has this tag already"],
    ["a flag of a struct field in a sum", decls("sum S closure-set { a { readonly ¦x: i32 } }"), 'expected ":", found "x"'],
    ["the storage of an unknown unit", body("let _2: unitdata<¦v>"), 'unknown unit "v"'],
    // Units, cells and reactions
    ["a unit with a parent", decls("cap %u unit u\nunit u {\n  kind row\n  ¦parent u via row\n}"), 'expected "storage", found "parent"'],
    ["a link that is no cell", decls("cap %u unit u\nunit u {\n  kind row\n  lexical u\n  link ¦x\n}"), 'unknown cell "x"'],
    ["an unknown row storage", state("cell d: i32 unit u kind rowItem(¦shared)"), "expected the storage of a row item (lent, owned)"],
    ["a reaction state without its reaction", state("cell d: i32 unit u kind reactionState¦"), 'expected "(", found the end of the line'],
    ["a dependency without an instance", reaction("reads c¦.x"), 'expected "@", found "."'],
    ["an unknown instance of a dependency", reaction("reads c@¦parent"), "expected where the instance of the cell is (self, up, singleton, dynamic)"],
    ["an ancestor without its distance", reaction("reads c@up¦"), 'expected "(", found the end of the line'],
    ["a position in a dependency", reaction("reads c@self[¦0]"), 'expected "*" or "length", found "0"'],
    ["a refresh that is no function", reaction("refresh ¦f"), 'expected "@", found "f"'],
    // Reference results
    ["a reference result of another kind", body("").replace("role=entry", "role=entry retref=¦static(s)"), "expected where the returned reference points (param, cap)"],
    ["a reference result into an undeclared local", body("").replace("role=entry", "role=entry retref=param(¦_2)"), "the function declares no local _2"],
    ["a reference result after the capabilities", body("").replace("role=entry", "role=entry caps=[] ¦retref=param(_0)"), 'expected the end of the line, found "retref"'],
    // Places
    ["an unknown access of a cell", stateBody("return read cell(c @ singleton<u>, ¦peek)"), "expected how the cell is accessed (tracked, untracked, raw)"],
    ["an instance that is not an atom", stateBody("return read ¦cell(c @ move _0)").replace("fn @f()", "fn @f(_0: unitref<u>)"), "a unit instance inside a place is a constant or an unprojected local"],
    ["an index that is not an atom", body("let _2: [i32]\n  return read ¦_2[read _2[0i32]]"), "an index inside a place is a constant or an unprojected local"],
    ["a field of a variant without its name", decls("sum S cell-set { a { x: i32 } }\nfn @g(_0: S) -> i32 role=function {\n  return read _0 as a::¦\n}"), "expected the name of a field, found the end of the line"],
    ["an unknown field of a variant", decls("sum S cell-set { a { x: i32 } }\nfn @g(_0: S) -> i32 role=function {\n  return read ¦_0 as a::y\n}"), 'the variant "S::a" has no field "y"'],
    // Statements and rvalues
    ["a replace without the new value", body("eval replace _0¦"), 'expected "with", found the end of the line'],
    ["a take of a constant", body("eval take ¦1i32"), 'expected a place, found "1"'],
    ["an unwrap without its trap", body("unwrap some (_2: i32) = _0¦"), 'expected "else", found the end of the line'],
    ["an unwrap with a block", body("unwrap some (_2: i32) = _0 else ¦{\n  }"), 'expected "trap", found "{"'],
    ["a bind without a local", body("match _0 {\n    some (¦x) => {\n    }\n  }"), "expected a local such as _0"],
    ["a bind with a field and no local", body("match _0 {\n    variant a (by = ¦by) => {\n    }\n  }"), "expected a local such as _0"],
    ["a word after the scrutinee", body("match _0 ¦total {\n  }"), 'expected "{", found "total"'],
    ["a sort with one element", body("sortBy _0 (_2: &i32¦) -> _3: i32 {\n  }"), 'expected ",", found ")"'],
    ["a sort without a result", body("sortBy _0 (_2: &i32, _3: &i32) ¦{\n  }\n  let _4: i32"), 'expected "->", found "{"'],
    ["a sort of a constant", body("sortBy ¦5 (_2: &i32, _3: &i32) -> _4: i32 {\n  }"), 'expected a place, found "5"'],
    ["a loop over a place without a mode", body("for 'l0 _2: i32 in each ¦_0 {\n  }"), 'unknown type "_0"'],
    ["a message that is no operand", body("trap throw ¦oops"), 'unknown type "oops"'],
    ["an unknown wait", body("eval await ¦timer(read _0)"), "expected what to wait for (frames, after,"],
  ];
  test.each(cases.map((entry) => [...entry] as const))("%s", (_name, marked, message) => expectErrors(marked, message));
});

describe("several errors", () => {
  test("one per function", () => {
    expectErrors(
      `${HEADER}\nentry init=@f\nfn @f() -> unit role=entry {\n  eval call ¦@x()\n}\nfn @g() -> unit role=function {\n  ¦oops\n}\n`,
      'unknown function "x"',
      "expected a statement",
    );
  });

  test("a wrong type is reported once, not at each use", () => {
    expectErrors(decls("struct A { b: B }\nstruct B { x: ¦X }\nstruct C { b: B? }"), 'unknown type "X"');
  });

  test("an error carries its span in the file of the options", () => {
    const file = idOf<FileId>(4);
    const text = body("eval call @nowhere()");
    const result = parseMir(text, { file });
    const start = text.indexOf("@nowhere");
    expect("errors" in result ? result.errors : []).toEqual([
      { line: 4, column: 13, message: 'unknown function "nowhere"', span: { file, start, end: start + 1 } },
    ]);
  });
});

describe("the parser does not throw", () => {
  test("on deep nesting", () => {
    const deep = (open: string, inner: string, close: string) => open.repeat(20_000) + inner + close.repeat(20_000);
    for (const text of [
      body(`let _2: ${deep("[", "i32", "]")}`),
      body(`return ${deep("read _0[", "0i32", "]")}`),
      body(`eval await ${deep("all(", "flush", ")")}`),
      body(deep("block {\n", "", "}\n")),
      decls(`static s: i32 = const ${deep("[", "1", "]")}`),
    ]) {
      expect(errorsOf(text)).toEqual([expect.stringContaining("nested deeper than 400 levels")]);
    }
  });

  test("on a text that ends anywhere", () => {
    const text = coverageText();
    for (let end = 0; end < text.length - 2; end += 7) parseMir(text.slice(0, end));
  });

  test("on tokens that are missing, repeated or moved", () => {
    const text = coverageText();
    const { tokens } = lex(text);
    const pick = random(1);
    const source = (index: number) => text.slice(tokens[index]?.start, tokens[index]?.end);
    let rejected = 0;
    for (let round = 0; round < 500; round++) {
      const at = pick(tokens.length);
      const token = tokens[at];
      if (token === undefined) continue;
      const other = source(pick(tokens.length));
      const between = [other, ` ${other} `, "", `${source(at)} ${source(at)}`][pick(4)] ?? "";
      if (errorsOf(text.slice(0, token.start) + between + text.slice(token.end)).length > 0) rejected++;
    }
    expect(rejected).toBeGreaterThan(300);
  });
});

function coverageText(): string {
  const { program, types } = coverageSample();
  return printProgram(program, types);
}
