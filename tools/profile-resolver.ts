import { existsSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BunPlugin } from "bun";
import ts from "typescript";
import { BuildInputs } from "../framework/compiler/build-inputs.ts";
import {
  defineHostConfig,
  isBuiltinHostId,
  isHostTarget,
  type GenericRuntimeConfig,
  type PakAssetBaker,
  type PocketHostConfig,
  type RuntimeBuild,
} from "../framework/src/host-config.ts";
import { canonicalProfileJson, hashPocketProfile, readPocketProfile, type PocketProfile } from "../framework/src/profile.ts";
import { POCKET_BINDING_GENERATION } from "../contracts/spec/binding-generation.ts";
import { POCKET_CAPABILITIES } from "../contracts/spec/capabilities.ts";
import { definePlatformContractRegistry, defineTargetRegistry } from "../contracts/spec/platform-types.ts";
import { POCKET_PROFILES, builtinProfileFile, type BuiltinProfileId } from "../hosts/index.ts";
import { targetProfile } from "../hosts/contract.ts";
import { validateToolchain } from "./targets/toolchain.ts";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const builtinProfile = (id: string): PocketProfile | undefined => Object.hasOwn(POCKET_PROFILES, id)
  ? POCKET_PROFILES[id as BuiltinProfileId] : undefined;
const builtinProfilePath = (id: string) => resolve(ROOT, "hosts", builtinProfileFile(id as BuiltinProfileId));
export const HOST_CONFIG_FILE = "pocket.host.config.ts";
export interface ResolutionInputs {
  /** Directories are depfile watches; native output is not a module input. */
  readonly resolutionDirectories?: readonly string[];
  /** Exact package/lock paths, including absent candidates. */
  readonly resolutionFiles?: readonly string[];
  readonly moduleResolutions?: readonly { specifier: string; from: string; resolved: string | null }[];
}
export interface LoadedHostTarget {
  readonly profile: PocketProfile;
  readonly profilePath: string;
  readonly title?: string;
  /** Base directory for relative paths in `build` and `genericRuntime`. */
  readonly root: string;
  readonly build?: RuntimeBuild;
  readonly genericRuntime?: GenericRuntimeConfig;
  readonly assets?: readonly PakAssetBaker[];
}
export interface LoadedHostConfig extends ResolutionInputs {
  readonly path: string;
  readonly value: PocketHostConfig;
  readonly profiles: readonly PocketProfile[];
  /** The host contract of each entry of `profiles`. */
  readonly profilePaths: readonly string[];
  /** Resolved per-host metadata and recipes, aligned 1:1 with `profiles`. */
  readonly targets?: readonly LoadedHostTarget[];
  readonly dependencies: readonly string[];
}
export interface ResolvedProfile extends ResolutionInputs {
  readonly profile: PocketProfile;
  readonly profileHash: string;
  readonly hostAbi: number;
  readonly dependencies: readonly string[];
  /** The document the profile was read from. */
  readonly path?: string;
  readonly config?: LoadedHostConfig;
  /** The selected entry's per-host target metadata and recipe, when resolved from a config. */
  readonly target?: LoadedHostTarget;
}

export function findHostConfig(from: string): string | null {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    const file = join(directory, HOST_CONFIG_FILE);
    if (existsSync(file)) return file;
    if (dirname(directory) === directory) return null;
  }
}

// Config modules are bundled so framework subpaths work in firmware projects
// without node_modules. Preserve each source module's file-based import.meta.
function sourceMetadata(source: string, path: string): string {
  if (!source.includes("import.meta")) return source;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const result = ts.transform(file, [context => node => {
    const visit: ts.Visitor = current => {
      if (ts.isPropertyAccessExpression(current) && ts.isMetaProperty(current.expression) && current.expression.keywordToken === ts.SyntaxKind.ImportKeyword) {
        const values: Record<string, string> = { url: pathToFileURL(path).href, dir: dirname(path), dirname: dirname(path), path, filename: path };
        if (values[current.name.text] !== undefined) return ts.factory.createStringLiteral(values[current.name.text]!);
        if (current.name.text === "main") return ts.factory.createFalse();
      }
      return ts.visitEachChild(current, visit, context);
    };
    return ts.visitNode(node, visit) as ts.SourceFile;
  }]);
  const text = ts.createPrinter().printFile(result.transformed[0]!);
  result.dispose();
  return text;
}

