import { defineHostConfig } from "@pocketjs/framework/host-config";

// Text no build saw, on a host with a system font (docs/SYSTEM-FONT.md) or
// without one: what tests/pocketui-sim.test.ts looks at frame by frame.
export default defineHostConfig({
  host: "../pocketui-desktop/pocket.host.json",
  app: {
    id: "dev.pocket-nexus.pocketui-system-font-test",
    title: "System font",
    version: "0.1.0",
    entry: "main.tsx",
    output: "pocketui-system-font-test",
    framework: "solid",
    viewport: { dynamic: { default: [640, 400], min: [320, 240], max: [1600, 1200] } },
    features: ["text.glyphs.baked", "input.buttons", "input.pointer", "input.scroll", "display.viewport.live"],
  },
});
