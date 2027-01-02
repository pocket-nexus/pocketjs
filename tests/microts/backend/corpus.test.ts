// The form of the Rust output over the whole corpus: what a person who writes for a
// microcontroller would object to is searched for in the syntax tree the emitter builds.

import { describe, expect, test } from "bun:test";
import { assign, block, call, closure, forLoop, ifElse, letMut, letStmt, lit, loop, method, pat, path, ref, stmt, tuple } from "../../../microts/compiler/backend/rust/build.ts";
import { fn } from "../../../microts/compiler/backend/rust/build-item.ts";
import { copiedText } from "../../../microts/compiler/backend/rust/text-forms.ts";
import type { Block, Item } from "../../../microts/compiler/backend/rust/ast.ts";
import { emitModule, type EmittedModule } from "../../../microts/compiler/backend/rust/emit.ts";
import { STAGE_OF_PHASE } from "../../../microts/compiler/driver/stages-mir.ts";
import type { MirFn, MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { forEachRvalue } from "../../../microts/compiler/mir/walk.ts";
import { failureOf, HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { CORE, headlessCases } from "../conformance/corpus.ts";
import { bodiesOf, type Body, builtToBeAdded, clonesIn, closureValues, COPIES, detours, forbidden, lateValues, looseLoops, renames } from "./rules.ts";

interface Output {
  readonly mir: MirProgram;
  readonly types: TypeInterner;
  readonly rust: EmittedModule;
  readonly bodies: readonly Body[];
}

const cases = headlessCases.filter(({ pending }) => pending === undefined);
const programs = new HeadlessPrograms(CORE.directory, cases.map(({ entry }) => entry));
const outputs = new Map<string, Output>();

function outputOf(name: string): Output {
  let output = outputs.get(name);
  if (output === undefined) {
    const testCase = cases.find((other) => other.name === name);
    if (testCase === undefined) throw new Error(`no case ${name}`);
    const compilation = programs.compile(testCase.entry, { verify: false, stopAfter: STAGE_OF_PHASE.owned });
    const { mir, types } = compilation.products;
    if (mir === undefined || types === undefined) throw new Error(failureOf(compilation) ?? "no MIR");
    const rust = emitModule(mir, types, { assetRoot: testCase.directory });
    outputs.set(name, (output = { mir, types, rust, bodies: bodiesOf(rust.file.items) }));
  }
  return output;
}

/** The places of every function that break a rule. */
const broken = ({ bodies }: Output, rule: (body: Body) => readonly string[]): readonly string[] => bodies.flatMap((body) => rule(body).map((place) => `${body.name}: ${place}`));

/** The variable of a local without a name. A variable of the source can have this name as well, which the rules then hold to the same. */
const isTemporary = (name: string): boolean => /^t(_\d+)?$/.test(name);

/** The clones a MIR function asks for, and the texts it builds of one string. */
function clonesOf(fn: MirFn, types: TypeInterner): { readonly values: number; readonly texts: number } {
  let values = 0;
  let texts = 0;
  forEachRvalue(fn, (value) => {
    if (value.kind === "rt" && value.op === "text.format" && value.args.length === 1) texts++;
    if (value.kind !== "clone" || value.value.kind === "const") return;
    if (types.get(value.value.place.ty).kind === "str") texts++;
    else values++;
  });
  return { values, texts };
}

describe.each(cases.map(({ name }) => name))("%s", (name) => {
  test("has the form a person would write", () => {
    const output = outputOf(name);
    const declared = new Set(output.rust.file.items.flatMap((item) => (item.kind === "struct" || item.kind === "enum" ? [item.name] : [])));
    expect({
      forbidden: broken(output, (body) => forbidden(body, declared)),
      closures: broken(output, closureValues),
      loops: broken(output, looseLoops),
      renames: broken(output, (body) => renames(body, isTemporary)),
      late: broken(output, lateValues),
      detours: broken(output, detours),
      added: broken(output, builtToBeAdded),
    }).toEqual({ forbidden: [], closures: [], loops: [], renames: [], late: [], detours: [], added: [] });
  });

  test("clones what the program clones and nothing else", () => {
    const { mir, types, rust, bodies } = outputOf(name);
    const allowed = new Map(Array.from(mir.fns, (fn) => [rust.context.names.fn(fn.id), clonesOf(fn, types)] as const));
    const extra = bodies.filter((body) => {
      if (COPIES.has(body.trait ?? "")) return false;
      const { values, texts } = allowed.get(body.name) ?? { values: 0, texts: 0 };
      const found = clonesIn(body);
      return found.values > values || found.texts > texts || found.values + found.texts + found.elements > values + texts;
    });
    expect(extra.map((body) => body.name)).toEqual([]);
  });
});

describe("the rules find what they are for", () => {
  const body = (...stmts: Parameters<typeof block>[0]): Body => {
    const [only] = bodiesOf([fn("f", [], block(stmts)) satisfies Item]);
    if (only === undefined) throw new Error("no body");
    return only;
  };
  const exit: Block = block([stmt({ kind: "break", label: null, value: null })]);

  test("one of each", () => {
    expect(forbidden(body(letStmt("a", call("core::cell::RefCell::new", lit.int(1)))))).not.toEqual([]);
    expect(closureValues(body(letStmt("a", closure([], lit.int(1)))))).not.toEqual([]);
    expect(closureValues(body(stmt(method(path("a"), "map", closure(["x"].map((x) => ({ kind: "ident", name: x, byRef: false, mutable: false, sub: null }) as const), path("x"))))))).toEqual([]);
    expect(looseLoops(body(stmt(loop(block([stmt(ifElse(path("done"), exit)), stmt(call("work"))])))))).not.toEqual([]);
    expect(renames(body(letStmt("t_1", path("a"))), isTemporary)).not.toEqual([]);
    expect(renames(body(letMut("a", lit.int(1)), letStmt("t_1", path("a"))), isTemporary)).toEqual([]);
    const text = call("microts::text::format", tuple(ref(path("a")), lit.str("b")));
    expect(builtToBeAdded(body(stmt(assign(path("a"), text)), stmt(call("microts::text::append", path("s"), tuple(ref(text))))))).toHaveLength(2);
    expect(builtToBeAdded(body(stmt(call("microts::seq::splice", path("a"))), stmt(forLoop(pat.bind("x"), method(path("a"), "iter"), block([stmt(method(path("b"), "push", path("x")))])))))).toHaveLength(2);
    expect(clonesIn(body(stmt(method(path("a"), "clone")), stmt(copiedText(path("b")))))).toEqual({ values: 1, texts: 1, elements: 0 });
    expect(clonesIn(body(stmt(method(method(path("a"), "iter"), "cloned"))))).toEqual({ values: 0, texts: 0, elements: 1 });
  });
});