function frameworkModulePath(specifier: string): string | undefined {
  if (specifier !== "@pocketjs/framework" && !specifier.startsWith("@pocketjs/framework/")) return undefined;
  const exports = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).exports;
  const key = specifier === "@pocketjs/framework" ? "." : `./${specifier.slice("@pocketjs/framework/".length)}`;
  const entry = exports[key];
  const target = typeof entry === "string" ? entry : entry?.default;
  if (!target) throw new Error(`unknown framework subpath ${specifier}`);
  return resolve(ROOT, target);
}

const PACKAGE_INPUTS = ["package.json", "bun.lock", "bun.lockb", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"];

type ResolutionTracking = { directories: Set<string>; files: Set<string>; modules: { specifier: string; from: string; resolved: string | null }[]; packageDirectories: Set<string> };
function packageResolutionInputs(inputs: BuildInputs, from: string, tracking: ResolutionTracking): void {
  for (let directory = from; ; directory = dirname(directory)) {
    for (const name of PACKAGE_INPUTS) {
      const path = join(directory, name);
      inputs.add(path); tracking.files.add(path);
    }
    // Depfiles watch the importer directory. Exact ancestor candidates are
    // recorded separately without adding filesystem roots as dependencies.
    if (directory === from) { inputs.add(directory); tracking.directories.add(directory); }
    if (dirname(directory) === directory) break;
  }
}

/** External packages keep their own CJS/native loader. Their installed files
 * include data and native bindings that cannot be inferred from JS imports. */
function externalPackageInputs(inputs: BuildInputs, entry: string, packages: Set<string>, tracking: ResolutionTracking): void {
  entry = realpathSync(entry);
  inputs.add(entry);
  packageResolutionInputs(inputs, dirname(entry), tracking);
  let directory = dirname(entry);
  while (!existsSync(join(directory, "package.json"))) {
    if (dirname(directory) === directory) return;
    directory = dirname(directory);
  }
  if (packages.has(directory)) return;
  packages.add(directory);
  const visited = new Set<string>();
  const visit = (path: string) => {
    const actual = realpathSync(path);
    if (visited.has(actual)) return;
    visited.add(actual);
    const stat = statSync(actual);
    inputs.add(actual);
    if (stat.isDirectory()) {
      tracking.packageDirectories.add(actual);
      for (const name of readdirSync(actual)) {
        if (name !== "node_modules" && name !== ".git" && name !== ".pocket-build") visit(join(actual, name));
      }
    }
  };
  visit(directory);
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  for (const name of new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])) {
    let dependency: string;
    try { dependency = Bun.resolveSync(name, directory); }
    catch { tracking.modules.push({ specifier: name, from: directory, resolved: null }); continue; }
    tracking.modules.push({ specifier: name, from: directory, resolved: dependency });
    if (existsSync(dependency)) externalPackageInputs(inputs, dependency, packages, tracking);
  }
}

