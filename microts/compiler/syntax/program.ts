// The only module that creates a ts.Program.
import ts from "typescript";
import { isWithin, resolvePath } from "../driver/paths.ts";
import { tableKey, type Session } from "../driver/session.ts";
import { bug } from "../support/assert.ts";
import type { DiagCode } from "../support/codes.ts";
import { Span, type FileId } from "../support/span.ts";
import { createCompilerHost } from "./compiler-host.ts";
import { loadCompilerOptions } from "./compiler-options.ts";
import { reportTsDiagnostic } from "./ts-diagnostics.ts";
import { moduleSpecifiers } from "./ts-util.ts";
import { WELL_KNOWN_MODULES } from "./wellknown-modules.ts";

export interface TsProgram {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  /** The file of a path that is part of the program. */
  sourceFile(path: string): ts.SourceFile | undefined;
  /** The file a module specifier denotes when `fromFile` imports it, by TypeScript's resolution. */
  resolveModule(specifier: string, fromFile: string): string | undefined;
  /**
   * Whether the file belongs to the application: a file below its root that is not from a
   * package, or one such a file reaches through relative imports. These files are checked.
   * A file above the root that only a `paths` alias reaches is not one of them.
   */
  isApplicationFile(file: ts.SourceFile): boolean;
  /** Registers the text in the session's SourceMap on first use. */
  fileId(file: ts.SourceFile): FileId;
  /** The node without its leading comments and blanks. The node must come from a parsed file. */
  spanOf(node: ts.Node): Span;
  /** The source file of a node, found once per node: TypeScript walks to the root for each call. */
  fileOf(node: ts.Node): ts.SourceFile;
  /** `checker.getSymbolAtLocation`, asked once per node: for a name the checker walks the scopes around it. */
  symbolOf(node: ts.Node): ts.Symbol | undefined;
  /**
   * Reports what TypeScript found in the configuration and in the application's files,
   * once per program. Returns whether there were errors.
   */
  reportTsDiagnostics(): boolean;
}

export const TS_PROGRAM = tableKey<TsProgram>("TypeScript program");

/**
 * Builds the program of the given root files and stores it as the session's TS_PROGRAM.
 * Roots are absolute paths; declaration files with global types (the framework's
 * jsx.d.ts) are roots too, because no import leads to them.
 */
export function createProgram(session: Session, rootFiles: readonly string[]): TsProgram {
  const { host, app } = session;
  const config = loadCompilerOptions(session);
  const compilerHost = createCompilerHost(host);
  const cache = ts.createModuleResolutionCache(host.currentDirectory(), (name) => name, config.options);
  compilerHost.getModuleResolutionCache = () => cache;

  // Under `module: node16` and later, a package can give `import` and `require` different
  // declaration files, and the format of the importing file selects one.
  const { module = ts.ModuleKind.ESNext } = config.options;
  const formatPerFile = module >= ts.ModuleKind.Node16 && module <= ts.ModuleKind.NodeNext;
  const resolutionMode = (fromFile: string): ts.ResolutionMode => {
    if (!formatPerFile) return undefined;
    const format = ts.getImpliedNodeFormatForFile(fromFile, cache.getPackageJsonInfoCache(), compilerHost, config.options);
    // A .vue file has no format of its own; its script is an ES module.
    return format ?? ts.ModuleKind.ESNext;
  };
  const resolveModule = (specifier: string, fromFile: string): string | undefined =>
    ts.resolveModuleName(specifier, fromFile, config.options, compilerHost, cache, undefined, resolutionMode(fromFile))
      .resolvedModule?.resolvedFileName;

  const roots = new Set(rootFiles.map((path) => resolvePath(host.currentDirectory(), path)));
  for (const path of preludeFiles(session, resolveModule)) roots.add(path);
  const program = ts.createProgram({
    rootNames: [...roots],
    options: config.options,
    host: compilerHost,
    configFileParsingDiagnostics: config.diagnostics,
  });

  const fileIds = new Map<ts.SourceFile, FileId>();
  const fileId = (file: ts.SourceFile): FileId => {
    const known = fileIds.get(file);
    if (known !== undefined) return known;
    const id = session.sources.addFile(file.fileName, file.text);
    fileIds.set(file, id);
    return id;
  };
  const applicationFiles = findApplicationFiles(program, app.rootDir, resolveModule);
  const isApplicationFile = (file: ts.SourceFile): boolean => applicationFiles.has(file);

  const files = new WeakMap<ts.Node, ts.SourceFile>();
  const fileOf = (node: ts.Node): ts.SourceFile => {
    const below: ts.Node[] = [];
    let at = node;
    for (; !ts.isSourceFile(at) && !files.has(at); at = at.parent) below.push(at);
    const file = ts.isSourceFile(at) ? at : (files.get(at) ?? bug("the loop stops at a node with a file"));
    for (const inner of below) files.set(inner, file);
    return file;
  };
  const checker = program.getTypeChecker();
  const symbols = new Map<ts.Node, ts.Symbol | undefined>();
  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    if (!symbols.has(node)) symbols.set(node, checker.getSymbolAtLocation(node));
    return symbols.get(node);
  };

  let hadErrors: boolean | undefined;
  const result: TsProgram = {
    program,
    checker,
    sourceFile: (path) => program.getSourceFile(path),
    resolveModule,
    isApplicationFile,
    fileId,
    spanOf(node) {
      const file = fileOf(node);
      return Span.of(fileId(file), node.getStart(file), node.end);
    },
    fileOf,
    symbolOf,
    reportTsDiagnostics: () => (hadErrors ??= reportAll(session, program, isApplicationFile, fileId)),
  };
  session.provide(TS_PROGRAM, result);
  return result;
}

