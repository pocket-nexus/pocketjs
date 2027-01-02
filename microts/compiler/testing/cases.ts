// Discovery of conformance cases.
//
// A suite is a directory; each of its subdirectories is a case with one entry file. The
// entry of a headless case (main.ts) is parsed, not run, so the names, the order and the
// markers of its functions are those of the source text.
//
// The file pending.json of a suite lists the cases the compiler does not compile yet. It maps
// the name of the case directory to the reason. Such a case is an ordinary case for the guest.
//
// The framework of a headless case follows from the imports of its modules.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import ts from "typescript";
import type { FrameworkId } from "../driver/app-config.ts";
import { WELL_KNOWN_MODULES } from "../syntax/wellknown-modules.ts";
import { type NotForced, notForcedMarker, refuseNotForced } from "./not-forced.ts";

const HEADLESS_ENTRY = "main.ts";
const VIEW_ENTRIES = ["App.tsx", "App.vue"] as const;
const TAPE = "tape.json";
const FUNCTION_PREFIX = "case_";
const PROBES = "probes";
const PENDING = "pending.json";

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
  /** Why the compiler does not compile the case yet, from the pending list of the suite. */
  readonly pending?: string;
}

/** Zero-parameter functions called once each, in the order of `functions`. */
export interface HeadlessCase extends CaseFiles {
  readonly kind: "headless";
  /**
   * The framework whose frame loop calls the functions, one frame for each. Absent when no module
   * of the case imports one: the functions are then called without a frame loop.
   */
  readonly framework?: FrameworkId;
  readonly functions: readonly CaseFunction[];
  /** Exported variables read after each call. */
  readonly probes: readonly string[];
  readonly notForced?: NotForced;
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
  /** Case directories that could not be loaded, and entries of the pending list that name no case. */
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
  const pending = readPending(directory, problems);
  // Case names with "-" and "_" made equal, as in the Rust module names of the native runner.
  const taken = new Map<string, string>();
  for (const name of names) {
    try {
      const loaded = loadCase(join(directory, name));
      const key = name.replaceAll("-", "_");
      const other = taken.get(key);
      if (other !== undefined) throw new CaseFormatError(`case "${name}" and case "${other}" must differ in more than "-" and "_"`);
      taken.set(key, name);
      const reason = pending.get(name);
      cases.push(reason === undefined ? loaded : { ...loaded, pending: reason });
    } catch (error) {
      if (!(error instanceof CaseFormatError)) throw error;
      problems.push({ name, message: error.message });
    }
  }
  for (const name of pending.keys()) {
    if (!names.includes(name)) problems.push({ name, message: `${PENDING} names "${name}", which is not a directory of the suite` });
  }
  return { name: basename(directory), directory, cases, problems };
}

/** The reason of each pending case, by directory name. A suite without the file has none. */
function readPending(directory: string, problems: CaseProblem[]): ReadonlyMap<string, string> {
  const pending = new Map<string, string>();
  const path = join(directory, PENDING);
  if (!existsSync(path)) return pending;
  let list: unknown;
  try {
    list = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    problems.push({ name: PENDING, message: `${path}: ${error instanceof Error ? error.message : String(error)}` });
    return pending;
  }
  if (typeof list !== "object" || list === null || Array.isArray(list)) {
    problems.push({ name: PENDING, message: `${path} must be an object that maps case names to reasons` });
    return pending;
  }
  for (const [name, reason] of Object.entries(list)) {
    if (typeof reason === "string" && reason.trim() !== "") pending.set(name, reason);
    else problems.push({ name, message: `${PENDING} must give a reason for "${name}"` });
  }
  return pending;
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
  const parsed = parseHeadlessEntry(entry, readFileSync(entry, "utf8"));
  const framework = frameworkOf(entry);
  return { kind: "headless", ...files, ...(framework === undefined ? {} : { framework }), ...parsed };
}

interface FrameworkUse {
  readonly framework: FrameworkId;
  readonly path: string;
  readonly specifier: string;
}

/**
 * The framework the entry and the modules it reaches by relative imports use. An import of types
 * only has no effect at run time and does not count.
 */