async function evaluateModule(path: string): Promise<{ value: unknown; dependencies: string[] } & ResolutionInputs> {
  const inputs = new BuildInputs();
  const tracking: ResolutionTracking = { directories: new Set(), files: new Set(), modules: [], packageDirectories: new Set() };
  const externalPackages = new Set<string>();
  const plugin: BunPlugin = {
    name: "pocket-config-modules",
    setup(build) {
      build.onResolve({ filter: /^(?:\.|\/)/ }, args => {
        if (!args.importer) return;
        const from = dirname(args.importer), resolved = Bun.resolveSync(args.path, from);
        inputs.add(from); tracking.directories.add(from);
        packageResolutionInputs(inputs, from, tracking);
        tracking.modules.push({ specifier: args.path, from, resolved });
        return { path: resolved };
      });
      build.onResolve({ filter: /^@pocketjs\/framework(?:\/.*)?$/ }, args => {
        inputs.add(join(ROOT, "package.json"));
        return { path: frameworkModulePath(args.path)! };
      });
      build.onResolve({ filter: /^[^./#]/ }, args => {
        if (isBuiltin(args.path) || args.path === "bun" || args.path.startsWith("bun:") || args.path.includes(":")) return;
        const importer = args.importer ? dirname(args.importer) : dirname(path);
        const entry = Bun.resolveSync(args.path, importer);
        packageResolutionInputs(inputs, importer, tracking);
        tracking.modules.push({ specifier: args.path, from: importer, resolved: entry });
        externalPackageInputs(inputs, entry, externalPackages, tracking);
        return { path: entry, external: true };
      });
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, args => ({
        contents: sourceMetadata(readFileSync(args.path, "utf8"), args.path),
        loader: args.path.endsWith(".tsx") ? "tsx" : args.path.endsWith(".jsx") ? "jsx" : "ts",
      }));
    },
  };
  const bundle = await Bun.build({ entrypoints: [path], target: "bun", format: "esm", metafile: true, plugins: [plugin] });
  if (!bundle.success) throw new AggregateError(bundle.logs, `${path} does not bundle`);
  inputs.metafile(bundle.metafile);
  inputs.add(path);
  inputs.add(process.execPath);
  // Package resolution may change without a source edit.
  packageResolutionInputs(inputs, dirname(path), tracking);
  const code = await bundle.outputs[0]!.text();
  let module: Record<string, unknown>;
  // A dotfile: file watchers (`pocket dev`) leave it out when TMPDIR is a directory they watch.
  const tmpFile = join(tmpdir(), `.pocket-config-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(tmpFile, code, "utf8");
  try {
    module = await import(pathToFileURL(tmpFile).href) as Record<string, unknown>;
  } catch {
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try { module = await import(url) as Record<string, unknown>; }
    finally { URL.revokeObjectURL(url); }
  } finally {
    try { unlinkSync(tmpFile); } catch {}
  }
  if (!("default" in module)) throw new TypeError(`${path} must export a default value`);
  return { value: module.default, dependencies: inputs.paths(),
    resolutionDirectories: [...tracking.directories].filter(path => !tracking.packageDirectories.has(path)).sort(),
    resolutionFiles: [...tracking.files].sort(), moduleResolutions: tracking.modules };
}

/** Read a host contract. A document may carry a built-in id only with
 * the built-in profile's facts. */
export function loadProfileDocument(path: string): PocketProfile {
  const profile = readPocketProfile(path, { builtin: true });
  const builtin = builtinProfile(profile.id);
  if (builtin && canonicalProfileJson(builtin) !== canonicalProfileJson(profile)) {
    throw new TypeError(`${path}: profile id ${profile.id} belongs to a built-in profile; use a different id`);
  }
  return profile;
}

/** A `--target` that names a file rather than a built-in host id. */
export const isProfilePath = (target: string) => target.endsWith(".json") || target.includes("/") || target.includes("\\");

function checkToolchain(toolchain: RuntimeBuild["toolchain"] | GenericRuntimeConfig["toolchain"]): void {
  if (!toolchain) return;
  const problems = validateToolchain(toolchain, toolchain.target);
  if (problems.length) throw new TypeError(`invalid runtime toolchain: ${problems.join("; ")}`);
}

export async function loadHostConfig(path: string): Promise<LoadedHostConfig> {
  path = resolve(path);
  if (!existsSync(path)) throw new Error(`host config not found: ${path}`);
  const module = await evaluateModule(path);
  const value = defineHostConfig(module.value as PocketHostConfig);
  checkToolchain(value.build?.toolchain);
  checkToolchain(value.build?.genericRuntime?.toolchain);
  const configDir = dirname(path);
  // A host entry is a built-in host id, a JSON file relative to the config, or a defineHostTarget() object.
  const entries = value.hosts ?? [value.host];
  const targets: LoadedHostTarget[] = entries.map(entry => {
    if (isHostTarget(entry)) {
      checkToolchain(entry.build?.toolchain);
      checkToolchain(entry.build?.genericRuntime?.toolchain);
      checkToolchain(entry.genericRuntime?.toolchain);
      const targetRoot = entry.root ? resolve(configDir, entry.root) : configDir;
      const profilePath = resolve(targetRoot, entry.host);
      const profile = loadProfileDocument(profilePath);
      const genericRuntime = entry.genericRuntime ?? entry.build?.genericRuntime;
      return {
        profile, profilePath, root: targetRoot,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.build ? { build: entry.build } : {}),
        ...(genericRuntime ? { genericRuntime } : {}),
        ...(entry.assets ? { assets: entry.assets } : {}),
      };
    }
    const profilePath = isBuiltinHostId(entry) ? builtinProfilePath(entry) : resolve(configDir, entry);
    const profile = isBuiltinHostId(entry) ? builtinProfile(entry)! : loadProfileDocument(profilePath);
    const genericRuntime = value.build?.genericRuntime;
    return {
      profile, profilePath, root: configDir,
      ...(value.build ? { build: value.build } : {}),
      ...(genericRuntime ? { genericRuntime } : {}),
    };
  });
  const profiles = targets.map(item => item.profile);
  const paths = targets.map(item => item.profilePath);
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new TypeError(`${path}: profile ids must be unique`);
  return { path, value, profiles, profilePaths: paths, targets, dependencies: [...module.dependencies, ...paths],
    resolutionDirectories: module.resolutionDirectories, resolutionFiles: module.resolutionFiles, moduleResolutions: module.moduleResolutions };
}

/** One profile as the resolver's registry: the registered ids, and the
 *  profile as the one target. Ids the profile lists outside the registry are
 *  the ones its host defines. The document must validate. */
export function profileRegistry(profile: PocketProfile) {
  return definePlatformContractRegistry(POCKET_CAPABILITIES, defineTargetRegistry({
    [profile.id]: targetProfile(profile),
  }));
}

export async function resolveProfile(options: {
  readonly target?: string;
  readonly from: string;
  readonly hostConfig?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Runtime builds select only profiles implemented by their config. */
  readonly requireConfig?: boolean;
}): Promise<ResolvedProfile> {
  const from = resolve(options.from);
  const target = options.target ?? options.env?.POCKET_TARGET?.trim();
  const configPath = options.hostConfig ? resolve(options.hostConfig) : findHostConfig(from);
  const config = configPath && (options.requireConfig || options.hostConfig || !target)
    ? await loadHostConfig(configPath) : undefined;
  if (options.requireConfig && !config) throw new Error(`no ${HOST_CONFIG_FILE} found above ${from}`);
  if (config) return selectConfigHost(config, target);
  let profile: PocketProfile;
  let dependencies: readonly string[] = [];
  let path: string | undefined;
  if (target) {
    const builtin = isProfilePath(target) ? undefined : builtinProfile(target);
    if (builtin) {
      profile = builtin;
      path = builtinProfilePath(target);
      dependencies = [path, resolve(ROOT, "contracts/spec/binding-generation.ts")];
    } else if (isProfilePath(target)) {
      path = resolve(process.cwd(), target);
      if (!existsSync(path)) throw new Error(`host contract not found: ${path}`);
      profile = loadProfileDocument(path);
      dependencies = [path];
    } else {
      throw new Error(`unknown host ${target}; name a built-in host id or a pocket.host.json file`);
    }
  } else {
    throw new Error(`no host selected; use --target, POCKET_TARGET, or ${HOST_CONFIG_FILE} above ${from}`);
  }
  return { profile, profileHash: hashPocketProfile(profile), hostAbi: POCKET_BINDING_GENERATION, dependencies, ...(path ? { path } : {}) };
}

/** The host of a loaded config that `target` selects: a host id the config
 * lists, or a host contract file whose id it lists. Without a target the
 * config must list one host. */
export function selectConfigHost(config: LoadedHostConfig, target?: string): ResolvedProfile {
  const hosts = config.profiles.map(profile => profile.id).join(", ");
  let index: number;
  let profile: PocketProfile | undefined;
  let path: string | undefined;
  if (target && isProfilePath(target)) {
    path = resolve(process.cwd(), target);
    if (!existsSync(path)) throw new Error(`host contract not found: ${path}`);
    profile = loadProfileDocument(path);
    const id = profile.id;
    index = config.profiles.findIndex(listed => listed.id === id);
    if (index < 0) throw new Error(`${config.path} does not list host ${id} (${path}); it lists ${hosts}`);
  } else if (target) {
    index = config.profiles.findIndex(listed => listed.id === target);
    if (index < 0) throw new Error(`${config.path} does not list host ${target}; choose ${hosts}`);
  } else {
    if (config.profiles.length !== 1) throw new Error(`${config.path} lists several hosts; select one with --target: ${hosts}`);
    index = 0;
  }
  profile ??= config.profiles[index]!;
  path ??= config.profilePaths[index]!;
  const selectedTarget = config.targets?.[index];
  return { profile, profileHash: hashPocketProfile(profile), hostAbi: POCKET_BINDING_GENERATION,
    dependencies: config.dependencies.includes(path) ? config.dependencies : [...config.dependencies, path], path,
    resolutionDirectories: config.resolutionDirectories, resolutionFiles: config.resolutionFiles,
    moduleResolutions: config.moduleResolutions, config, ...(selectedTarget ? { target: selectedTarget } : {}) };
}
