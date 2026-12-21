import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve, sep } from "node:path";
import ts from "typescript";
import type { PocketFramework } from "../../contracts/spec/app-config.ts";
import { POCKET_FRAMEWORKS, SUBPATHS, resolvesIn } from "./subpaths.ts";
import type { PocketDomain } from "../../contracts/spec/worker.ts";

export interface AppCheckOptions {
  entry: string;
  /** Resolve PocketJS imports against this compiler checkout: the generic
   *  subpath files (what the package's exports name) win over the app's own
   *  aliases, a framework's own files sit under its prefixed subpaths, and
   *  the other domain's subpaths map to a non-module declaration. */
  frameworkRoot?: string;
  /** The entry's execution domain. Default ui. */
  domain?: PocketDomain;
  /** Optional app tsconfig whose compiler options/path mappings are inherited. */
  tsconfigPath?: string;
  /** Framework/app ambient declarations required by the reachable source graph. */
  declarationFiles?: readonly string[];
  /** Resolve extensionless relative imports to model `.d.ts` contracts ahead of sibling `.tsx` views. */
  aot?: boolean;
  /** Keep the generated directory for debugging failed checks. */
  keepTemporaryFiles?: boolean;
}

export interface AppCheckDiagnostic {
  code: number;
  category: "warning" | "error" | "suggestion" | "message";
  message: string;
  file?: string;
  line?: number;
  column?: number;
}

export interface AppCheckArtifacts {
  tsconfig: string;
  /** Present only when keepTemporaryFiles is true. */
  directory?: string;
}

export interface AppCheckResult {
  ok: boolean;
  diagnostics: AppCheckDiagnostic[];
  /** Non-declaration files reached from entry. Unrelated project files stay out. */
  checkedFiles: string[];
  /** The other files the check read that a build depends on: declaration
   *  files outside TypeScript's libraries and node_modules, and the tsconfig
   *  files the inherited config extends. */
  inputFiles?: string[];
  artifacts: AppCheckArtifacts;
}

function configJson(
  entry: string,
  tsconfigPath: string | undefined,
  declarationFiles: readonly string[],
): string {
  const config: Record<string, unknown> = {
    ...(tsconfigPath ? { extends: tsconfigPath } : {}),
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      noEmit: true,
      jsx: "preserve",
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      incremental: false,
      composite: false,
      ...(tsconfigPath ? {} : { types: [] }),
    },
    files: [entry, ...declarationFiles],
    // Never inherit a broad include/exclude set: files plus normal module
    // resolution is the exact entry/import graph contract.
    include: [],
    exclude: [],
  };
  return JSON.stringify(config, null, 2) + "\n";
}

function diagnosticCategory(category: ts.DiagnosticCategory): AppCheckDiagnostic["category"] {
  switch (category) {
    case ts.DiagnosticCategory.Warning:
      return "warning";
    case ts.DiagnosticCategory.Suggestion:
      return "suggestion";
    case ts.DiagnosticCategory.Message:
      return "message";
    default:
      return "error";
  }
}

function toDiagnostic(diagnostic: ts.Diagnostic): AppCheckDiagnostic {
  const result: AppCheckDiagnostic = {
    code: diagnostic.code,
    category: diagnosticCategory(diagnostic.category),
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
  };
  if (diagnostic.file && diagnostic.start !== undefined) {
    const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    result.file = diagnostic.file.fileName;
    result.line = position.line + 1;
    result.column = position.character + 1;
  }
  return result;
}

function compilerHost(options: ts.CompilerOptions, aot = false): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  if (!aot) return host;
  // In an AOT application, `./app` names the model contract (`app.ts` or
  // `app.d.ts`) rather than the sibling `app.tsx` view.
  const withoutViews: ts.ModuleResolutionHost = Object.create(host, {
    fileExists: { value: (path: string) => !path.endsWith(".tsx") && host.fileExists(path) },
  });
  host.resolveModuleNames = (names, containingFile, _reusedNames, redirectedReference, compilerOptions) =>
    names.map((name) => {
      if (name.startsWith(".") && !/\.[^/]+$/.test(name)) {
        const model = ts.resolveModuleName(name, containingFile, compilerOptions, withoutViews, undefined, redirectedReference).resolvedModule;
        if (model) return model;
      }
      return ts.resolveModuleName(name, containingFile, compilerOptions, host, undefined, redirectedReference).resolvedModule;
    });
  return host;
}