function frameworkOf(entry: string): FrameworkId | undefined {
  let used: FrameworkUse | undefined;
  // Of a module both frameworks share, when what is imported needs a frame loop.
  let implied: FrameworkId | undefined;
  const seen = new Set([entry]);
  // The set grows while it is iterated.
  for (const path of seen) {
    const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, false);
    if (path !== entry) refuseNotForced(file, (position, message) => failAt(file, position, message));
    for (const { specifier, names } of runtimeImports(file)) {
      if (specifier.startsWith(".")) {
        const target = sourceFile(resolve(dirname(path), specifier));
        if (target !== undefined) seen.add(target);
        continue;
      }
      const framework = frameworkOfModule(specifier);
      if (framework === undefined) {
        if (needsFrames(specifier, names)) implied ??= specifier.includes("/vue-vapor/") ? "vue" : "solid";
      } else if (used === undefined) {
        used = { framework, path, specifier };
      } else if (used.framework !== framework) {
        throw new CaseFormatError(
          `a case uses one framework, but ${used.path} imports "${used.specifier}" and ${path} imports "${specifier}"`,
        );
      }
    }
  }
  return used?.framework ?? implied;
}

interface RuntimeImport {
  readonly specifier: string;
  /** The names in the imported module; empty for a default or namespace import. */
  readonly names: readonly string[];
}

/** The imports and re-exports that are left when the types are erased. */
function runtimeImports(file: ts.SourceFile): readonly RuntimeImport[] {
  return file.statements.flatMap((statement): readonly RuntimeImport[] => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier } = statement;
    if (moduleSpecifier === undefined || !ts.isStringLiteral(moduleSpecifier)) return [];
    const specifier = moduleSpecifier.text;
    const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
    if (clause?.isTypeOnly) return [];
    const bindings = clause === undefined ? undefined : ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause;
    if (bindings === undefined || (!ts.isNamedImports(bindings) && !ts.isNamedExports(bindings))) return [{ specifier, names: [] }];
    const names: string[] = [];
    for (const element of bindings.elements) if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
    const hasDefault = clause !== undefined && ts.isImportClause(clause) && clause.name !== undefined;
    return names.length === 0 && !hasDefault && bindings.elements.length > 0 ? [] : [{ specifier, names }];
  });
}

/** Absent for a module both frameworks share and for one of neither. */
function frameworkOfModule(specifier: string): FrameworkId | undefined {
  if (specifier === "solid-js" || specifier.startsWith("solid-js/")) return "solid";
  if (specifier === "vue") return "vue";
  const known = WELL_KNOWN_MODULES.find((module) => module.specifier === specifier);
  if (known !== undefined) return known.dialect === "core" ? undefined : known.dialect;
  if (specifier.startsWith("@pocketjs/framework/solid/")) return "solid";
  return specifier.startsWith("@pocketjs/framework/vue-vapor/") ? "vue" : undefined;
}

/** Tasks and animations of a shared module make progress at a frame boundary. */
function needsFrames(specifier: string, names: readonly string[]): boolean {
  const exports = WELL_KNOWN_MODULES.find((module) => module.specifier === specifier)?.exports;
  return names.some((name) => {
    const api = exports?.[name];
    return api?.kind === "task" || api?.kind === "animation";
  });
}

/** The file a relative import names. An import that names none is reported when the case runs. */
function sourceFile(path: string): string | undefined {
  return [path, `${path}.ts`, join(path, "index.ts")].find((file) => /\.tsx?$/.test(file) && statSync(file, { throwIfNoEntry: false })?.isFile());
}

export type HeadlessEntry = Pick<HeadlessCase, "functions" | "probes" | "notForced">;

/** Reads the case functions, the markers and the probe list from the text of an entry file. */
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
  const notForced = notForcedMarker(file, (position, message) => failAt(file, position, message));
  return { functions, probes: probeList === undefined ? [] : readProbes(probeList, exported, file), ...(notForced === undefined ? {} : { notForced }) };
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
  return failAt(file, node.getStart(file), message);
}

function failAt(file: ts.SourceFile, position: number, message: string): never {
  const { line, character } = file.getLineAndCharacterOfPosition(position);
  throw new CaseFormatError(`${file.fileName}:${line + 1}:${character + 1}: ${message}`);
}
