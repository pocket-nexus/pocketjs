import { defineHostConfig } from "@pocketjs/framework/host-config";

export default defineHostConfig({
  host: "psp",
  app: {
    id: "dev.pocket-nexus.shenzhen",
    title: "Shenzhen Cruise",
    version: "1.0.0",
    entry: "main.tsx",
    output: "shenzhen",
    framework: "solid",
    viewport: { fixed: { logical: [480, 272], presentation: "integer-fit" } },
    features: ["text.glyphs.baked", "input.buttons"],
    fonts: {
      slots: [
        { slot: 25, face: "regular", px: 11, lineHeight: 15 },
      ],
    },
  },
});
