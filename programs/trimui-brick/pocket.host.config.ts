import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { parsePocketProfile } from "../../framework/src/profile.ts";
import { cargo, defineHostConfig } from "../../framework/src/host-config.ts";
import profile from "./pocket.host.json" with { type: "json" };

/** Services this program composes: evdev buttons, baked glyphs, audio.pcm
 * streams (ALSA) and a package's worker with an HTTPS http node, on the
 * Brick's one fixed display. */
export const TRIMUI_BRICK_CAPABILITIES: readonly string[] = ["input.buttons", "text.glyphs.baked", "audio.pcm", "net.http", "runtime.worker"];

const selected = parsePocketProfile(profile);
const absent = selected.capabilities.filter(capability => !TRIMUI_BRICK_CAPABILITIES.includes(capability));
if (absent.length || selected.display.dynamicViewport || selected.display.auxiliary) {
  throw new Error(`${selected.id}: host contract promises capabilities absent from this program${absent.length ? `: ${absent.join(", ")}` : ""}`);
}

export default defineHostConfig({
  host: "./pocket.host.json",
  build: {
    hosts: ["linux-arm64", "linux-x64"],
    steps: cargo({ manifest: "../../Cargo.toml", package: "pocket-trimui-brick", targetDirectory: "{outdir}/cargo", release: true }),
    sourceInputs: ["Cargo.toml", "build.rs", "src", "pocket.host.json", "../../Cargo.toml", "../../Cargo.lock", "../../rust-toolchain.toml",
      ...["hooks", "fbdev", "evdev", "alsa", "worker"].flatMap(name => [`../../platforms/linux/${name}/Cargo.toml`, `../../platforms/linux/${name}/src`]),
      ...["pocket-gles", "pocket-gles2"].flatMap(name => [`../../devices/gles/${name}/Cargo.toml`, `../../devices/gles/${name}/src`]),
      ...["spec", "drivers", "core", "raster", "package", "modules/media", "runtime", "guest-rquickjs", "profile-build", "render"].flatMap(name => [`../../engine/${name}/Cargo.toml`, `../../engine/${name}/src`]),
    ],
    artifact: "{outdir}/runtime",
    run(context) {
      const directory = resolve(context.outdir, "runtime"); mkdirSync(directory, { recursive: true });
      copyFileSync(resolve(context.outdir, "cargo/release/pocket-trimui-brick"), resolve(directory, "pocket-trimui-brick"));
    },
  },
});
