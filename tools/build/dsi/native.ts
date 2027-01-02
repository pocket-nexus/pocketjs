// Native mechanisms for the Nintendo DSi program (programs/dsi): the ARMv5TE runtime
// archive from Cargo's build-std, QuickJS for the ARM9, and the ROM's make in the
// devkitARM container the 3DS builds use (its libnds and calico come from there too).
import { existsSync, mkdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import type { RuntimeBuildContext } from "../../../framework/src/host-config.ts";
import { canonicalProfileJson, hashPocketProfile, type PocketProfile } from "../../../framework/src/profile.ts";
import { RUST_TOOLCHAINS } from "../toolchains/rust.ts";
import { containerPathFor, ensureQuickJs, runContainer, THREE_DS_CONTAINER_IMAGE, type Mount, type QuickJsTarget } from "../toolchains/3ds.ts";
import { capture } from "../3ds/native.ts";

const repository = resolve(import.meta.dir, "../../..");
/** The devkitARM image the 3DS builds pin, which carries libnds, calico and ndstool too. */
export const DSI_CONTAINER_IMAGE = THREE_DS_CONTAINER_IMAGE;
export const DSI_RUST_TARGET = "armv5te-none-eabi";

/**
 * QuickJS for the ARM9 in ARM mode at -O2, the configuration the speed build measures. The
 * facade and the guest are compiled by the ROM's own make with the same defines.
 */
export const DSI_QUICKJS_TARGET: QuickJsTarget = {
  label: "PocketJS dsi",
  architecture: DSI_RUST_TARGET,
  compileFlags: [
    "-O2", "-marm", "-march=armv5te", "-mtune=arm946e-s", "-std=gnu11",
    "-ffunction-sections", "-fdata-sections", "-w", "-Wno-incompatible-pointer-types",
    "-DJS_NO_NAN_BOXING", "-DCONFIG_VERSION='\"pocketdsi\"'", "-D__TM_GMTOFF=tm_gmtoff",
    "-include", "malloc.h", "-D_GNU_SOURCE", "-fno-strict-aliasing", "-funsigned-char",
  ],
};

async function preflightContainer(): Promise<string> {
  if (!Bun.which("docker")) {
    throw new Error("PocketJS dsi: docker was not found on PATH. The DSi toolchain (devkitARM, libnds, calico) only exists in a container.");
  }
  const daemon = await capture("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (daemon.exitCode !== 0) {
    throw new Error(`PocketJS dsi: the Docker daemon is not responding — start Docker Desktop and retry.\n${daemon.stderr.trim() || daemon.stdout.trim()}`);
  }
  const image = await capture("docker", ["image", "inspect", "--format", "{{.Id}}", DSI_CONTAINER_IMAGE]);
  if (image.exitCode !== 0) {
    throw new Error(`PocketJS dsi: the ${DSI_CONTAINER_IMAGE} image is not present locally. Run:\n  docker pull ${DSI_CONTAINER_IMAGE}`);
  }
  return image.stdout.trim();
}

async function preflightRust(): Promise<{ rustup: string; toolchain: string; rustcPath: string }> {
  const rustup = Bun.which("rustup") ?? join(process.env.HOME ?? "", ".cargo/bin/rustup");
  if (!existsSync(rustup)) throw new Error("PocketJS dsi: rustup not found (expected ~/.cargo/bin/rustup). Install Rust from https://rustup.rs.");
  const toolchain = RUST_TOOLCHAINS.dsi;
  const rustc = await capture(rustup, ["run", toolchain, "rustc", "--version"]);
  if (rustc.exitCode !== 0) throw new Error(`PocketJS dsi: the ${toolchain} toolchain is not installed. Run:\n  rustup toolchain install ${toolchain}`);
  const components = await capture(rustup, ["component", "list", "--toolchain", toolchain, "--installed"]);
  if (!components.stdout.split(/\r?\n/).some(line => line.startsWith("rust-src"))) {
    throw new Error(`PocketJS dsi: rust-src is required to build core and alloc for ${DSI_RUST_TARGET}. Run:\n  rustup component add rust-src --toolchain ${toolchain}`);
  }
  const compiler = await capture(rustup, ["which", "--toolchain", toolchain, "rustc"]);
  if (compiler.exitCode !== 0) throw new Error("PocketJS dsi: cannot resolve the pinned Rust compiler");
  return { rustup, toolchain, rustcPath: compiler.stdout.trim() };
}

export interface NativeDsi {
  readonly imageId: string;
  readonly library: string;
  readonly quickJsDirectory: string;
  readonly mounts: readonly Mount[];
}

/** The ARMv5TE runtime archive, and QuickJS for the ARM9, in the container's mounts. */
export async function prepareNativeDsi(options: {
  packageName: string; archiveName: string; targetDirectory: string;
  cargoArgs: readonly string[]; roots: readonly string[];
  context?: RuntimeBuildContext;
}): Promise<NativeDsi> {
  const imageId = await preflightContainer();
  const { rustup, toolchain, rustcPath } = await preflightRust();
  const targetDirectory = resolve(options.targetDirectory);
  const command = [rustup, "run", toolchain, "cargo", "rustc", "--locked", "--release", "-p", options.packageName,
    "--lib", "--crate-type", "staticlib", "--target", DSI_RUST_TARGET, "-Zbuild-std=core,alloc", ...options.cargoArgs];
  const env = { ...process.env, RUSTC: rustcPath, CARGO_TARGET_DIR: targetDirectory, CARGO_PROFILE_RELEASE_PANIC: "abort" };
  if (options.context) await options.context.run(command, { cwd: repository, env });
  else {
    const child = Bun.spawn(command, { cwd: repository, env, stdout: "inherit", stderr: "inherit" });
    if (await child.exited !== 0 || child.signalCode) throw new Error(`PocketJS dsi: ${options.packageName} compilation failed`);
  }
  const library = join(targetDirectory, DSI_RUST_TARGET, "release", options.archiveName);
  if (!existsSync(library)) throw new Error(`PocketJS dsi: the archive build did not produce ${library}`);
  const mounts: Mount[] = [{ hostPath: repository, containerPath: "/repo" }];
  for (const path of [...options.roots, targetDirectory].map(path => resolve(path))) {
    if (mounts.some(mount => path === mount.hostPath || path.startsWith(`${mount.hostPath}/`))) continue;
    mkdirSync(path, { recursive: true });
    mounts.push({ hostPath: path, containerPath: `/external${mounts.length}` });
  }
  const quickJsDirectory = join(repository, "dist/dsi/quickjs");
  await ensureQuickJs(quickJsDirectory, imageId, mounts, DSI_QUICKJS_TARGET);
  return { imageId, library, quickJsDirectory, mounts };
}

/** make in programs/dsi, with the profile the ROM must match and the inputs it reads. */
export async function runDsiMake(options: {
  directory: string; environment: Readonly<Record<string, string>>;
  mounts: readonly Mount[]; profile: PocketProfile; context?: RuntimeBuildContext;
}): Promise<void> {
  const { environment, profile, mounts } = options;
  if (environment.POCKETJS_PROFILE_JSON !== canonicalProfileJson(profile) ||
      environment.POCKETJS_PROFILE_HASH !== hashPocketProfile(profile)) {
    throw new Error("PocketJS dsi: the ROM build requires the selected program profile");
  }
  await runContainer(`make -j${availableParallelism()}`, mounts, containerPathFor(options.directory, mounts),
    environment, `${options.directory}/Makefile`, DSI_CONTAINER_IMAGE, options.context?.run);
}
