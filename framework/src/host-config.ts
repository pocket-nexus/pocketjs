import type { ResolvedBuildPlan } from "../compiler/plan.ts";
import type { RepackIdentity, RepackInput } from "../../tools/repack/shared/runtime.ts";
import type { PocketProfile } from "./profile.ts";
import type { ToolchainManifest } from "../../tools/targets/toolchain.ts";
import { validateAppConfig, type AppConfig } from "../../contracts/spec/app-config.ts";
import { BUILTIN_PROFILE_IDS } from "../../hosts/ids.ts";

export type { AppConfig, PocketFramework } from "../../contracts/spec/app-config.ts";
export type { AnimationTheme } from "../../contracts/spec/animation-theme.ts";
export type { AppViewport, SurfacesSpec } from "../../contracts/spec/viewport.ts";
export type { WorkerDeclarationSource } from "../../contracts/spec/worker.ts";
export type { RepackIdentity, RepackInput, ToolchainManifest };

export type RuntimeBuildHost = "darwin-arm64" | "darwin-x64" | "linux-arm64" | "linux-x64";
export interface RuntimeApplication {
  /** The admitted bundle, copied into the build's inputs. */
  readonly bundlePath: string;
  readonly directory: string;
  readonly planPath: string;
  readonly plan: ResolvedBuildPlan;
  readonly jsPath: string;
  readonly pakPath: string;
}
export interface RuntimeAotInput {
  readonly directory: string;
  readonly includeFile: string;
  readonly dependencyManifest: string;
}
export interface RuntimeBuildContext {
  readonly profile: PocketProfile;
  readonly profileHash: string;
  /** Base of the recipe's relative paths: the host target's `root`, or the
   *  directory of the host config that declares the recipe. */
  readonly configDirectory: string;
  /** Directory of the application's host config, or of the selected host
   *  config when the build has no application config. */
  readonly appConfigDirectory: string;
  readonly outdir: string;
  readonly output: string;
  readonly args: readonly string[];
  readonly application?: RuntimeApplication;
  readonly aot?: RuntimeAotInput;
  /** The `app` section of the host config `pocket build` compiled the
   *  application from, when it compiled it. */
  readonly app?: AppConfig;
  readonly env: Readonly<Record<string, string>>;
  readonly toolchainPaths: Readonly<Record<string, string>>;
  run(command: readonly string[], options?: { cwd?: string; env?: Readonly<Record<string, string>> }): Promise<void>;
}
/** Inputs available before any build command or toolchain is started. */
export type RuntimeSourceContext = Readonly<Pick<RuntimeBuildContext,
  "profile" | "profileHash" | "configDirectory" | "appConfigDirectory" | "outdir" | "output" | "args" | "application" | "aot"
