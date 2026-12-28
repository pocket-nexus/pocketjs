import { resolve } from "node:path";
import { POCKET_PROFILES } from "../../hosts/index.ts";
import { compileApplication } from "../../tools/compile-app.ts";
import { buildPspProgram, pspBundleInput } from "../../tools/psp.ts";
import { handheldLock } from "../../tools/build/programs/handheld-common.ts";

const directory = import.meta.dir;
const projectRoot = resolve(directory, "../..");
const outdir = resolve(directory, "target/app");
const verify = Bun.argv.includes("--verify");

await handheldLock("psp-shenzhen", async () => {
  const { bundle } = await compileApplication({
    configPath: resolve(directory, "../cruise/ui/pocket.host.config.ts"),
    target: "psp",
    projectRoot,
    outdir,
    planRoot: resolve(directory, "target/plans"),
  });
  if (!bundle) throw new Error("Missing City Cruise guest bundle");
  if (Bun.argv.includes("--guest")) return;
  await buildPspProgram({
    program: {
      directory,
      package: "pocketjs-shenzhen",
      xmb: resolve(directory, "target/generated/Psp.toml"),
    },
    profile: POCKET_PROFILES.psp,
    application: pspBundleInput(bundle, outdir),
    projectRoot,
    cargoArgs: ["--release", ...(verify ? ["--features", "verify"] : [])],
    outputDirectory: outdir,
  });
});
