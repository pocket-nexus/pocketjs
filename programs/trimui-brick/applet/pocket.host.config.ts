import { parsePocketProfile } from "../../../framework/src/profile.ts";
import { defineHostConfig } from "../../../framework/src/host-config.ts";
import profile from "./pocket.host.json" with { type: "json" };

/** The Brick program built for Pocket Applets: their 480x272 full-screen
 * layout at 2x on a 960x544 panel, which the program centres in the
 * 1024x768 display. Services: evdev buttons, baked glyphs, audio.pcm (SDL2
 * audio) and the applet's worker with an HTTPS http node. */
export const TRIMUI_BRICK_APPLET_CAPABILITIES: readonly string[] = ["input.buttons", "text.glyphs.baked", "audio.pcm", "net.http", "runtime.worker"];

const selected = parsePocketProfile(profile);
const absent = selected.capabilities.filter(capability => !TRIMUI_BRICK_APPLET_CAPABILITIES.includes(capability));
if (absent.length || selected.display.dynamicViewport || selected.display.auxiliary) {
  throw new Error(`${selected.id}: host contract promises capabilities absent from this program${absent.length ? `: ${absent.join(", ")}` : ""}`);
}

export default defineHostConfig({ host: "./pocket.host.json" });
