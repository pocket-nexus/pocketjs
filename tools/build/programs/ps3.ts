import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { compilerOnly, type RuntimeBuild, type RuntimeBuildContext } from "../../../framework/src/host-config.ts";
import { canonicalProfileJson, hashPocketProfile } from "../../../framework/src/profile.ts";
import { POCKET_BINDING_GENERATION } from "../../../contracts/spec/binding-generation.ts";
import { POCKET_PROFILES } from "../../../hosts/index.ts";
import { containerPathFor, prepareNativePs3, runNativePs3Make } from "../ps3/native.ts";
import { writeRuntimeManifest } from "../../runtime/manifest.ts";
import { exportProfile } from "../../profile-export.ts";
import { requireProgramProfile } from "./application.ts";
import { buildHosts, handheldLock, nativeSources, repository } from "./handheld-common.ts";

const profile = POCKET_PROFILES["ps3-runtime"];
const PROGRAM_DIR = "programs/ps3";
export const PS3_RUNTIME_EBOOT = "EBOOT.BIN";
export const PS3_RUNTIME_PKG = "pocketjs-ps3.pkg";

export async function buildRuntimePs3(
  out: string,
  options?: { bundle?: string; context?: RuntimeBuildContext },
): Promise<string> {
  const outdir = resolve(out);
  const buildDirectory = options?.context ? resolve(options.context.outdir, "native") : `${outdir}.native`;
  mkdirSync(outdir, { recursive: true });
  mkdirSync(buildDirectory, { recursive: true });
  exportProfile(
    {
      profile,
      profileHash: hashPocketProfile(profile),
      hostAbi: POCKET_BINDING_GENERATION,
      dependencies: [],
    },
    buildDirectory,
  );

  const roots = [outdir, buildDirectory];
  if (options?.bundle) roots.push(resolve(options.bundle, ".."));

  const native = await prepareNativePs3({
    packageName: "pocket-native-program",
    archiveName: "libpocket_native_program.a",
    targetDirectory: join(repository, ".pocket-build/native/ps3"),
    cargoArgs: ["--features", "host-backend,host-hooks"],
    roots,
    context: options?.context,
  });

  const outEboot = join(outdir, PS3_RUNTIME_EBOOT);
  const outPkg = join(outdir, PS3_RUNTIME_PKG);
  rmSync(outEboot, { force: true });
  rmSync(outPkg, { force: true });

  const environment: Record<string, string> = {
    POCKETJS_ROOT: containerPathFor(repository, native.mounts),
    POCKETJS_TARGET: profile.id,
    POCKETJS_HOST_ABI: String(POCKET_BINDING_GENERATION),
    POCKETJS_PROFILE_JSON: canonicalProfileJson(profile),
    POCKETJS_PROFILE_HASH: hashPocketProfile(profile),
    POCKETJS_RUNTIME_LIB: containerPathFor(native.library, native.mounts),
    POCKETJS_QUICKJS_DIR: containerPathFor(native.quickJsDirectory, native.mounts),
    POCKETJS_BUILD_DIR: containerPathFor(buildDirectory, native.mounts),
    POCKETJS_OUT_EBOOT: containerPathFor(outEboot, native.mounts),
    POCKETJS_OUT_PKG: containerPathFor(outPkg, native.mounts),
  };
  if (options?.bundle) {
    environment.POCKETJS_BUNDLE_FILE = containerPathFor(resolve(options.bundle), native.mounts);
  }

  await runNativePs3Make({
    directory: join(repository, PROGRAM_DIR),
    mounts: native.mounts,
    profile,
    context: options?.context,
    environment,
  });

  await writeRuntimeManifest(outdir, {
    target: profile.id,
    hostAbi: POCKET_BINDING_GENERATION,
    profile,
    files: [PS3_RUNTIME_EBOOT, PS3_RUNTIME_PKG],
  });
  return outdir;
}

export const build: RuntimeBuild = {
  sourceInputs: [
    ...nativeSources(
      "engine/spec",
      "engine/drivers",
      "engine/core",
      "engine/package",
      "engine/runtime",
      "programs/sdk/archive",
      "engine/physics",
      "engine/raster",
      "engine/render",
      "programs/native/runtime",
      "engine/guest-quickjs",
    ),
    ...["main.c", "package_source.c", "package_source.h", "Makefile"].map((p) =>
      resolve(repository, PROGRAM_DIR, p),
    ),
    resolve(repository, "programs/native/quickjs"),
    ...[
      "hooks.c",
      "rsx_driver.c",
      "rsx_driver.h",
      "rsx3d.c",
      "rsx3d.h",
      "rsx3d_js.c",
      "rsx3d_js.h",
      "p3s_format.h",
      "spu_engine.c",
      "spu_engine.h",
      "spu_protocol.h",
      "spu_worker.c",
      "mc_tables.h",
      "input.c",
      "input.h",
      "input_source.c",
      "input_source.h",
      "devshell.c",
      "devshell.h",
      "shaders/ui.vp",
      "shaders/ui.fp",
      "shaders/pbr3d.vp",
      "shaders/pbr3d.fp",
      "shaders/sky3d.vp",
      "shaders/sky3d.fp",
      "shaders/unlit3d.vp",
      "shaders/unlit3d.fp",
      "shaders/bloom_quad.vp",
      "shaders/bloom_extract.fp",
      "shaders/bloom_blur.fp",
      "shaders/bloom_comp.fp",
      "shaders/earth3d.fp",
      "shaders/atmo3d.fp",
      "shaders/scene3d.vp",
      "shaders/scene3d.fp",
      "shaders/scene3d_fast.fp",
    ].map((p) => resolve(repository, "platforms/ps3", p)),
    resolve(repository, "tools/build/toolchains/ps3/powerpc64-sony-ps3.json"),
  ],
  hosts: buildHosts,
  steps: compilerOnly(),
  artifact: "{outdir}/runtime",
  async run(context) {
    requireProgramProfile(context, profile);
    const bundle = context.application?.bundle;
    await handheldLock("ps3", () =>
      buildRuntimePs3(resolve(context.outdir, "runtime"), { bundle, context }),
    );
  },
};
