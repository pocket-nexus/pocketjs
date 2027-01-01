import ts from "typescript";
import { parentDirectory } from "../driver/paths.ts";
import type { Session } from "../driver/session.ts";

export interface LoadedCompilerOptions {
  readonly options: ts.CompilerOptions;
  /** Problems of the tsconfig file itself. */
  readonly diagnostics: readonly ts.Diagnostic[];
}

const DEFAULTS: Readonly<ts.CompilerOptions> = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.esnext.d.ts"],
  types: [],
  jsx: ts.JsxEmit.Preserve,
  forceConsistentCasingInFileNames: true,
};

/**
 * Settings the compiler depends on, whatever the tsconfig says.
 * - `strict`: the types of an expression depend on it. Without it the checker gives `any`
 *   to an unannotated parameter and compares function parameters in both directions.
 * - `strictNullChecks`: without it the checker erases `undefined` from types, and an
 *   optional value cannot be told from a present one. A tsconfig can turn it off below
 *   `strict`, so both are set.
 * - `noUncheckedIndexedAccess`: a read `xs[i]` is absent outside the array, and its type
 *   has to say so.
 * - `skipLibCheck: false`: the option also skips the `.d.ts` modules the application
 *   wrote. Diagnostics are requested per application file, so library files stay unchecked.
 * - `noCheck: false`: analysis runs only on a program that type-checks.
 * - The rest removes output files and build state.
 */
const REQUIRED: Readonly<ts.CompilerOptions> = {
  strict: true,
  strictNullChecks: true,
  noUncheckedIndexedAccess: true,
  skipLibCheck: false,
  noCheck: false,
  allowImportingTsExtensions: true,
  noEmit: true,
  composite: false,
  incremental: false,
  declaration: false,
  declarationMap: false,
  emitDeclarationOnly: false,
};

/**
 * Options about output files. TypeScript rejects some of them without the output that
 * REQUIRED turns off, and checks `rootDir` against every file of the program.
 */
const OUTPUT_OPTIONS = [
  "outFile",
  "outDir",
  "rootDir",
  "declarationDir",
  "isolatedDeclarations",
  "mapRoot",
  "sourceRoot",
  "tsBuildInfoFile",
] as const satisfies readonly (keyof ts.CompilerOptions)[];

/** The options of the nearest tsconfig.json at or above the application root, else the defaults. */
export function loadCompilerOptions(session: Session): LoadedCompilerOptions {
  const { host, app } = session;
  const path = ts.findConfigFile(app.rootDir, (name) => host.fileExists(name));
  if (path === undefined) return { options: { ...DEFAULTS, ...REQUIRED }, diagnostics: [] };

  const read = ts.readConfigFile(path, (name) => host.readFile(name));
  if (read.error !== undefined) return { options: { ...DEFAULTS, ...REQUIRED }, diagnostics: [read.error] };
  const json: unknown = read.config;
  // The program has its own roots. An explicit file list keeps TypeScript from expanding
  // the `include` patterns of the tsconfig, which would walk the whole directory tree.
  const withoutGlobs = { ...(typeof json === "object" ? json : null), files: [app.entry], include: [], exclude: [] };
  const parsed = ts.parseJsonConfigFileContent(
    withoutGlobs,
    {
      useCaseSensitiveFileNames: true,
      fileExists: (name) => host.fileExists(name),
      readFile: (name) => host.readFile(name),
      readDirectory: () => [],
    },
    parentDirectory(path),
    undefined,
    path,
  );
  const options = { ...parsed.options, ...REQUIRED };
  for (const name of OUTPUT_OPTIONS) delete options[name];
  return { options, diagnostics: parsed.errors };
}
