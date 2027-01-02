// No file of the emitter but text-forms.ts depends on the Rust form of a text.
//
// The emitter is run with another text-forms.ts, in which the types of a text, its literals
// and every function on one have other names, a comparison is a call and a reference to a
// lent text is a borrow. Its output is checked by rustc against the crate in opaque.rs, which
// has those names and not the ones of the runtime, and whose texts are types without a method,
// an operator or a conversion. A form that another file writes meets the types of the crate at
// some place, and there is no list of forms it is compared with: rustc rejects what is not the
// form of the other text-forms.ts, in every program of the corpus and of this directory, and
// in one use of each operation of the runtime.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGE_OF_PHASE } from "../../../microts/compiler/driver/stages-mir.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { failureOf, HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";
import { cargoPath } from "../../../microts/compiler/testing/native.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { CORE, headlessCases } from "../conformance/corpus.ts";
import { deepCopiesProgram, linksProgram } from "./links.ts";
import { numbersProgram } from "./numbers.ts";
import { programOf } from "./observe.ts";
import { operationsProgram } from "./operations.ts";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const EMITTER = join(REPOSITORY, "microts/compiler/backend/rust");
const PROGRAMS = fileURLToPath(new URL("./programs/", import.meta.url));
/** The emitters and the crates of one run: two runs at a time do not share them. */
const OUTPUT = join(REPOSITORY, ".pocket-build/microts-conformance", `seam-${process.pid}`);

type Emitter = typeof import("../../../microts/compiler/backend/rust/emit.ts");

/** The edits that make the other text-forms.ts. Each text stands there once. */
const OTHER_FORMS: readonly (readonly [form: string, other: string])[] = [
  ['"microts::Text"', '"microts::opaque::Owned"'],
  ['"microts::Str"', '"microts::opaque::Lent"'],
  ['"microts::Cap"', '"microts::opaque::Short"'],
  ['"microts::lit"', '"microts::opaque::literal"'],
  ['"microts::lend"', '"microts::opaque::lend"'],
  ['"microts::lend_cap"', '"microts::opaque::lend_short"'],
  ['"microts::utf8"', '"microts::opaque::bytes"'],
  ['"microts::Text::from"', '"microts::opaque::copy"'],
  ['"microts::Text::new"', '"microts::opaque::empty"'],
  ['"microts::String"', '"microts::opaque::Buffer"'],
  ["ownedFrom = (str: Expr): Expr => call(CRATE.copy, str)", "ownedFrom = (str: Expr): Expr => call(CRATE.copy, call(CRATE.literal, str))"],
  ["givenInRust = (str: Expr): Expr => str", "givenInRust = (str: Expr): Expr => ref(str)"],
  ["equalTexts = (a: Expr, b: Expr): Expr => binary(a, \"==\", b)", 'equalTexts = (a: Expr, b: Expr): Expr => call("microts::opaque::same", a, b)'],
  ["hostLiteral = (str: Expr): Expr => str", 'hostLiteral = (str: Expr): Expr => call("microts::opaque::bytes_literal", str)'],
];

/** The emitter with other forms: a copy of its directory. `edit` changes a file of it further. */
async function emitterWith(name: string, edit: (file: string, text: string) => string = (_, text) => text): Promise<Emitter> {
  const directory = join(OUTPUT, name);
  mkdirSync(directory, { recursive: true });
  for (const file of readdirSync(EMITTER).filter((entry) => entry.endsWith(".ts"))) {
    let text = readFileSync(join(EMITTER, file), "utf8");
    if (file === "text-forms.ts") {
      for (const [form, other] of OTHER_FORMS) {
        expect(text.split(form)).toHaveLength(2);
        text = text.replace(form, () => other);
      }
    }
    // The imports of the rest of the compiler lead to the one that runs.
    writeFileSync(join(directory, file), edit(file, text).replaceAll('from "../../', `from "${join(REPOSITORY, "microts/compiler")}/`));
  }
  return await import(join(directory, "emit.ts"));
}

interface Source {
  readonly name: string;
  readonly mir: MirProgram;
  readonly types: TypeInterner;
  readonly directory: string;
}

function backendPrograms(): readonly Source[] {
  const texts: readonly (readonly [name: string, text: string])[] = [
    ["deep-copies", deepCopiesProgram()],
    ["links", linksProgram()],
    ["numbers", numbersProgram()],
    ["operations", operationsProgram()],
    ...readdirSync(PROGRAMS).filter((file) => file.endsWith(".mir")).sort().map((file) => [file.slice(0, -".mir".length), readFileSync(PROGRAMS + file, "utf8")] as const),
  ];
  return texts.map(([name, text]) => {
    const { program, types } = programOf(text);
    return { name: `backend-${name}`, mir: program, types, directory: PROGRAMS };
  });
}

function corpusPrograms(): readonly Source[] {
  const cases = headlessCases.filter(({ pending }) => pending === undefined);
  const programs = new HeadlessPrograms(CORE.directory, cases.map(({ entry }) => entry));
  return cases.map(({ name, entry, directory }) => {
    const compilation = programs.compile(entry, { verify: false, stopAfter: STAGE_OF_PHASE.owned });
    const { mir, types } = compilation.products;
    if (mir === undefined || types === undefined) throw new Error(failureOf(compilation) ?? "no MIR");
    return { name, mir, types, directory };
  });
}

