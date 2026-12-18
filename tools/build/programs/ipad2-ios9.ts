import { nativeSources } from "./native-sources.ts";
import "../toolchains/ios/armv7-apple-ios.json";
import { compilerOnly, type RuntimeBuild } from "../../../framework/src/host-config.ts";
import { POCKET_PROFILES } from "../../../hosts/index.ts";
import { requireApplication, requireProgramProfile } from "./application.ts";
import { resolve } from "node:path";
const profile = POCKET_PROFILES["ipad2-ios9-dev"];
const ROOT = resolve(import.meta.dir, "../../..");

/** iPad 2 (iOS 9.3.5, jailbroken): needs the iPhoneOS9.3.sdk from Xcode 7.3.1
 *  and a quickjs-rs checkout, passed as `--sdk DIR --quickjs DIR`. */
export const build: RuntimeBuild = {
  hosts: ["darwin-arm64", "darwin-x64"],
  sourceInputs: nativeSources("native",
    "programs/ipad2-ios9/host.c",
    "programs/ipad2-ios9/runtime.c",
    "programs/ipad2-ios9/boot_sections.h",
    "programs/ipodtouch4/libc.c",
    "programs/ipodtouch4/crt_globals.c",
    "hosts/ipad2-ios9-dev/toolchain.json",
    "tools/ipad2-ios9.ts",
  ),
  steps: compilerOnly(),
  input: "bundle",
  artifact: "{outdir}/package/PocketJSHello.ipa",
  async run(context) {
    requireProgramProfile(context, profile);
    const application = requireApplication(context);
    await context.run([
      process.execPath, "--no-env-file", resolve(ROOT, "tools/ipad2-ios9.ts"), "build",
      "--bundle", application.bundlePath, "--out", context.outdir, ...context.args,
    ], { cwd: ROOT });
  },
};
