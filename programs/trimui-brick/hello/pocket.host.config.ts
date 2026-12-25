import { defineHostConfig } from "@pocketjs/framework/host-config";

export default defineHostConfig({
  host: "../pocket.host.json",
  app: {
    id: "dev.trimui-brick.hello",
    title: "PocketJS on the Brick",
    version: "0.1.0",
    entry: "main.tsx",
    output: "brick-hello",
    framework: "solid",
    viewport: { logical: [512, 384], presentation: "native" },
    features: ["input.buttons", "text.glyphs.baked", "audio.pcm"],
  },
});
