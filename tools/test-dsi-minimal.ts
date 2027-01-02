import { STABLE_RUST_TOOLCHAIN } from "./build/toolchains/rust.ts";
// Host contract runner for the DSi program: the units of the portable host code,
// then the program's composition (memory package source, DSi displays, DSi input
// source and the QuickJS facade) over the native program built with the device's
// CPU raster. The build machine compiles the same sources the ARM9 build does; the
// devkitARM-specific code (main.c, hooks for libnds, input.c, atomics.c, profile.c)
// runs only on the device.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { canonicalProfileJson, hashPocketProfile } from "../framework/src/profile.ts";
import { POCKET_BINDING_GENERATION } from "../contracts/spec/binding-generation.ts";
import { encodeBundle, encodeIdentity } from "../contracts/spec/bundle.ts";
import { POCKET_PROFILES } from "../hosts/index.ts";
import { exportProfile } from "./profile-export.ts";
import { ensureQuickJsSources } from "./build/toolchains/3ds.ts";
import { quickJsVendorObjects } from "./quickjs-vendor.ts";

const profile = POCKET_PROFILES["nintendo-dsi"];
const root = resolve(import.meta.dir, "..");
/** The DS key mapping's output for B and DOWN: CROSS (16384) and DOWN (64). */
const HELD_BUTTONS = 16384 | 64;

export function testDsiMinimal(out: string, bundlePath?: string): string {
  mkdirSync(out, { recursive: true });
  let commandIndex = 0;
  const run = (args: string[], env = process.env): string => {
    const result = Bun.spawnSync(args, { cwd: root, env, stdout: "pipe", stderr: "pipe" });
    const output = result.stdout.toString() + result.stderr.toString();
    writeFileSync(join(out, `${++commandIndex}.log`), `${args.join(" ")}\n${output}`);
    if (!result.success) throw new Error(`${args[0]} failed (${result.signalCode ?? result.exitCode}):\n${output}`);
    return output;
  };
  exportProfile({ profile, profileHash: hashPocketProfile(profile), hostAbi: POCKET_BINDING_GENERATION, dependencies: [] }, out);
  const cc = process.env.CC ?? "cc";
  const warnings = ["-std=c11", "-Wall", "-Wextra", "-Werror"];
  const includes = ["-I", "contracts/generated", "-I", "platforms/dsi", "-I", "programs/dsi", "-I", out];

  // The portable units: present, the key and touch mapping, the sources and the slot.
  const units = join(out, "units");
  run([cc, ...warnings, ...includes, "tests/fixtures/dsi-minimal/units.c", "platforms/dsi/input_source.c",
    "platforms/dsi/present.c", "platforms/dsi/bundle.c", "programs/dsi/package_source.c", "-o", units]);
  run([units]);

  // The native program with the device's raster (software-only), and no host-backend: the runtime
  // keeps its own CPU output, as on the device.
  const target = resolve(root, ".pocket-build/validation/dsi-minimal/cargo-target");
  run(["cargo", `+${STABLE_RUST_TOOLCHAIN}`, "rustc", "--lib", "--crate-type", "staticlib", "--locked", "-p", "pocket-native-program",
    "--no-default-features", "--features", "software-only,host-hooks", "--release", "--target-dir", target],
  { ...process.env, RUSTFLAGS: "-C panic=abort" });
  const quickjs = ensureQuickJsSources();
  const flags = ["-DPOCKET_QJS_BELLARD", "-DJS_NO_NAN_BOXING"];
  const objects = quickJsVendorObjects({ cc, quickjs, units: ["quickjs", "dtoa", "libregexp", "libunicode", "cutils"],
    flags: ["-std=gnu11", "-D_GNU_SOURCE", '-DCONFIG_VERSION="test"', ...flags, "-O1"],
    log: (command, output) => writeFileSync(join(out, `${++commandIndex}.log`), `${command.join(" ")}\n${output}`) });
  const binary = join(out, "runtime");
  run([cc, ...warnings, ...flags, ...includes,
    "-I", "engine/guest-quickjs/include", "-I", "programs/native/quickjs", "-I", "programs/native/runtime/include",
    "-isystem", quickjs, "tests/fixtures/dsi-minimal/runtime.c",
    "programs/dsi/package_source.c", "platforms/dsi/display.c", "platforms/dsi/input_source.c", "engine/guest-quickjs/src/guest.c",
    "-DPOCKET_QJS_HOST_PROFILE", `-DPOCKETJS_TARGET_ID="${profile.id}"`, `-DPOCKETJS_HOST_ABI=${POCKET_BINDING_GENERATION}`,
    "programs/native/quickjs/pocket_qjs_program.c",
    ...objects, join(target, "release/libpocket_native_program.a"), "-lm", "-lpthread", "-o", binary]);
  if (bundlePath) return run([binary, "--smoke", resolve(bundlePath)]);

  const makeBundle = (profileHash: string) => encodeBundle({
    hostAbi: POCKET_BINDING_GENERATION, profileHash, sections: [
      { kind: 1, bytes: encodeIdentity({ output: "minimal", id: "test.dsi.minimal", title: "Minimal memory source" }) },
      { kind: 2, bytes: new TextEncoder().encode(`{"animation":"repaint","profile":{"tickHz":60},"viewport":{"logical":[256,192],"presentation":"native","rasterDensity":1},"features":{}}`) },
      { kind: 3, bytes: new TextEncoder().encode(`if(ui.__host!=="nintendo-dsi"||ui.__hostAbi!==${POCKET_BINDING_GENERATION}||ui.__auxiliarySurface.root<=0)throw new Error("metadata");if(ui.svcOpen||ui.appTable)throw new Error("product provider");globalThis.__turns=0;globalThis.frame=(buttons)=>{if(buttons!==${HELD_BUTTONS})throw new Error("input");const n=ui.createNode(0);if(n<=0)throw new Error("core op");ui.destroyNode(n);__turns++};\0`) },
    ] });
  const valid = makeBundle(hashPocketProfile(profile));
  writeFileSync(join(out, "valid.pkb"), valid);
  // A plan for another raster density is refused at admission; a truncated bundle is refused at decode.
  writeFileSync(join(out, "mismatch.pkb"), encodeBundle({
    hostAbi: POCKET_BINDING_GENERATION, profileHash: hashPocketProfile(profile), sections: [
      { kind: 1, bytes: encodeIdentity({ output: "minimal", id: "test.dsi.minimal", title: "Minimal memory source" }) },
      { kind: 2, bytes: new TextEncoder().encode(`{"animation":"repaint","profile":{"tickHz":60},"viewport":{"logical":[256,192],"presentation":"native","rasterDensity":2},"features":{}}`) },
      { kind: 3, bytes: new TextEncoder().encode("globalThis.frame = () => {};\0") },
    ] }));
  writeFileSync(join(out, "truncated.pkb"), valid.subarray(0, valid.length - 8));
  const result = run([binary, join(out, "valid.pkb"), join(out, "mismatch.pkb"), join(out, "truncated.pkb")]);
  writeFileSync(join(out, "receipt.json"), JSON.stringify({ status: "passed", kind: "host contract; not hardware rendering", profileHash: hashPocketProfile(profile), canonicalProfileJson: canonicalProfileJson(profile), result }, null, 2) + "\n");
  return result;
}

if (import.meta.main) {
  const out = resolve(process.argv[2] ?? `.pocket-build/validation/dsi-minimal/${Date.now()}-${process.pid}`);
  console.log(testDsiMinimal(out, process.argv[3]));
}
