// Discovery of conformance cases.
//
// A suite is a directory; each of its subdirectories is a case with one entry file. The
// entry of a headless case (main.ts) is parsed, not run, so the names, the order and the
// markers of its functions are those of the source text.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import ts from "typescript";

const HEADLESS_ENTRY = "main.ts";
const VIEW_ENTRIES = ["App.tsx", "App.vue"] as const;
const TAPE = "tape.json";
const FUNCTION_PREFIX = "case_";
const PROBES = "probes";

/** A comment above a case function that exempts it from comparison with the guest. */
export type CaseMarker =
  /** The guest does not call the function. `reason` is empty when the marker gives none. */
  | { readonly kind: "native-only"; readonly reason: string }
  /** The guest calls the function; its observations are reported and not compared. */
  | { readonly kind: "differs"; readonly reason: string };

export interface CaseFunction {
  readonly name: string;
  readonly marker?: CaseMarker;
}

interface CaseFiles {
  /** Directory name, unique in the suite. */
  readonly name: string;
  readonly directory: string;
  /** Absolute path of the entry file. */
  readonly entry: string;
  /** Absolute path of the input tape. */
  readonly tape?: string;
}

/** Zero-parameter functions called once each, in the order of `functions`. */
export interface HeadlessCase extends CaseFiles {
  readonly kind: "headless";
  readonly functions: readonly CaseFunction[];
  /** Exported variables read after each call. */
  readonly probes: readonly string[];
}

/** A component that is mounted and driven by the tape. */
export interface ViewCase extends CaseFiles {
  readonly kind: "view";
}

export type ConformanceCase = HeadlessCase | ViewCase;

/** A case directory that does not follow the format. */
export class CaseFormatError extends Error {
  override readonly name = "CaseFormatError";
}

export interface CaseProblem {
  readonly name: string;
  readonly message: string;
}

export interface Suite {
  readonly name: string;
  readonly directory: string;
  /** Sorted by name. */
  readonly cases: readonly ConformanceCase[];
  /** Case directories that could not be loaded. */
  readonly problems: readonly CaseProblem[];
}

export function discoverSuite(suiteDirectory: string): Suite {
  const directory = resolve(suiteDirectory);
  const names = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const cases: ConformanceCase[] = [];
  const problems: CaseProblem[] = [];
  // Case names with "-" and "_" made equal, as in the Rust module names of the native runner.
  const taken = new Map<string, string>();
  for (const name of names) {
    try {
      const loaded = loadCase(join(directory, name));
      const key = name.replaceAll("-", "_");
      const other = taken.get(key);
      if (other !== undefined) throw new CaseFormatError(`case "${name}" and case "${other}" must differ in more than "-" and "_"`);
      taken.set(key, name);
      cases.push(loaded);
    } catch (error) {
      if (!(error instanceof CaseFormatError)) throw error;
      problems.push({ name, message: error.message });
    }
  }
  return { name: basename(directory), directory, cases, problems };
}

/** Throws `CaseFormatError` when the directory is not a well-formed case. */
export function loadCase(caseDirectory: string): ConformanceCase {
  const directory = resolve(caseDirectory);
  const name = basename(directory);
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) {
    throw new CaseFormatError(`case directory "${name}" must be lowercase letters, digits, "-" and "_", starting with a letter`);
  }
  const entries = [HEADLESS_ENTRY, ...VIEW_ENTRIES].filter((file) => existsSync(join(directory, file)));
  const [entryName, ...others] = entries;
  if (entryName === undefined || others.length > 0) {
    throw new CaseFormatError(
      `case "${name}" must have exactly one of ${[HEADLESS_ENTRY, ...VIEW_ENTRIES].join(", ")}; found ${entries.join(", ") || "none"}`,
    );
  }
  const entry = join(directory, entryName);
  const tape = join(directory, TAPE);
  const files: CaseFiles = { name, directory, entry, ...(existsSync(tape) ? { tape } : {}) };
  if (entryName !== HEADLESS_ENTRY) return { kind: "view", ...files };
  return { kind: "headless", ...files, ...parseHeadlessEntry(entry, readFileSync(entry, "utf8")) };
}

export interface HeadlessEntry {
  readonly functions: readonly CaseFunction[];
  readonly probes: readonly string[];
}

