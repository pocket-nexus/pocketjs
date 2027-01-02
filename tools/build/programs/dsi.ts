import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { compilerOnly, type RuntimeBuild, type RuntimeBuildContext } from "../../../framework/src/host-config.ts";
import { canonicalProfileJson, hashPocketProfile } from "../../../framework/src/profile.ts";
import { POCKET_BINDING_GENERATION } from "../../../contracts/spec/binding-generation.ts";
import { POCKET_PROFILES } from "../../../hosts/index.ts";
import { prepareNativeDsi, runDsiMake } from "../dsi/native.ts";
import { containerPathFor } from "../toolchains/3ds.ts";
import { repackDsi, DSI_RUNTIME_FILE } from "../../repack/dsi.ts";
import { writeRuntimeManifest } from "../../runtime/manifest.ts";
import { exportProfile } from "../../profile-export.ts";
import { requireProgramProfile } from "./application.ts";
import { repository, nativeSources, buildHosts, handheldLock } from "./handheld-common.ts";

const profile = POCKET_PROFILES["nintendo-dsi"];
const PROGRAM = "programs/dsi";

/** The generic DSi ROM: the runtime with an empty bundle slot, which tools/repack/dsi.ts fills. */
export async function buildDsi(out: string, context?: RuntimeBuildContext): Promise<string> {
  const outdir = resolve(out);
  const buildDirectory = context ? resolve(context.outdir, "native") : `${outdir}.native`;
  mkdirSync(buildDirectory, { recursive: true });
  // pocket_profile.h is the exported profile; the ROM's make includes it from here.
  exportProfile({ profile, profileHash: hashPocketProfile(profile), hostAbi: POCKET_BINDING_GENERATION, dependencies: [] },
    buildDirectory);
  // The runtime's facade composes the host's displays and input over the native program. The
  // native program keeps its CPU raster (software-only) and takes its host hooks from platforms/dsi.
  const native = await prepareNativeDsi({
    packageName: "pocket-native-program",
    archiveName: "libpocket_native_program.a",
    targetDirectory: join(repository, ".pocket-build/native/dsi"),
    cargoArgs: ["--no-default-features", "--features", "software-only,host-hooks",
      "--config", 'profile.release.package."pocket-native-program".opt-level=3'],
    roots: [outdir, buildDirectory],
    context,
  });
  const program = join(outdir, DSI_RUNTIME_FILE);
  rmSync(program, { force: true });
  await runDsiMake({
    directory: join(repository, PROGRAM),
    mounts: native.mounts,
    profile,
    context,
    environment: {
      POCKETJS_ROOT: containerPathFor(repository, native.mounts),
      POCKETJS_TARGET: profile.id,
      POCKETJS_HOST_ABI: String(POCKET_BINDING_GENERATION),
      POCKETJS_PROFILE_JSON: canonicalProfileJson(profile),
      POCKETJS_PROFILE_HASH: hashPocketProfile(profile),
      POCKETJS_RUNTIME_LIB: containerPathFor(native.library, native.mounts),
      POCKETJS_QUICKJS_DIR: containerPathFor(native.quickJsDirectory, native.mounts),
      POCKETJS_PROFILE_DIR: containerPathFor(buildDirectory, native.mounts),
      POCKETJS_BUILD_DIR: containerPathFor(join(buildDirectory, "objects"), native.mounts),
      POCKETJS_OUT_DSI: containerPathFor(program, native.mounts),
    },
  });
  await writeRuntimeManifest(outdir, { target: profile.id, hostAbi: POCKET_BINDING_GENERATION,
    profile, files: [DSI_RUNTIME_FILE] });
  return outdir;
}

export const build: RuntimeBuild = {
  sourceInputs: [
    ...nativeSources("engine/spec", "engine/drivers", "engine/core", "engine/package", "engine/runtime", "programs/sdk/archive", "engine/render", "programs/native/runtime", "engine/guest-quickjs"),
    ...["main.c", "package_source.c", "package_source.h", "Makefile"].map(path => resolve(repository, PROGRAM, path)),
    resolve(repository, "programs/native/quickjs"),
    ...["hooks.c", "input.c", "input.h", "input_source.c", "input_source.h", "display.c", "display.h",
      "present.c", "present.h", "bundle.c", "bundle.h", "atomics.c", "profile.c", "profile.h"]
      .map(path => resolve(repository, "platforms/dsi", path)),
  ],
  hosts: buildHosts,
  steps: compilerOnly(),
  artifact: "{outdir}/runtime",
  genericRuntime: { repack: repackDsi, extension: ".nds" },
  async run(context) {
    requireProgramProfile(context, profile);
    if (context.args.length) throw new Error("DSi generic runtime accepts no native overrides");
    await handheldLock("dsi", () => buildDsi(resolve(context.outdir, "runtime"), context));
  },
};
