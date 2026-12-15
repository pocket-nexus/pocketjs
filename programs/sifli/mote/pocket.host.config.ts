import { defineHostConfig } from "@pocketjs/framework/host-config";

export default defineHostConfig({
  hosts: ["./pocket.host.json"],
  app: {
    id: "dev.pocket-nexus.mote",
    title: "Ocean Atlas",
    version: "0.1.0",
    entry: "app/main.tsx",
    output: "ocean-atlas",
    framework: "solid",
    viewport: { fixed: { logical: [480, 480], presentation: "native" } },
    features: ["ui.mote", "text.glyphs.baked", "input.touch", "input.buttons"],
    tickHz: 60,
  },
});
