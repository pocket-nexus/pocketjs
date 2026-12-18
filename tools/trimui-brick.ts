#!/usr/bin/env bun

// The TrimUI Brick program (programs/trimui-brick), as NextUI Tools paks:
//
//   bun tools/trimui-brick.ts libs                         copy libSDL2, libGLESv2 and libasound from the Brick for the linker
//   bun tools/trimui-brick.ts build [--aot <host config>]  the program for aarch64 Linux (glibc 2.33)
//   bun tools/trimui-brick.ts pak --out <Name.pak> (--package <app.pkb> | --aot <host config>)
//
// libs   adb-pulls the device's libraries into .pocket-build/trimui-brick/libs.
// build  exports the host contract and cross-compiles with cargo-zigbuild against those libraries.
//        With --aot, MicroTS first compiles that app to Rust and the program links it (--features aot).
// pak    admits --package against the exported contract with a build for this computer, builds,
//        and writes the program, app.pkb and launch.sh into <Name.pak> for /mnt/SDCARD/Tools/tg5040/.

import { $ } from "bun";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const out = join(root, ".pocket-build", "trimui-brick");
const config = "programs/trimui-brick/pocket.host.config.ts";
const profileRs = join(out, "profile", "pocket_profile.rs");
const libs = join(out, "libs");
const TARGET = "aarch64-unknown-linux-gnu";
// TrimUI's SDL2 (EGL on fb0 through its `mali` backend), PowerVR's GLES 2, ALSA.
const DEVICE_LIBS = ["/usr/trimui/lib/libSDL2-2.0.so.0", "/usr/lib/libGLESv2.so", "/usr/lib/libasound.so.2"];
// Child bun processes use this bun: the repository pins its version.
const bun = process.execPath;

const argv = process.argv.slice(2);
const option = (name: string) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

async function profile(): Promise<void> {
  await $`${bun} tools/pocket.ts host export --config ${config} --out ${join(out, "profile")}`.cwd(root);
}

async function pullLibs(): Promise<void> {
  mkdirSync(libs, { recursive: true });
  for (const path of DEVICE_LIBS) await $`adb pull ${path} ${libs}`;
  for (const [link, target] of [["libSDL2.so", "libSDL2-2.0.so.0"], ["libasound.so", "libasound.so.2"]] as const) {
    rmSync(join(libs, link), { force: true });
    symlinkSync(target, join(libs, link));
  }
  console.log(`trimui-brick: ${DEVICE_LIBS.join(", ")} -> ${libs}`);
}

async function build(aot?: string): Promise<string> {
  if (!existsSync(join(libs, "libGLESv2.so"))) throw new Error(`no ${join(libs, "libGLESv2.so")}; run: bun tools/trimui-brick.ts libs`);
  await profile();
  const env: Record<string, string | undefined> = { ...process.env, POCKETJS_PROFILE_RS: profileRs, POCKETJS_TRIMUI_BRICK_LIBS: libs };
  let features: string[] = [];
  let targetDir = join(out, "cargo");
  if (aot) {
    // The AOT compiler lays the app out with the UI core built to wasm.
    if (!existsSync(join(root, "platforms/web/pocketjs.wasm"))) await $`${bun} tools/wasm.ts`.cwd(root);
    const generated = join(out, "aot");
    await $`${bun} tools/pocket.ts compile --config ${resolve(aot)} --aot --out ${generated}`.cwd(root);
    env.TRIMUI_BRICK_AOT_GENERATED = generated;
    features = ["--features", "aot"];
    targetDir = join(out, "cargo-aot");
  }
  await $`cargo zigbuild --release -p pocket-trimui-brick ${features} --target ${TARGET}.2.33 --target-dir ${targetDir}`.cwd(root).env(env);
  const binary = join(targetDir, TARGET, "release", "pocket-trimui-brick");
  console.log(`trimui-brick: ${binary}`);
  return binary;
}

async function pak(): Promise<void> {
  const dest = option("--out");
  const bundle = option("--package");
  const aot = option("--aot");
  if (!dest || !bundle === !aot) throw new Error("pak needs --out and one of --package, --aot");
  // pak replaces the directory: refuse anything that is not a pak.
  if (!dest.replace(/\/$/, "").endsWith(".pak")) throw new Error(`--out ${dest}: the name must end in .pak`);
  if (bundle) {
    await profile();
    await $`cargo build -p pocket-trimui-brick --target-dir ${join(out, "host")}`.cwd(root).env({ ...process.env, POCKETJS_PROFILE_RS: profileRs });
    await $`${join(out, "host", "debug", "pocket-trimui-brick")} --check --package ${resolve(bundle)}`;
  }
  const binary = await build(aot);
  const dir = resolve(dest);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (bundle) copyFileSync(resolve(bundle), join(dir, "app.pkb"));
  for (const [from, name] of [[binary, "pocket-trimui-brick"], [join(root, "programs/trimui-brick/launch.sh"), "launch.sh"]] as const) {
    copyFileSync(from, join(dir, name));
    chmodSync(join(dir, name), 0o755);
  }
  console.log(`trimui-brick: ${dir}`);
}

switch (argv[0]) {
  case "libs":
    await pullLibs();
    break;
  case "build":
    await build(option("--aot"));
    break;
  case "pak":
    await pak();
    break;
  default:
    console.error("usage: bun tools/trimui-brick.ts libs | build [--aot <host config>] | pak --out <Name.pak> (--package <app.pkb> | --aot <host config>)");
    process.exit(2);
}
