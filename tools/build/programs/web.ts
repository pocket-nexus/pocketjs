import { STABLE_RUST_TOOLCHAIN } from "../toolchains/rust.ts";
import { cadenceFor } from "../../../contracts/spec/admission.ts";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { cargo, type RuntimeBuild } from "../../../framework/src/host-config.ts";
import { POCKET_PROFILES } from "../../../hosts/index.ts";
import { writeRuntimeManifest } from "../../runtime/manifest.ts";
import { POCKET_BINDING_GENERATION } from "../../../contracts/spec/binding-generation.ts";
import { repository, buildHosts, nativeSources } from "./handheld-common.ts";
import { requireProgramProfile, requireApplication } from "./application.ts";

import { stageWebAssets, webAssetSources } from "../web-assets.ts";
import type { ResolvedBuildPlan } from "../../../framework/compiler/plan.ts";
import type { PocketProfile } from "../../../contracts/spec/profile.ts";
const profile = POCKET_PROFILES["web-app"];

/** The facts a browser page boots one application from (programs/web
 *  program.json; `pocket dev` sends the same object): identity, the host the
 *  plan was resolved for, the viewport, the turn rate and the enabled input
 *  features. */
export function webProgram(plan: ResolvedBuildPlan, host: PocketProfile, output: string) {
  const viewport = plan.viewport;
  return {
    output, packageId: plan.app.id, title: plan.app.title,
    host: host.id, hostAbi: POCKET_BINDING_GENERATION, viewport: viewport.logical, rasterDensity: viewport.rasterDensity,
    simHz: cadenceFor(plan.profile.tickHz, host.cadences) ?? plan.profile.tickHz,
    ...(plan.surfaces?.auxiliary ? { auxiliary: plan.surfaces.auxiliary.logical } : {}),
    ...(viewport.policy === "dynamic" ? { dynamic: host.display.dynamicViewport } : {}),
    // The page chooses its input facts (pointer or contacts, wheel, keyboard text) from these.
    features: Object.entries(plan.features ?? {}).filter(([, on]) => on).map(([id]) => id),
  };
}

export const wasmStep = cargo({ manifest: resolve(repository, "programs/web/wasm/Cargo.toml"), toolchain: STABLE_RUST_TOOLCHAIN, env: { CARGO_PROFILE_RELEASE_LTO: "true", CARGO_PROFILE_RELEASE_OPT_LEVEL: "s" }, target: "wasm32-unknown-unknown", targetDirectory: "{outdir}/cargo-target" });
export const build: RuntimeBuild = {
  sourceInputs: [...nativeSources("engine/spec", "engine/drivers", "engine/core", "engine/package", "engine/runtime", "programs/sdk/archive", "engine/raster", "engine/physics", "engine/modules/media", "engine/render", "programs/web/wasm", "engine/text", "engine/guest-web"), ...webAssetSources(), resolve(repository, "programs/web/main.js"), resolve(repository, "programs/web/index.html")],
  hosts: buildHosts, input: "bundle",
  steps: [wasmStep, cargo({ manifest: resolve(repository, "engine/text/Cargo.toml"), toolchain: STABLE_RUST_TOOLCHAIN, env: { CARGO_PROFILE_RELEASE_LTO: "true", CARGO_PROFILE_RELEASE_OPT_LEVEL: "s" }, target: "wasm32-unknown-unknown", targetDirectory: "{outdir}/cargo-text-target" })],
  artifact: "{outdir}/runtime",
  async run(context) {
    requireProgramProfile(context, profile);
    if (context.args.length) throw new Error("Web native recipe accepts no extra compiler arguments");
    const out = resolve(context.outdir, "runtime");
    mkdirSync(out, { recursive: true });
    const files = stageWebAssets(out, {
      wasm: resolve(context.outdir, "cargo-target/wasm32-unknown-unknown/release/pocketjs_wasm.wasm"),
      textWasm: resolve(context.outdir, "cargo-text-target/wasm32-unknown-unknown/release/pocket_text.wasm"),
    });
    const application = requireApplication(context);
    {
      mkdirSync(resolve(out, "dist"), { recursive: true });
      for (const [input, file] of [[application.jsPath, `dist/${context.output}.js`], [application.pakPath, `dist/${context.output}.pak`], [application.bundlePath, "app.pkb"]]) {
        copyFileSync(input!, resolve(out, file!)); files.push(file!);
      }
      copyFileSync(resolve(repository, "programs/web/index.html"), resolve(out, "index.html"));
      copyFileSync(resolve(repository, "programs/web/main.js"), resolve(out, "programs/web/main.js"));
      writeFileSync(resolve(out, "program.json"), JSON.stringify(webProgram(application.plan, context.profile, context.output)));
      files.push("index.html", "programs/web/main.js", "program.json");
    }
    await writeRuntimeManifest(out, { target: profile.id, profile: context.profile, hostAbi: POCKET_BINDING_GENERATION, files });
  },
};