/** What rustc reports for the output of an emitter: the files with an error, each with its first one. */
async function rejected(project: string, sources: readonly Source[], { emitModule }: Emitter): Promise<ReadonlyMap<string, string>> {
  const directory = join(OUTPUT, project);
  mkdirSync(join(directory, "src"), { recursive: true });
  const modules: string[] = [];
  for (const { name, mir, types, directory: assetRoot } of sources) {
    const module = `case_${name.replaceAll("-", "_")}`;
    modules.push(`mod ${module};\n`);
    const fns = mir.exports.flatMap((item) => (item.kind === "fn" ? [mir.fns.get(item.fn).ret] : []));
    const { text, files } = emitModule(mir, types, { assetRoot, canon: fns });
    writeFileSync(join(directory, "src", `${module}.rs`), `#![allow(warnings)]\n${text}`);
    for (const { source, target } of files) {
      const copy = join(directory, "src", target);
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(source, copy);
    }
  }
  writeFileSync(join(directory, "src/lib.rs"), readFileSync(new URL("./opaque.rs", import.meta.url), "utf8") + modules.join(""));
  copyFileSync(join(REPOSITORY, "Cargo.lock"), join(directory, "Cargo.lock"));
  writeFileSync(join(directory, "Cargo.toml"), `[package]
name = "microts-seam-${project}"
version = "0.0.0"
edition = "2024"
publish = false

[workspace]

[dependencies]
runtime = { package = "microts-next", path = ${JSON.stringify(join(REPOSITORY, "engine/microts-next"))}, features = ["canon"] }
`);
  const child = Bun.spawn([cargoPath() ?? "cargo", "check", "--message-format=json", "--target-dir", join(OUTPUT, "cargo-target")], {
    cwd: directory,
    env: { ...process.env, CARGO_TERM_COLOR: "never" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const errors = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    const message: CargoMessage = JSON.parse(line);
    if (message.reason !== "compiler-message" || message.message?.level !== "error") continue;
    const file = message.message.spans.find(({ is_primary }) => is_primary)?.file_name ?? "the project";
    if (!errors.has(file)) errors.set(file, message.message.rendered ?? message.message.message);
  }
  if (child.exitCode !== 0 && errors.size === 0) errors.set("the project", stderr);
  return errors;
}

interface CargoMessage {
  readonly reason: string;
  readonly message?: { readonly level: string; readonly message: string; readonly rendered?: string; readonly spans: readonly { readonly file_name: string; readonly is_primary: boolean }[] };
}

describe.skipIf(cargoPath() === undefined)("the forms of a text", () => {
  let sources: readonly Source[] = [];
  /** Programs that have every form between them. */
  let few: readonly Source[] = [];

  beforeAll(() => {
    sources = [...backendPrograms(), ...corpusPrograms()];
    few = sources.filter(({ name }) => name.startsWith("backend-") || name === "conversions-explicit");
  }, 120_000);

  afterAll(() => rmSync(OUTPUT, { recursive: true, force: true }));

  /** One form in one other file, each written in another way of the language. */
  const LEAKS: readonly (readonly [what: string, file: string, right: string, wrong: string])[] = [
    ["the name of the type", "emit-types.ts", "return lentType(lifetime);", 'return rust.path("microts::Str", arg.lifetime(lifetime ?? "_"));'],
    ["a type of the language", "emit-types.ts", "return lentType(lifetime);", "return rust.ref(rust.str, lifetime);"],
    ["the name of a constructor", "emit-const.ts", 'return literal(value.value, "owned");', 'return call("microts::Text::from", lit.str(value.value));'],
    ["a literal", "emit-const.ts", 'return literal(value.value, "owned");', "return lit.str(value.value);"],
    ["a method", "emit-rvalue.ts", "copiedText(operands.borrow(operand.place))", '{ kind: "methodCall", receiver: operands.borrow(operand.place), name: "to_owned", typeArgs: [], args: [] }'],
    ["an operator", "runtime-abi.ts", '"text.eq": fn("text::eq")', '"text.eq": emit((site) => ({ kind: "binary", op: "==", left: site.arg(0), right: site.arg(1) }))'],
    ["a pattern", "emit-pattern.ts", "return textPattern(texts, scope.tested());", 'return pat.or(texts.map((text) => text.toWellFormed()).map((value) => pat.constant({ kind: "lit", lit: { kind: "str", value } })));'],
    ["a conversion the compiler of Rust adds", "emit-place.ts", "return lentCapped(via === \"direct\" ? expr : deref(expr));", 'return ref(via === "direct" ? expr : deref(expr));'],
  ];
  test.each(LEAKS)("%s in another file is rejected", async (what, file, right, wrong) => {
    const name = `leak-${LEAKS.findIndex(([other]) => other === what)}`;
    const emitter = await emitterWith(`emitter-${name}`, (each, text) => {
      if (each !== file) return text;
      expect(text.split(right)).toHaveLength(2);
      return text.replace(right, () => wrong);
    });
    const errors = await rejected(name, few, emitter);
    // Each of them is an error of a generated module.
    expect([...errors.keys()].filter((at) => at.startsWith("src/case_")).length).toBeGreaterThan(0);
  }, 300_000);

  test("another module for them is enough for other texts", async () => {
    expect(Object.fromEntries(await rejected("all", sources, await emitterWith("emitter")))).toEqual({});
  }, 300_000);
});
