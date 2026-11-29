// Native PS3 Rust + QuickJS + PSL1GHT Make orchestration.
import { existsSync, mkdirSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join, resolve } from "node:path";
import type { RuntimeBuildContext } from "../../../framework/src/host-config.ts";
import { canonicalProfileJson, hashPocketProfile, type PocketProfile } from "../../../framework/src/profile.ts";
import { RUST_TOOLCHAINS } from "../toolchains/rust.ts";
import {
  containerPathFor,
  ensurePs3QuickJs,
  PS3_CONTAINER_IMAGE,
  runPs3Container,
} from "../toolchains/ps3.ts";
import type { Mount } from "../toolchains/3ds.ts";

export { containerPathFor, PS3_CONTAINER_IMAGE } from "../toolchains/ps3.ts";

const repository = resolve(import.meta.dir, "../../..");
export const PS3_RUST_TARGET_JSON = resolve(
  repository,
  "tools/build/toolchains/ps3/powerpc64-sony-ps3.json",
);
const PS3_RUST_TARGET_NAME = "powerpc64-sony-ps3";

async function capture(command: string, args: readonly string[], cwd = repository) {
  const child = Bun.spawn({ cmd: [command, ...args], cwd, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode: child.signalCode ? 128 : exitCode, stdout, stderr };
}

async function preflightContainer(): Promise<string> {
  if (!Bun.which("docker")) {
    throw new Error("PocketJS ps3: docker was not found on PATH; install OrbStack or Docker Desktop.");
  }
  const daemon = await capture("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (daemon.exitCode !== 0) {
    throw new Error(`PocketJS ps3: Docker daemon is not responding.\n${daemon.stderr.trim()}`);
  }
  const image = await capture("docker", ["image", "inspect", "--format", "{{.Id}}", PS3_CONTAINER_IMAGE]);
  if (image.exitCode !== 0) {
    throw new Error(
      `PocketJS ps3: ${PS3_CONTAINER_IMAGE} image is not present locally. Run:\n  docker pull ${PS3_CONTAINER_IMAGE}`,
    );
  }
  return image.stdout.trim();
}

async function preflightRust(): Promise<{ rustup: string; toolchain: string; rustcPath: string }> {
  const rustup = Bun.which("rustup") ?? `${homedir()}/.cargo/bin/rustup`;
  if (!existsSync(rustup)) {
    throw new Error("PocketJS ps3: rustup not found (expected ~/.cargo/bin/rustup).");
  }
  const toolchain = RUST_TOOLCHAINS.ps3;
  const rustc = await capture(rustup, ["run", toolchain, "rustc", "--version"]);
  if (rustc.exitCode !== 0) {
    throw new Error(`PocketJS ps3: toolchain ${toolchain} is not installed. Run:\n  rustup toolchain install ${toolchain}`);
  }
  const components = await capture(rustup, ["component", "list", "--toolchain", toolchain, "--installed"]);
  if (!components.stdout.split(/\r?\n/).some((line) => line.startsWith("rust-src"))) {
    throw new Error(`PocketJS ps3: rust-src is required. Run:\n  rustup component add rust-src --toolchain ${toolchain}`);
  }
  const compiler = await capture(rustup, ["which", "--toolchain", toolchain, "rustc"]);
  if (compiler.exitCode !== 0) throw new Error("PocketJS ps3: cannot resolve pinned rustc");
  return { rustup, toolchain, rustcPath: compiler.stdout.trim() };
}

export interface NativePs3 {
  readonly imageId: string;
  readonly library: string;
  readonly quickJsDirectory: string;
  readonly mounts: readonly Mount[];
}

export async function prepareNativePs3(options: {
  packageName: string;
  archiveName: string;
  targetDirectory: string;
  cargoArgs?: readonly string[];
  roots: readonly string[];
  context?: RuntimeBuildContext;
}): Promise<NativePs3> {
  const imageId = await preflightContainer();
  const { rustup, toolchain, rustcPath } = await preflightRust();
  const targetDirectory = resolve(options.targetDirectory);
  const command = [
    rustup, "run", toolchain, "cargo", "rustc", "--locked", "--release",
    "-p", options.packageName, "--no-default-features", "--lib", "--crate-type", "staticlib",
    "--target", PS3_RUST_TARGET_JSON,
    "-Zjson-target-spec",
    "-Zbuild-std=core,alloc,compiler_builtins",
    "-Zbuild-std-features=compiler-builtins-mem",
    ...(options.cargoArgs ?? []),
  ];
  const env = {
    ...process.env,
    RUSTC: rustcPath,
    CARGO_TARGET_DIR: targetDirectory,
    CARGO_PROFILE_RELEASE_PANIC: "abort",
    CARGO_PROFILE_RELEASE_LTO: "true",
  };
  if (options.context) {
    await options.context.run(command, { cwd: repository, env });
  } else {
    const child = Bun.spawn(command, { cwd: repository, env, stdout: "inherit", stderr: "inherit" });
    if ((await child.exited) !== 0 || child.signalCode) {
      throw new Error(`PS3 ${options.packageName} compilation failed`);
    }
  }
  const library = join(targetDirectory, PS3_RUST_TARGET_NAME, "release", options.archiveName);
  if (!existsSync(library)) throw new Error(`PS3 archive build did not produce ${library}`);

  const mounts: Mount[] = [{ hostPath: repository, containerPath: "/repo" }];
  for (const path of [...options.roots, targetDirectory].map((p) => resolve(p))) {
    if (mounts.some((m) => path === m.hostPath || path.startsWith(`${m.hostPath}/`))) continue;
    mkdirSync(path, { recursive: true });
    mounts.push({ hostPath: path, containerPath: `/external${mounts.length}` });
  }

  const quickJsDirectory = join(repository, ".pocket-build/native/ps3/quickjs");
  await ensurePs3QuickJs(quickJsDirectory, imageId, mounts, options.context?.run);
  return { imageId, library, quickJsDirectory, mounts };
}

export async function runNativePs3Make(options: {
  directory: string;
  environment: Readonly<Record<string, string>>;
  mounts: readonly Mount[];
  profile: PocketProfile;
  context?: RuntimeBuildContext;
}): Promise<void> {
  const { environment, profile, mounts } = options;
  if (
    environment.POCKETJS_PROFILE_JSON !== canonicalProfileJson(profile) ||
    environment.POCKETJS_PROFILE_HASH !== hashPocketProfile(profile)
  ) {
    throw new Error("PocketJS ps3: native build requires the selected program profile");
  }
  await runPs3Container(
    `make -j${availableParallelism()}`,
    mounts,
    containerPathFor(options.directory, mounts),
    environment,
    `${options.directory}/Makefile`,
    PS3_CONTAINER_IMAGE,
    options.context?.run,
  );
}
