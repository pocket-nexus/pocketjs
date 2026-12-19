import { defineHostConfig } from "@pocketjs/framework/host-config";

// ThreeRT Production Scenes (Amazon Lumberyard Bistro Night + Beeple Zero-Day) on PlayStation 3.
export default defineHostConfig({
  hosts: ["ps3-runtime"],
  app: {
    id: "dev.pocket-nexus.ps3-threert-scenes",
    title: "ThreeRT Scenes on PS3",
    version: "0.1.0",
    entry: "main.tsx",
    output: "ps3-threert-scenes",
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
