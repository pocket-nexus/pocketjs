import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { exportSdk, parseSdkExport, verifySdk } from "./archive.ts";
import { exportReleasedSdk } from "./fetch.ts";
import { releaseVersion } from "./manifest.ts";
import { FAST_RASTER, sdkFeatures } from "./receipt.ts";

export const SDK_USAGE = "pocket sdk export --triple <rust-target> --out <directory> [--fast-raster] [--version <version>]\npocket sdk export --cargo --out <program-directory> [--fast-raster]\npocket sdk build --triple <rust-target> --out <directory> [--fast-raster] [--toolchain <compiler>] [--cargo <path>] [--cargo-arg <flag>]\npocket sdk verify --dir <directory>";
function take(args: string[], name: string): string | undefined {
  const index = args.findIndex(arg => arg === "--" + name || arg.startsWith("--" + name + "="));
  if (index < 0) return;
  const item = args[index]!, attached = item.indexOf("=");
  const value = attached < 0 ? args[index + 1] : item.slice(attached + 1);
  if (!value || value.startsWith("--")) throw new Error("--" + name + " requires a value");
  args.splice(index, attached < 0 ? 2 : 1); return value;
}
function flag(args: string[], name: string): boolean {
  const index = args.indexOf("--" + name);
  if (index >= 0) args.splice(index, 1);
  return index >= 0;
}
function cargoTemplate(out: string, fastRaster: boolean): void {
  if (existsSync(out)) throw new Error("program output already exists: " + out);
  mkdirSync(join(out, "src"), { recursive: true });
  // The archive crate is not on a registry: the template names this release's
  // source tag, as tests/fixtures/out-of-tree-rust names a git revision.
  const archive = 'pocket-archive = { git = "https://github.com/pocket-nexus/pocketjs", tag = "v' + releaseVersion() + '", default-features = false, features = ' + JSON.stringify(sdkFeatures(fastRaster)) + ' }';
  writeFileSync(join(out, "Cargo.toml"), '[package]\nname = "pocket-program"\nversion = "0.1.0"\nedition = "2021"\nlicense = "MIT"\n\n[lib]\ncrate-type = ["staticlib"]\n\n[dependencies]\n' + archive + '\n\n[profile.release]\npanic = "abort"\n');
  writeFileSync(join(out, "src/lib.rs"), "#![no_std]\n// Add Rust drivers here; this crate produces the program's only Rust archive.\npub use pocket_archive::*;\n");
}
export async function sdkCommand(input: string[]): Promise<number> {
  const args = [...input];
  try {
    if (!args.length || args.includes("--help")) { console.log(SDK_USAGE); return 0; }
    const action = args.shift();
    if (action === "verify") {
      const directory = take(args, "dir");
      if (!directory || args.length) throw new Error("sdk verify requires --dir <directory>");
      const manifest = verifySdk(resolve(directory));
      console.log("Pocket SDK verified: " + manifest.build.triple + " (" + manifest.status + "; " + manifest.build.features.join(", ") + ")");
    } else if (action === "build") {
      const options = parseSdkExport(args), manifest = await exportSdk(options);
      console.log("Pocket SDK candidate built: " + options.out + "\n" + manifest.build.archive);
    } else if (action === "export") {
      const cargo = flag(args, "cargo"), fastRaster = flag(args, FAST_RASTER);
      const out = take(args, "out"), triple = take(args, "triple"), version = take(args, "version"), manifestUrl = take(args, "manifest-url");
      if (!out || args.length) throw new Error("sdk export requires --out and accepts release download options only; use sdk build for source compilation");
      if (cargo) {
        if (triple || version || manifestUrl) throw new Error("Cargo template export accepts only --cargo, --out and --fast-raster");
        cargoTemplate(resolve(out), fastRaster);
      } else {
        if (!triple) throw new Error("sdk export requires --triple");
        await exportReleasedSdk(triple, resolve(out), { version: releaseVersion(version), manifestUrl, fastRaster });
      }
      console.log("Pocket SDK exported: " + resolve(out));
    } else throw new Error("unknown sdk command: " + action);
    return 0;
  } catch (error) { console.error("Pocket SDK: " + (error instanceof Error ? error.message : String(error)) + "\n" + SDK_USAGE); return 1; }
}
