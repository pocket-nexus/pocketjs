import { defineHostConfig } from "@pocketjs/framework/host-config";

// Three.js r187 hardware RSX 3D showcase for PlayStation 3 with PocketJS SolidJS HUD overlay.
export default defineHostConfig({
  hosts: ["ps3-runtime"],
  app: {
    id: "dev.pocket-nexus.ps3-three-showcase",
    title: "Three.js r187 RSX Showcase",
    version: "0.1.0",
    entry: "main.tsx",
    output: "ps3-three-showcase",
    framework: "solid",
    viewport: {
      fixed: { logical: [[640, 360]], presentation: "native" },
    },
    features: [
      "text.glyphs.baked",
      "input.buttons",
      "input.analog.left",
      "input.analog.right",
    ],
  },
});
