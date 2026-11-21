import { defineHostConfig } from "@pocketjs/framework/host-config";

// apps/solid-aot-lab compiled by MicroTS for the Brick: 480x272 at 2x on the
// applet contract's 960x544 panel, linked into pocket-trimui-brick (--features aot).
export default defineHostConfig({
  host: "../../programs/trimui-brick/applet/pocket.host.json",
  app: {
    id: "dev.pocket-nexus.solid.aot.lab",
    title: "PocketJS: Solid AOT Feature Lab",
    version: "0.6.0",
    entry: "main.tsx",
    output: "solid-aot-lab-main",
    framework: "solid",
    viewport: { fixed: { logical: [480, 272], presentation: "native" } },
    features: ["text.glyphs.baked", "input.buttons"],
    aot: true,
    model: "compiled",
  },
});