/** Reads the case functions and the probe list from the text of an entry file. */
export function parseHeadlessEntry(path: string, text: string): HeadlessEntry {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const functions: CaseFunction[] = [];
  const exported = new Set<string>();
  let probeList: ts.VariableDeclaration | undefined;

  const addFunction = (name: string, statement: ts.Statement, fn: ts.Node): void => {
    checkCaseFunction(name, fn, file);
    const marker = markerAbove(statement, file);
    functions.push(marker === undefined ? { name } : { name, marker });
  };

  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && isExported(statement)) {
      const name = statement.name?.text;
      if (!name?.startsWith(FUNCTION_PREFIX)) continue;
      if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
        fail(file, statement, `"${name}" must be exported by its name, not as the default export`);
      }
      if (statement.body === undefined) fail(file, statement, `"${name}" must be one declaration with a body`);
      addFunction(name, statement, statement);
    } else if (ts.isVariableStatement(statement) && isExported(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of boundNames(declaration.name)) {
          exported.add(name);
          if (name === PROBES) probeList = declaration;
          if (name.startsWith(FUNCTION_PREFIX)) addFunction(name, statement, declaration.initializer ?? declaration);
        }
      }
    } else if (ts.isExportDeclaration(statement) && statement.exportClause === undefined) {
      fail(file, statement, '"export *" is not allowed in the entry, because case functions it exports would not be called');
    } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const { name } of statement.exportClause.elements) {
        exported.add(name.text);
        if (name.text === PROBES) fail(file, name, `"${PROBES}" must be exported where it is declared`);
        if (name.text.startsWith(FUNCTION_PREFIX)) {
          fail(file, name, `"${name.text}" must be exported where it is declared, because its position defines the call order`);
        }
      }
    }
  }
  if (functions.length === 0) fail(file, file, `the entry exports no function whose name starts with "${FUNCTION_PREFIX}"`);
  return { functions, probes: probeList === undefined ? [] : readProbes(probeList, exported, file) };
}

function checkCaseFunction(name: string, fn: ts.Node, file: ts.SourceFile): void {
  if (!ts.isFunctionDeclaration(fn) && !ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) {
    fail(file, fn, `"${name}" must be a function declaration or a function expression`);
  }
  if (fn.parameters.length > 0) fail(file, fn, `"${name}" must have no parameters`);
  const async = fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
  if (async || fn.asteriskToken !== undefined) {
    fail(file, fn, `"${name}" must be a synchronous function, because its result is observed when it returns`);
  }
}

function readProbes(declaration: ts.VariableDeclaration, exported: ReadonlySet<string>, file: ts.SourceFile): readonly string[] {
  let list = declaration.initializer;
  while (list !== undefined && (ts.isAsExpression(list) || ts.isSatisfiesExpression(list))) list = list.expression;
  if (list === undefined || !ts.isArrayLiteralExpression(list)) {
    fail(file, declaration, `"${PROBES}" must be an array literal of string literals`);
  }
  return list.elements.map((element) => {
    if (!ts.isStringLiteralLike(element)) fail(file, element, `"${PROBES}" must be an array literal of string literals`);
    if (!exported.has(element.text)) fail(file, element, `probe "${element.text}" is not an exported variable of the entry`);
    return element.text;
  });
}

/** The marker in the block of comment lines that ends on the line before the statement. */
function markerAbove(statement: ts.Statement, file: ts.SourceFile): CaseMarker | undefined {
  const text = file.text;
  const lineOf = (position: number): number => file.getLineAndCharacterOfPosition(position).line;
  const ranges = ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? [];
  let found: CaseMarker | undefined;
  let below = lineOf(statement.getStart(file));
  for (const range of [...ranges].reverse()) {
    if (lineOf(range.end) !== below - 1) break;
    below = lineOf(range.pos);
    if (range.kind !== ts.SyntaxKind.SingleLineCommentTrivia) continue;
    const marker = parseMarker(text.slice(range.pos + 2, range.end).trim(), statement, file);
    if (marker === undefined) continue;
    if (found !== undefined) fail(file, statement, "a case function takes one marker");
    found = marker;
  }
  return found;
}

function parseMarker(comment: string, statement: ts.Statement, file: ts.SourceFile): CaseMarker | undefined {
  for (const kind of ["native-only", "differs"] as const) {
    const tag = `@${kind}`;
    if (!comment.startsWith(tag)) continue;
    const reason = comment.slice(tag.length);
    if (kind === "native-only" && reason === "") return { kind, reason };
    if (!reason.startsWith(":") || reason.slice(1).trim() === "") {
      fail(file, statement, `the marker must give a reason: "// ${tag}: <reason>"`);
    }
    return { kind, reason: reason.slice(1).trim() };
  }
  return undefined;
}

function isExported(statement: ts.FunctionDeclaration | ts.VariableStatement): boolean {
  return statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function boundNames(name: ts.BindingName): readonly string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)));
}

function fail(file: ts.SourceFile, node: ts.Node, message: string): never {
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
  throw new CaseFormatError(`${file.fileName}:${line + 1}:${character + 1}: ${message}`);
}
