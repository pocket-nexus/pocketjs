import { defineHostConfig } from "@pocketjs/framework/host-config";

export default defineHostConfig({
  hosts: ["ipad2-ios9-dev"],
  app: {
    id: "dev.local.ipad2-hello",
    title: "iPad 2 Hello",
    version: "0.1.0",
    entry: "main.tsx",
    output: "ipad2-ios9-hello-main",
    framework: "solid",
    viewport: {
      fixed: { logical: [1024, 768], presentation: "native" },
    },
    features: ["text.glyphs.baked"],
  },
});