/** Typecheck exactly one app entry and its reachable imports. */
export function checkAppTypes(options: AppCheckOptions): AppCheckResult {
  const entry = resolve(options.entry);
  if (!existsSync(entry)) throw new Error(`PocketJS app check: entry not found: ${entry}`);
  const inheritedConfig = options.tsconfigPath ? resolve(options.tsconfigPath) : undefined;
  if (inheritedConfig && !existsSync(inheritedConfig)) {
    throw new Error(`PocketJS app check: tsconfig not found: ${inheritedConfig}`);
  }

  // Keep the ephemeral config beneath the app/config tree rather than the OS
  // temp directory. TypeScript resolves named `types` and config-relative
  // package paths from the generated config's ancestry.
  const temporaryParent = inheritedConfig ? dirname(inheritedConfig) : dirname(entry);
  const directory = mkdtempSync(resolve(temporaryParent, ".pocketjs-app-check-"));
  const generatedConfigPath = resolve(directory, "tsconfig.json");
  const declarationFiles = (options.declarationFiles ?? []).map((file) => resolve(file));
  for (const file of declarationFiles) {
    if (!existsSync(file)) throw new Error(`PocketJS app check: declaration file not found: ${file}`);
  }
  let tsconfig = configJson(entry, inheritedConfig, declarationFiles);
  writeFileSync(generatedConfigPath, tsconfig);

  try {
    const loaded = ts.readConfigFile(generatedConfigPath, (path) => readFileSync(path, "utf8"));
    const configDiagnostics = loaded.error ? [loaded.error] : [];
    const parsed = loaded.error
      ? undefined
      : ts.parseJsonConfigFileContent(
          loaded.config,
          ts.sys,
          dirname(generatedConfigPath),
          undefined,
          generatedConfigPath,
        );
    if (parsed) configDiagnostics.push(...parsed.errors);
    if (parsed && options.frameworkRoot) {
      parsed.options.paths = { ...parsed.options.paths, ...frameworkPaths(resolve(options.frameworkRoot), undefined, options.domain) };
      // Preserve a runnable debug config, including inherited aliases whose
      // relative paths belong to the parent config rather than this directory.
      const pathBase = parsed.options.baseUrl ??
        (typeof parsed.options.pathsBasePath === "string" ? parsed.options.pathsBasePath : temporaryParent);
      const effective = JSON.parse(tsconfig);
      effective.compilerOptions.paths = Object.fromEntries(Object.entries(parsed.options.paths)
        .map(([name, paths]) => [name, paths.map(path => resolve(pathBase, path))]));
      tsconfig = JSON.stringify(effective, null, 2) + "\n";
      writeFileSync(generatedConfigPath, tsconfig);
    }

    const program = parsed
      ? ts.createProgram({
          rootNames: parsed.fileNames,
          options: parsed.options,
          host: compilerHost(parsed.options, options.aot === true && options.domain !== "worker"),
        })
      : undefined;
    const diagnostics = [
      ...configDiagnostics,
      ...(program ? ts.getPreEmitDiagnostics(program) : []),
    ].map(toDiagnostic);
    const checkedFiles = program
      ? program
          .getSourceFiles()
          .filter((file) => !file.isDeclarationFile)
          .map((file) => resolve(file.fileName))
          .sort()
      : [];
    const declarations = program
      ? program
          .getSourceFiles()
          .filter((file) => file.isDeclarationFile && !program.isSourceFileDefaultLibrary(file) && !/[\\/]node_modules[\\/]/.test(file.fileName))
          .map((file) => resolve(file.fileName))
      : [];
    // The generated config extends the application's tsconfig; its source
    // file records every config in that chain.
    const configSource = ts.readJsonConfigFile(generatedConfigPath, (path) => readFileSync(path, "utf8"));
    ts.parseJsonSourceFileConfigFileContent(configSource, ts.sys, dirname(generatedConfigPath), undefined, generatedConfigPath);
    const extended = (configSource.extendedSourceFiles ?? []).map((file) => resolve(file));

    return {
      ok: diagnostics.every((diagnostic) => diagnostic.category !== "error"),
      diagnostics,
      checkedFiles,
      inputFiles: [...new Set([...declarations, ...extended])].filter((file) => !file.startsWith(directory)).sort(),
      artifacts: {
        tsconfig,
        ...(options.keepTemporaryFiles ? { directory } : {}),
      },
    };
  } finally {
    if (!options.keepTemporaryFiles) rmSync(directory, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// A project with no tsconfig and no packages of its own
// ---------------------------------------------------------------------------

export interface ProjectCheckOptions {
  entry: string;
  /** The PocketJS root whose framework sources and installed packages the project compiles against. */
  frameworkRoot: string;
  /** The framework the application's `app.framework` names. Default solid. */
  framework?: PocketFramework;
  /** The entry's execution domain. Default ui. */
  domain?: PocketDomain;
  /** Resolve extensionless relative imports to model `.d.ts` contracts ahead of sibling `.tsx` views. */
  aot?: boolean;
}

const PACKAGE = "@pocketjs/framework";

/**
 * The subpaths `domain`'s bundle does not resolve, each mapped (bare and in
 * every framework's prefixed form) to a non-module declaration: the check
 * reports "not a module" instead of resolving the source through an inherited
 * mapping or the package's own exports. The subpaths the domain resolves are
 * left to the caller's own resolution.
 */
export function domainExclusions(frameworkRoot: string, domain: PocketDomain = "ui"): Record<string, string[]> {
  const outside = [resolve(frameworkRoot, "framework/compiler/not-in-domain.d.ts")];
  const paths: Record<string, string[]> = {};
  for (const name of Object.keys(SUBPATHS)) {
    if (resolvesIn(SUBPATHS[name], domain)) continue;
    paths[name ? `${PACKAGE}/${name}` : PACKAGE] = outside;
    for (const fw of POCKET_FRAMEWORKS) paths[name ? `${PACKAGE}/${fw}/${name}` : `${PACKAGE}/${fw}`] = outside;
  }
  return paths;
}

/**
 * `@pocketjs/framework[/…]` to the module the compiler resolves it to for
 * `framework`, read from the subpath registry: the bare form, and each
 * framework's prefixed form. A subpath a framework does not resolve is left
 * out, so importing it is the same error here as in the build.
 */
export function frameworkPaths(frameworkRoot: string, framework: PocketFramework = "solid", domain: PocketDomain = "ui"): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  const fileOf = (name: string, fw: PocketFramework): string | undefined => {
    const decl = SUBPATHS[name];
    const rel = decl === undefined ? undefined : typeof decl.file === "string" ? decl.file : decl.file[fw];
    return rel === undefined ? undefined : resolve(frameworkRoot, rel);
  };
  for (const name of Object.keys(SUBPATHS)) {
    if (!resolvesIn(SUBPATHS[name], domain)) continue;
    const bare = fileOf(name, framework);
    if (bare) paths[name ? `${PACKAGE}/${name}` : PACKAGE] = [bare];
    for (const fw of POCKET_FRAMEWORKS) {
      const prefixed = fileOf(name, fw);
      if (prefixed) paths[name ? `${PACKAGE}/${fw}/${name}` : `${PACKAGE}/${fw}`] = [prefixed];
    }
  }
  Object.assign(paths, domainExclusions(frameworkRoot, domain));
  return paths;
}

/**
 * Typecheck a project that carries no tsconfig and no node_modules: a game
 * made outside this repository, compiled against a PocketJS root. The
 * framework's subpaths resolve through the registry and every other package
 * (`solid-js`) through that root's node_modules, so the check reads nothing
 * of the project but its sources and writes nothing into it.
 *
 * It reports what the project's own files get wrong: an import that does not
 * exist, a `style` prop that is no PocketJS prop, a call with the wrong
 * arguments. A diagnostic inside the PocketJS root is not the author's and is
 * left out.
 */
export function checkProjectTypes(options: ProjectCheckOptions): AppCheckResult {
  const entry = resolve(options.entry);
  if (!existsSync(entry)) throw new Error(`PocketJS app check: entry not found: ${entry}`);
  const root = resolve(options.frameworkRoot);
  const config = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ES2022"],
      types: [],
      strict: true,
      noEmit: true,
      jsx: "preserve",
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      baseUrl: root,
      paths: { ...frameworkPaths(root, options.framework, options.domain), "*": [resolve(root, "node_modules/*")] },
    },
  };
  const tsconfig = JSON.stringify(config, null, 2) + "\n";
  const converted = ts.convertCompilerOptionsFromJson(config.compilerOptions, root);
  const declarations = [resolve(root, "framework/src/jsx.d.ts"), resolve(root, "framework/compiler/app-globals.d.ts")];
  const program = ts.createProgram({
    rootNames: [entry, ...declarations],
    options: converted.options,
    host: compilerHost(converted.options, options.aot === true && options.domain !== "worker"),
  });
  const inside = (file: string | undefined): boolean => file !== undefined && resolve(file).startsWith(root + sep);
  const diagnostics = [...converted.errors, ...ts.getPreEmitDiagnostics(program)]
    .map(toDiagnostic)
    .filter((diagnostic) => !inside(diagnostic.file));
  return {
    ok: diagnostics.every((diagnostic) => diagnostic.category !== "error"),
    diagnostics,
    checkedFiles: program
      .getSourceFiles()
      .filter((file) => !file.isDeclarationFile && !inside(file.fileName))
      .map((file) => resolve(file.fileName))
      .sort(),
    artifacts: { tsconfig },
  };
}