>> & { readonly invocationDirectory: string };
export type RuntimeSourceInputs = readonly string[] | ((context: RuntimeSourceContext) => readonly string[]);
interface StepOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
}
export interface CargoStep extends StepOptions {
  readonly kind: "cargo";
  readonly executable?: string;
  readonly toolchain?: string;
  readonly package?: string;
  readonly targetDirectory?: string;
  readonly noDefaultFeatures?: boolean;
  readonly manifest?: string;
  readonly target?: string;
  readonly buildStd?: readonly string[];
  readonly features?: readonly string[];
  readonly release?: boolean;
}
export interface CmakeStep extends StepOptions {
  readonly kind: "cmake";
  readonly source?: string;
  readonly buildDirectory?: string;
  readonly target?: string;
  readonly definitions?: Readonly<Record<string, string>>;
}
export interface MakeStep extends StepOptions {
  readonly kind: "make";
  readonly target?: string;
  readonly variables?: Readonly<Record<string, string>>;
}
export interface CompilerOnlyStep { readonly kind: "compilerOnly" }
export type RuntimeBuildStep = CargoStep | CmakeStep | MakeStep | CompilerOnlyStep;
export interface GenericRuntimeRelease {
  /** URL of a `pocket-runtime-release/1` or `pocket-release/1` manifest. */
  readonly manifestUrl: string;
  /** Optional exact semver version expected from the release manifest. */
  readonly version?: string;
}
export interface PackDeployContext {
  readonly profile: PocketProfile;
  readonly profileHash: string;
  /** Base of the adapter's relative paths: the host target's `root`, or the
   *  directory of the host config that declares the adapter. */
  readonly configDirectory: string;
  /** Directory of the application's host config, or of the selected host
   *  config when the pack has no application config. */
  readonly appConfigDirectory: string;
  readonly output: string;
  readonly bundlePath: string;
  readonly runtime: ReadonlyMap<string, Uint8Array>;
  readonly args: readonly string[];
  readonly toolchainPaths: Readonly<Record<string, string>>;
  run(command: readonly string[], options?: { cwd?: string; env?: Readonly<Record<string, string>> }): Promise<void>;
}
export interface GenericRuntimeConfig {
  readonly repack: (input: RepackInput) => Promise<Uint8Array>;
  readonly extension?: string;
  /** External release manifest publishing verified prebuilt generic runtimes. */
  readonly release?: GenericRuntimeRelease;
  /** Local prebuilt runtime directory, absolute or relative to the target root. */
  readonly runtimeDirectory?: string;
  /** Optional host toolchain installed by `pocket target add` for `deploy`. */
  readonly toolchain?: ToolchainManifest;
  /** Deploy/flash hook invoked by `pocket pack --deploy`. */
  readonly deploy?: (context: PackDeployContext) => void | Promise<void>;
}
export interface RuntimeBuild {
  readonly hosts: readonly RuntimeBuildHost[];
  readonly toolchain?: ToolchainManifest;
  readonly steps: RuntimeBuildStep | readonly RuntimeBuildStep[];
  /** An already compiled input required by the native recipe. */
  readonly input?: "bundle" | "aot";
  /** Source files or directories, relative to the config, for the receipt and
   * input-change checks. A synchronous function can declare inputs selected by
   * build arguments. It is evaluated before and after the build; both the path
   * set and file contents must remain unchanged. Return exact input files, not
   * a parent directory that also contains generated outputs. */
  readonly sourceInputs?: RuntimeSourceInputs;
  readonly artifact?: string;
  readonly run?: (context: RuntimeBuildContext) => void | Promise<void>;
  readonly genericRuntime?: GenericRuntimeConfig;
  readonly deploy?: (context: RuntimeBuildContext) => void | Promise<void>;
}
export const POCKET_HOST_TARGET_KIND = "pocket-host-target/1" as const;

/** One binary asset entry emitted by a build-time `.pak` asset baker. */
export interface PakAssetInput {
  readonly key: string;
  readonly data: Uint8Array;
}

/** Build context passed to each `.pak` asset baker during compilation. */
export interface PakAssetContext {
  /** Directory containing the application entry module. */
  readonly appDirectory: string;
  /** Directory containing the host config file. */
  readonly configDirectory: string;
  /** Compilation project root. */
  readonly projectRoot: string;
  /** Selected host target id when compiling with a resolved build plan. */
  readonly target?: string;
  /** Target raster density multiplier (1, 2, ...). */
  readonly rasterDensity: number;
  /** Record a file the build depends on for depfiles. */
  addInput(path: string): void;
  /** Record an optional file whose appearance or modification invalidates the build. */
  addOptionalInput(path: string): void;
  /** Record JS/TS modules and their transitive imports under `root`. */
  addModuleInputs(files: readonly string[], root?: string): Promise<void>;
}

/** Build-time hook that generates raw binary entries packed into `<app>.pak`. */
export type PakAssetBaker = (
  context: PakAssetContext,
) => readonly PakAssetInput[] | Promise<readonly PakAssetInput[]>;

/** An external board or device target imported into `pocket.host.config.ts`. */
export interface PocketHostTarget {
  readonly kind: typeof POCKET_HOST_TARGET_KIND;
  /** Path of the target's `pocket.host.json` host contract, absolute or relative to `root`. */
  readonly host: string;
  readonly title?: string;
  /** Base directory for relative paths in `host`, `build` and `genericRuntime`. */
  readonly root?: string;
  readonly build?: RuntimeBuild;
  readonly genericRuntime?: GenericRuntimeConfig;
  /** Build-time `.pak` asset bakers contributed by this target or its modules. */
  readonly assets?: readonly PakAssetBaker[];
}
export type PocketHostEntry = string | PocketHostTarget;
/** `host` names one host contract or external host target, `hosts` several:
 * each string entry is the path of a pocket.host.json, relative to the config
 * file, or the id of a built-in host contract (hosts/<id>/pocket.host.json).
 * `app` is the application the config builds; `build` is a program's native recipe. */
