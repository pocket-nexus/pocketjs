import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { POCKET_BINDING_GENERATION } from "../../contracts/spec/binding-generation.ts";
import { readRuntimeDirectory } from "../repack.ts";
import { admitRepackBundle, readRuntime, type RepackIdentity } from "../repack/shared/runtime.ts";
import { admissionHost, admitBundle, describeRejection } from "../../contracts/spec/admission.ts";
import { BUNDLE_SECTION, decodeBundle, findSection } from "../../contracts/spec/bundle.ts";
import type { ResolvedBuildPlan } from "../../framework/compiler/plan.ts";
import { appIdentity, appOutput } from "../../framework/compiler/app-plan.ts";
import type { PackDeployContext } from "../../framework/src/host-config.ts";
import { compileApplication } from "../compile-app.ts";
import { profileRegistry } from "../profile-resolver.ts";
import { releasedRuntime } from "../release/fetch.ts";
import { withSharedLock } from "../targets/lock.ts";
import { requireToolchain, storeLayout, targetLock } from "../targets/store.ts";
import { currentHost, HOST_IDS, type TargetDescriptor } from "../targets/types.ts";
import { resolveRuntimeProgram } from "./programs.ts";

export interface PackOptions {
  target?: string; config?: string; runtime?: string; bundle?: string; output?: string;
  id?: string; title?: string; author?: string; version?: string; icon?: string;
  releaseVersion?: string; manifestUrl?: string;
  deploy?: boolean; args?: readonly string[];
}
/** Repacking consumes a recipe's byte-to-byte adapter and a verified runtime. */
export async function packRuntime(options: PackOptions, cwd = process.cwd()): Promise<string> {
  const selected = await resolveRuntimeProgram({ from: cwd, target: options.target, hostConfig: options.config, generic: true, env: process.env });
  const adapter = selected.target?.genericRuntime ?? selected.config!.value.build?.genericRuntime;
  if (!adapter) throw new Error("this host config has no genericRuntime.repack adapter");
  if (options.deploy && !adapter.deploy) throw new Error("this host target has no genericRuntime.deploy hook");
  const targetRoot = selected.target?.root ?? dirname(selected.config!.path);

  let bundlePath = options.bundle ? resolve(cwd, options.bundle) : undefined;
  if (!bundlePath) {
    const application = selected.application;
    if (!application) throw new Error("pack requires a compiled application bundle: --bundle app.pkb");
    const safeId = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(selected.profile.id) ? selected.profile.id : selected.profileHash.slice(7, 23);
    const staged = resolve(dirname(application.path), ".pocket-build/pack", safeId);
    const compiled = await compileApplication({
      configPath: application.path,
      target: selected.profile.id,
      outdir: resolve(staged, "compiler"),
      planRoot: resolve(staged, "plans"),
      output: resolve(staged, "application.pkb"),
    });
    bundlePath = compiled.bundle!;
  }
  const bytes = new Uint8Array(readFileSync(bundlePath));

  let runtimeDirectory = options.runtime ? resolve(cwd, options.runtime) : undefined;
  if (!runtimeDirectory && !options.manifestUrl && !options.releaseVersion && adapter.runtimeDirectory) {
    runtimeDirectory = resolve(targetRoot, adapter.runtimeDirectory);
  }
  // A build output root may hold its runtime artifact in a named subdirectory.
  if (runtimeDirectory && !existsSync(resolve(runtimeDirectory, "runtime.json")) && existsSync(resolve(runtimeDirectory, "build-receipt.json"))) {
    const receipt = JSON.parse(readFileSync(resolve(runtimeDirectory, "build-receipt.json"), "utf8"));
    if (receipt.schema !== "pocket-runtime-build/1" || receipt.success !== true || receipt.hostAbi !== POCKET_BINDING_GENERATION || receipt.profileHash !== selected.profileHash || typeof receipt.artifact !== "string")
      throw new Error("runtime build receipt does not match the selected profile");
    const artifact = resolve(runtimeDirectory, receipt.artifact);
    const child = relative(runtimeDirectory, artifact);
    if (child === ".." || child.startsWith("../")) throw new Error("runtime build receipt artifact is outside the output directory");
    runtimeDirectory = artifact;
  }
  if (runtimeDirectory && !existsSync(resolve(runtimeDirectory, "runtime.json"))) throw new Error("generic runtime has no runtime.json");

  const manifestUrl = options.manifestUrl ?? adapter.release?.manifestUrl;
  const releaseVersion = options.releaseVersion ?? (options.manifestUrl ? undefined : adapter.release?.version);
  const runtime = runtimeDirectory ? readRuntimeDirectory(runtimeDirectory) :
    await releasedRuntime(selected.profile.id, selected.profileHash, { version: releaseVersion, manifestUrl });
  const metadata = await readRuntime(runtime, selected.profile.id);
  if (metadata.profileHash !== selected.profileHash) throw new Error("runtime profileHash differs from the host config");
  // The runtime's host contract admits the bundle by its facts; the plan
  // supplies the default identity.
  const bundle = decodeBundle(bytes);
  const admission = admitBundle(bundle, admissionHost(metadata.document, metadata.profileHash, metadata.hostAbi));
  if (!admission.ok) throw new Error(`this runtime does not admit the application: ${describeRejection(admission)}`);
  const plan = JSON.parse(new TextDecoder().decode(findSection(bundle, BUNDLE_SECTION.plan)!)) as ResolvedBuildPlan;
  // The icon section (the application's `app.icon`) is the icon default. The
  // author comes from --author, or from the `app` section of the
  // application's host config when `pocket pack` runs in its directory.
  const icon = findSection(bundle, BUNDLE_SECTION.icon);
  const app = selected.application?.value.app;
  const declaredAuthor = app && appIdentity(app, appOutput(app)).id === plan.app.id ? app.author : undefined;
  const identity: RepackIdentity = {
    id: options.id ?? plan.app.id, title: options.title ?? plan.app.title,
    author: options.author ?? declaredAuthor ?? "Unspecified", version: options.version ?? plan.app.version,
    ...(options.icon ? { icon: new Uint8Array(readFileSync(resolve(cwd, options.icon))) } : icon ? { icon } : {}),
  };
  await admitRepackBundle(bytes, metadata, identity);
  const result = await adapter.repack({ runtime, bundle: bytes, identity });
  const output = resolve(cwd, options.output ?? `${plan.app.output}${adapter.extension ?? ".bin"}`);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, result);
  console.log(`✓ Package: ${output} (${result.length} bytes)`);

  if (options.deploy) {
    const runDeploy = async () => {
      let toolchainPaths: Record<string, string> = {};
      let binaries: string[] = [];
      if (adapter.toolchain) {
        const host = currentHost();
        if (!host) throw new Error("pack deploy toolchain requires a supported CLI host");
        const descriptor: TargetDescriptor = {
          id: adapter.toolchain.target, title: selected.target?.title ?? selected.profile.id,
          hosts: HOST_IDS, toolchain: adapter.toolchain,
          contract: { kind: "profile", target: selected.profile.id, registry: () => profileRegistry(selected.profile) },
        };
        const installed = requireToolchain(descriptor);
        toolchainPaths = Object.fromEntries(Object.entries(installed?.components ?? {}).map(([name, c]) => [name, c.path ?? c.toolchain!]));
        binaries = Object.values(installed?.components ?? {})
          .filter(c => c.kind === "archive" || c.kind === "cargo-install")
          .map(c => join(c.path!, "bin")).filter(existsSync);
      }
      const deployContext: PackDeployContext = {
        profile: selected.profile,
        profileHash: selected.profileHash,
        configDirectory: targetRoot,
        appConfigDirectory: dirname((selected.application ?? selected.config!).path),
        output,
        bundlePath,
        runtime,
        args: Object.freeze([...(options.args ?? [])]),
        toolchainPaths,
        async run(command, runOptions = {}) {
          if (!command.length) throw new Error("deploy command must not be empty");
          const runCwd = resolve(targetRoot, runOptions.cwd ?? ".");
          const child = Bun.spawn([...command], {
            cwd: runCwd,
            env: {
              ...process.env, ...runOptions.env,
              PATH: [...binaries, runOptions.env?.PATH ?? process.env.PATH ?? ""].join(":"),
            },
            stdout: "inherit", stderr: "inherit",
          });
          const status = await child.exited;
          if (status !== 0 || child.signalCode) throw new Error(`${command[0]} failed: ${child.signalCode ?? status}`);
        },
      };
      await adapter.deploy!(deployContext);
    };
    if (adapter.toolchain) await withSharedLock(targetLock(storeLayout(), adapter.toolchain.target), runDeploy);
    else await runDeploy();
  }
  return output;
}
