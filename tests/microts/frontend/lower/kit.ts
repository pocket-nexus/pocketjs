// Lowers TypeScript sources to HIR for the tests of the frontend.
//
//   const { text } = lowerSource(`export function f(): i32 { return 1; }`);
//   expectHir(text, `// CHECK: function f@1(): i32 {`);
//
// A construct that has to be rejected carries its marker in the source:
//
//   lowerRejected(`export const s = x ** 2; // @error MT2001 "**"`);
import { expect } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Session } from "../../../../microts/compiler/driver/session.ts";
import type { SourceHost } from "../../../../microts/compiler/driver/source-host.ts";
import { memorySourceHost } from "../../../../microts/compiler/driver/source-host.ts";
import { nodeSourceHost } from "../../../../microts/compiler/driver/source-host-node.ts";
import type { DialectHooks } from "../../../../microts/compiler/frontend/ts/hooks.ts";
import { lowerProgram } from "../../../../microts/compiler/frontend/ts/program.ts";
import { TYPES } from "../../../../microts/compiler/frontend/ts/tables.ts";
import type { HirDef, HirProgram } from "../../../../microts/compiler/hir/nodes.ts";
import { type HirPrintOptions, printDef, printProgram } from "../../../../microts/compiler/hir/print.ts";
import { verifyHir } from "../../../../microts/compiler/hir/verify.ts";
import { type Diagnostic, renderDiagnostic } from "../../../../microts/compiler/support/diag.ts";
import { createProgram, type TsProgram } from "../../../../microts/compiler/syntax/program.ts";
import { compareDiagnostics, parseMarkers } from "../../../../microts/compiler/testing/diag-markers.ts";
import { fileCheck, formatFailures } from "../../../../microts/compiler/testing/filecheck.ts";
import type { TypeInterner } from "../../../../microts/compiler/types/interner.ts";
import { JSX_TYPES, ROOT } from "../../syntax/fixtures.ts";

/** Exists only in the overlay; its parents are the repository, so specifiers resolve as in an app. */
const VIRTUAL = `${ROOT}/tests/microts/frontend/lower/virtual`;
const MAIN = "main.ts";

/** Makes the numeric types visible without an import in every source. One line, so that line numbers stay. */
const STD = `import type { Cap, Color, Deg, Ms, Px, f32, f64, i8, i16, i32, i64, u8, u16, u32, u64, usize } from "@pocketjs/framework/solid/std"; `;

export interface LowerSourceOptions {
  /** Default "main.ts". */
  readonly entry?: string;
  readonly hooks?: DialectHooks;
  /** Files of the program besides the entry and what it imports, such as a global `.d.ts`. */
  readonly roots?: readonly string[];
  /** Puts an import of the numeric types on the first line of the entry. Default: when `files` is one text. */
  readonly std?: boolean;
  readonly print?: HirPrintOptions;
}

export interface Lowered {
  readonly session: Session;
  /** With `error` nodes where something was rejected. */
  readonly program: HirProgram;
  readonly types: TypeInterner;
  readonly diagnostics: readonly Diagnostic[];
  /** The printed program. */
  readonly text: string;
  /** One definition, printed. Fails when the name is not unique. */
  def(name: string): string;
}

/**
 * Lowers the sources, which are the text of `main.ts` or a file name to text. A program
 * without errors has to pass the HIR verifier; so does one with errors, apart from its
 * `error` nodes. Fails on a problem of the verifier and on an error of TypeScript.
 */
export function lowerSource(files: string | Readonly<Record<string, string>>, options: LowerSourceOptions = {}): Lowered {
  const entry = options.entry ?? MAIN;
  const texts = typeof files === "string" ? { [entry]: files } : files;
  const withStd = options.std ?? typeof files === "string";
  const overlay = Object.entries(texts).map(([name, text]) => [`${VIRTUAL}/${name}`, withStd && name === entry ? STD + text : text]);
  const roots = [entry, ...(options.roots ?? [])].map((name) => `${VIRTUAL}/${name}`);
  const { session, program } = openProgram(VIRTUAL, roots, Object.fromEntries(overlay));
  return lowerFile(session, program, `${VIRTUAL}/${entry}`, options);
}

/** Lowers a source with `@error` markers and compares them with every diagnostic but the warnings. */
export function lowerRejected(source: string, options: LowerSourceOptions = {}): Lowered {
  const lowered = lowerSource(source, options);
  const report = compareMarkers(lowered, `${VIRTUAL}/${options.entry ?? MAIN}`, source);
  if (report !== "") throw new Error(report);
  return lowered;
}