export type PocketHostConfig = (
  | { readonly host: PocketHostEntry; readonly hosts?: never }
  | { readonly hosts: readonly PocketHostEntry[]; readonly host?: never }
) & {
  readonly build?: RuntimeBuild;
  readonly app?: AppConfig;
  /** Build-time `.pak` asset bakers for this application configuration. */
  readonly assets?: readonly PakAssetBaker[];
};

/** A host entry that names a built-in host contract rather than a file. */
export const isBuiltinHostId = (host: string): boolean => BUILTIN_PROFILE_IDS.includes(host);

export function isHostTarget(value: unknown): value is PocketHostTarget {
  return Boolean(value && typeof value === "object" && (value as { kind?: unknown }).kind === POCKET_HOST_TARGET_KIND);
}

function validateGenericRuntime(genericRuntime: GenericRuntimeConfig, label: string): void {
  if (!genericRuntime || typeof genericRuntime !== "object" || typeof genericRuntime.repack !== "function") {
    throw new TypeError(`${label} requires a repack function`);
  }
  if (genericRuntime.extension !== undefined && (typeof genericRuntime.extension !== "string" || !genericRuntime.extension)) {
    throw new TypeError(`${label} extension must be a nonempty string`);
  }
  if (genericRuntime.runtimeDirectory !== undefined && (typeof genericRuntime.runtimeDirectory !== "string" || !genericRuntime.runtimeDirectory)) {
    throw new TypeError(`${label} runtimeDirectory must be a nonempty path`);
  }
  if (genericRuntime.deploy !== undefined && typeof genericRuntime.deploy !== "function") {
    throw new TypeError(`${label} deploy must be a function`);
  }
  if (genericRuntime.release !== undefined) {
    const release = genericRuntime.release;
    if (!release || typeof release !== "object" || typeof release.manifestUrl !== "string" || !release.manifestUrl) {
      throw new TypeError(`${label} release requires a manifestUrl`);
    }
    let parsed: URL;
    try { parsed = new URL(release.manifestUrl); }
    catch { throw new TypeError(`${label} release manifestUrl must be a valid HTTP(S) URL`); }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new TypeError(`${label} release manifestUrl requires HTTP(S)`);
    }
    if (release.version !== undefined && (typeof release.version !== "string" || !release.version)) {
      throw new TypeError(`${label} release version must be a nonempty string`);
    }
  }
}