/**
 * The standard library modules. Types of the library reach a program without an import of
 * it (a handler payload is an `i32`), so its symbols are always present.
 */
function preludeFiles(
  session: Session,
  resolveModule: (specifier: string, fromFile: string) => string | undefined,
): string[] {
  const files: string[] = [];
  for (const module of WELL_KNOWN_MODULES) {
    if (module.prelude !== session.app.framework) continue;
    const file = resolveModule(module.specifier, session.app.entry);
    if (file !== undefined) files.push(file);
  }
  return files;
}

function findApplicationFiles(
  program: ts.Program,
  rootDir: string,
  resolveModule: (specifier: string, fromFile: string) => string | undefined,
): ReadonlySet<ts.SourceFile> {
  const out = new Set<ts.SourceFile>();
  for (const file of program.getSourceFiles()) {
    if (!isWithin(rootDir, file.fileName) || program.isSourceFileDefaultLibrary(file)) continue;
    // An installed package below the root. Program.isSourceFileFromExternalLibrary is
    // true for JavaScript files only.
    if (!isInPackages(file.fileName.slice(rootDir.length))) out.add(file);
  }
  // The iteration of a Set visits the files added during it.
  for (const file of out) {
    for (const specifier of moduleSpecifiers(file)) {
      if (!ts.isExternalModuleNameRelative(specifier) || isInPackages(specifier)) continue;
      const path = resolveModule(specifier, file.fileName);
      const target = path === undefined ? undefined : program.getSourceFile(path);
      if (target !== undefined) out.add(target);
    }
  }
  return out;
}

function isInPackages(path: string): boolean {
  return path.split("/").includes("node_modules");
}

function reportAll(
  session: Session,
  program: ts.Program,
  isApplicationFile: (file: ts.SourceFile) => boolean,
  fileId: (file: ts.SourceFile) => FileId,
): boolean {
  const before = session.diagnostics.errorCount;
  const report = (items: readonly ts.Diagnostic[], code: DiagCode): void => {
    for (const item of items) reportTsDiagnostic(item, code, fileId, session.diagnostics);
  };
  report(program.getConfigFileParsingDiagnostics(), "MT0102");
  report(program.getOptionsDiagnostics(), "MT0102");
  const files = program.getSourceFiles().filter(isApplicationFile);
  for (const file of files) report(program.getSyntacticDiagnostics(file), "MT0100");
  // A file that did not parse gives type errors that restate the syntax error.
  if (session.diagnostics.errorCount === before) {
    for (const file of files) report(program.getSemanticDiagnostics(file), "MT0101");
    report(program.getGlobalDiagnostics(), "MT0101");
  }
  return session.diagnostics.errorCount > before;
}
