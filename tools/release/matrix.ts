import { resolve } from "node:path";
import { exportSdk, parseSdkExport } from "./archive.ts";
import { FAST_RASTER, sdkFeatures, sdkId } from "./receipt.ts";
import { ESP_TOOLCHAIN_NAME, verifyEspToolchain } from "../build/toolchains/esp.ts";
import { BUILD_STD_NIGHTLY, STABLE_RUST_TOOLCHAIN } from "../build/toolchains/rust.ts";

const TARGETS = [
  ...["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu", "aarch64-apple-darwin",
    "thumbv6m-none-eabi", "thumbv7m-none-eabi", "thumbv7em-none-eabi", "thumbv7em-none-eabihf",
    "thumbv8m.main-none-eabi", "thumbv8m.main-none-eabihf", "riscv64gc-unknown-none-elf",
    "riscv32imc-unknown-none-elf", "riscv32imac-unknown-none-elf", "riscv32imafc-unknown-none-elf"]
    .map(triple => ({ triple, toolchain: STABLE_RUST_TOOLCHAIN, cargoArgs: [] as string[], rustflags: [] as string[] })),
  ...["armv6k-nintendo-3ds", "thumbv4t-none-eabi"].map(triple => ({ triple, toolchain: BUILD_STD_NIGHTLY,
    cargoArgs: ["-Zbuild-std=core,alloc", "-Zbuild-std-features=compiler-builtins-mem"], rustflags: [] })),
  { triple: "xtensa-esp32s3-none-elf", toolchain: ESP_TOOLCHAIN_NAME,
    cargoArgs: ["-Zbuild-std=core,alloc", "-Zbuild-std-features=compiler-builtins-mem"],
    // Work around Xtensa LLVM 22 SLP vectorization bug on vector comparisons
    // (stale boolean register read). Remove once upstream toolchain fixes:
    // https://github.com/espressif/llvm-project/issues/151
    rustflags: ["-Cno-vectorize-slp"] },
];
/** Each row is one target × feature set; the C SDK contains no Rust drivers. */
export const SDK_MATRIX = TARGETS.flatMap(target => [false, true].map(fastRaster =>
  ({ id: sdkId(target.triple, fastRaster), ...target, features: sdkFeatures(fastRaster) })));
export async function buildSdkMatrixRow(id: string, output: string, extra: string[] = []): Promise<void> {
  const row = SDK_MATRIX.find(row => row.id === id);
  if (!row) throw new Error("archive is absent from SDK release matrix: " + id);
  if (row.toolchain === ESP_TOOLCHAIN_NAME) {
    const output = (command: string[]) => {
      const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
      if (!result.success) throw new Error("Xtensa toolchain inspection failed: " + result.stderr);
      return result.stdout.toString();
    };
    verifyEspToolchain(output(["espup", "--version"]), output(["rustc", "+" + ESP_TOOLCHAIN_NAME, "-Vv"]));
  }
  const options = parseSdkExport(["--triple", row.triple, "--out", resolve(output), "--toolchain", row.toolchain,
    ...(row.features.includes(FAST_RASTER) ? ["--" + FAST_RASTER] : []), ...row.cargoArgs.map(flag => "--cargo-arg=" + flag),
    ...row.rustflags.map(flag => "--rustflag=" + flag), ...extra]);
  await exportSdk(options);
}
if (import.meta.main) {
  const [id, output, ...extra] = Bun.argv.slice(2);
  if (id === "--list") console.log(JSON.stringify(SDK_MATRIX));
  else {
    if (!id || !output) throw new Error("usage: matrix.ts <id> <output-directory> [SDK build options]");
    await buildSdkMatrixRow(id, output, extra);
  }
}