function validateRuntimeBuild(build: RuntimeBuild): void {
  if (!build || !Array.isArray(build.hosts) || !build.hosts.length ||
      build.hosts.some(host => !["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].includes(host))) {
    throw new TypeError("runtime build requires supported hosts");
  }
  const steps = Array.isArray(build.steps) ? build.steps : [build.steps];
  if (!steps.length || steps.some(step => !step || !["cargo", "cmake", "make", "compilerOnly"].includes(step.kind))) {
    throw new TypeError("runtime build requires cargo, cmake, make or compilerOnly steps");
  }
  if (build.input !== undefined && !["bundle", "aot"].includes(build.input)) throw new TypeError("runtime build input must be bundle or aot");
  if (build.sourceInputs !== undefined && typeof build.sourceInputs !== "function" &&
      (!Array.isArray(build.sourceInputs) || build.sourceInputs.some(path => typeof path !== "string" || !path)))
    throw new TypeError("runtime build sourceInputs must be a path array or synchronous function");
  if (build.artifact !== undefined && (typeof build.artifact !== "string" || !build.artifact)) throw new TypeError("runtime build artifact must be a nonempty path");
  if (build.genericRuntime !== undefined) validateGenericRuntime(build.genericRuntime, "runtime genericRuntime");
  if (build.deploy !== undefined && typeof build.deploy !== "function") throw new TypeError("runtime build.deploy must be a function");
  if (build.run !== undefined && typeof build.run !== "function") throw new TypeError("runtime build.run must be a function");
}

function validatePakAssets(assets: readonly PakAssetBaker[], label: string): void {
  if (!Array.isArray(assets) || assets.some(baker => typeof baker !== "function")) {
    throw new TypeError(`${label} assets must be an array of functions`);
  }
}

/** Define an external host or board target that applications can import into `pocket.host.config.ts`. */
export function defineHostTarget<const T extends Omit<PocketHostTarget, "kind"> & { readonly kind?: typeof POCKET_HOST_TARGET_KIND }>(
  target: T,
): PocketHostTarget {
  if (!target || typeof target !== "object") throw new TypeError("host target must be an object");
  if (Object.keys(target).some(key => !["kind", "host", "title", "root", "build", "genericRuntime", "assets"].includes(key))) {
    throw new TypeError("host target accepts kind, host, title, root, build, genericRuntime and assets only");
  }
  if (target.kind !== undefined && target.kind !== POCKET_HOST_TARGET_KIND) {
    throw new TypeError(`host target kind must be ${POCKET_HOST_TARGET_KIND}`);
  }
  if (typeof target.host !== "string" || !target.host.endsWith(".json")) {
    throw new TypeError("host target host must be the path of a pocket.host.json host contract");
  }
  if (target.title !== undefined && (typeof target.title !== "string" || !target.title.trim())) {
    throw new TypeError("host target title must be a nonempty string");
  }
  if (target.root !== undefined && (typeof target.root !== "string" || !target.root)) {
    throw new TypeError("host target root must be a nonempty path");
  }
  if (target.build !== undefined) validateRuntimeBuild(target.build);
  if (target.genericRuntime !== undefined) validateGenericRuntime(target.genericRuntime, "host target genericRuntime");
  if (target.genericRuntime !== undefined && target.build?.genericRuntime !== undefined) {
    throw new TypeError("host target cannot declare both genericRuntime and build.genericRuntime");
  }
  if (target.assets !== undefined) validatePakAssets(target.assets, "host target");
  return { ...target, kind: POCKET_HOST_TARGET_KIND };
}

/** A program's or an application's host contracts, its application and its
 *  optional native build recipe. */
export function defineHostConfig<const C extends PocketHostConfig>(config: C): C {
  if (!config || typeof config !== "object" || ("host" in config) === ("hosts" in config)) {
    throw new TypeError("host config requires exactly one of host or hosts");
  }
  if (Object.keys(config).some(key => !["host", "hosts", "build", "app", "assets"].includes(key))) {
    throw new TypeError("host config accepts host/hosts, app, build and assets only");
  }
  const hosts = config.hosts ?? [config.host];
  if (!hosts.length) {
    throw new TypeError(`host config hosts are paths of pocket.host.json host contracts, built-in host ids (${BUILTIN_PROFILE_IDS.join(", ")}), or defineHostTarget() objects`);
  }
  const stringHosts: string[] = [];
  let hasTargetRecipe = false;
  for (const entry of hosts) {
    if (typeof entry === "string") {
      if (!entry.endsWith(".json") && !isBuiltinHostId(entry)) {
        throw new TypeError(`host config hosts are paths of pocket.host.json host contracts, built-in host ids (${BUILTIN_PROFILE_IDS.join(", ")}), or defineHostTarget() objects`);
      }
      stringHosts.push(entry);
    } else if (isHostTarget(entry)) {
      defineHostTarget(entry);
      if (entry.build || entry.genericRuntime) hasTargetRecipe = true;
    } else {
      throw new TypeError(`host config hosts are paths of pocket.host.json host contracts, built-in host ids (${BUILTIN_PROFILE_IDS.join(", ")}), or defineHostTarget() objects`);
    }
  }
  if (new Set(stringHosts).size !== stringHosts.length) {
    throw new TypeError("host config hosts must be unique");
  }
  if (config.app !== undefined) {
    const diagnostics = validateAppConfig(config.app);
    if (diagnostics.length) {
      throw new TypeError(`host config app section: ${diagnostics.map(item => `${item.path}: ${item.message}`).join("; ")}`);
    }
  }
  if (config.build !== undefined) {
    if (hasTargetRecipe) {
      throw new TypeError("host config cannot combine top-level build with host targets that declare their own build or genericRuntime");
    }
    validateRuntimeBuild(config.build);
  }
  if (config.assets !== undefined) validatePakAssets(config.assets, "host config");
  return config;
}
export const cargo = (options: Omit<CargoStep, "kind"> = {}): CargoStep => ({ ...options, kind: "cargo" });
export const cmake = (options: Omit<CmakeStep, "kind"> = {}): CmakeStep => ({ ...options, kind: "cmake" });
export const make = (options: Omit<MakeStep, "kind"> = {}): MakeStep => ({ ...options, kind: "make" });
export const compilerOnly = (): CompilerOnlyStep => ({ kind: "compilerOnly" });