/** The program of a source that must have no error. */
export function accepted({ program, diagnostics, session }: Lowered): HirProgram {
  const errors = diagnostics.filter((d) => d.severity === "error").map((d) => renderDiagnostic(d, session.sources));
  if (errors.length > 0) throw new Error(`the program is rejected:\n${errors.join("\n\n")}`);
  return program;
}

/** Matches printed HIR with FileCheck directives. */
export function expectHir(text: string, checks: string): void {
  const failures = formatFailures(fileCheck(checks, text));
  if (failures !== "") throw new Error(`${failures}\n\nthe input was:\n${text}`);
  expect(failures).toBe("");
}

/** "code line: text at the primary span" of each diagnostic. */
export function codes({ diagnostics, session }: Lowered): readonly string[] {
  return diagnostics.map(({ code, primary }) => {
    const { text } = session.sources.file(primary.file);
    return `${code} ${session.sources.lineColumn(primary).line}: ${text.slice(primary.start, primary.end)}`;
  });
}

// ------------------------------------------------------------------------------------
// Corpora
// ------------------------------------------------------------------------------------

export interface Corpus {
  /** Absolute paths of the entries. */
  readonly entries: readonly string[];
  /** Path below the directory of the corpus. */
  nameOf(entry: string): string;
  lower(entry: string): Lowered;
  /** What is wrong with the errors of a program that has markers; "" when they agree. */
  compareMarkers(lowered: Lowered, entry: string): string;
}

/** The entries of a directory of programs: each `main.ts` of a subdirectory, and each `.ts` file. One TypeScript program holds them all. */
export function openCorpus(directory: string): Corpus {
  const entries = readdirSync(directory)
    .sort()
    .flatMap((name) => (statSync(join(directory, name)).isDirectory() ? [join(directory, name, MAIN)] : name.endsWith(".ts") ? [join(directory, name)] : []));
  const { session, program } = openProgram(directory, entries, {});
  return {
    entries,
    nameOf: (entry) => entry.slice(directory.length + 1),
    lower: (entry) => lowerFile(session, program, entry, {}),
    compareMarkers: (lowered, entry) => compareMarkers(lowered, entry, program.sourceFile(entry)?.text ?? ""),
  };
}

// ------------------------------------------------------------------------------------
// Internals
// ------------------------------------------------------------------------------------

const disk: SourceHost = nodeSourceHost();

function openProgram(rootDir: string, roots: readonly string[], overlay: Readonly<Record<string, string>>): { readonly session: Session; readonly program: TsProgram } {
  // A session needs a component as its entry; a headless program has none.
  const component = `${rootDir}/App.tsx`;
  const session = new Session({
    app: { rootDir, entry: component, framework: "solid" },
    host: memorySourceHost({ [component]: "export {};", ...overlay }, { base: disk }),
  });
  return { session, program: createProgram(session, [...roots, JSX_TYPES]) };
}

function lowerFile(session: Session, tsProgram: TsProgram, file: string, { hooks, print }: LowerSourceOptions): Lowered {
  const before = session.diagnostics.count;
  const program = lowerProgram(session, tsProgram, { kind: "headless", file }, hooks ?? null);
  const types = session.table(TYPES);
  const diagnostics = session.diagnostics.all().slice(before);
  if (program === null) {
    throw new Error(`the source was not lowered:\n${diagnostics.map((d) => renderDiagnostic(d, session.sources)).join("\n\n")}`);
  }
  const hasErrors = diagnostics.some((d) => d.severity === "error");
  const issues = verifyHir(program, types, { allowErrors: hasErrors });
  const text = printProgram(program, types, print);
  if (issues.length > 0) {
    const shown = issues.slice(0, 5).map(({ rule, message, span }) => `${session.sources.format(span)} [${rule}] ${message}`);
    throw new Error(`the HIR verifier reports:\n${shown.join("\n")}\n\n${text}`);
  }
  return {
    session,
    program,
    types,
    diagnostics,
    text,
    def(name) {
      const [found, other] = [...program.defs].filter((def: HirDef) => def.name === name);
      if (found === undefined || other !== undefined) throw new Error(`${found === undefined ? "no definition" : "several definitions"} with the name ${name}`);
      return printDef(program, types, found.id, print);
    },
  };
}

function compareMarkers({ diagnostics, session }: Lowered, path: string, text: string): string {
  const [first] = diagnostics;
  const file = session.sources.fileByPath(path);
  if (file === undefined) return first === undefined ? "" : renderDiagnostic(first, session.sources);
  const errors = diagnostics.filter((d) => d.severity === "error");
  return compareDiagnostics(parseMarkers(text), errors, session.sources, file).report;
}
