import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUNDLE_SECTION, decodeBundle } from "../contracts/spec/bundle.ts";
import { defineHostConfig, defineHostTarget, type PakAssetBaker } from "../framework/src/host-config.ts";
import { resolveTexFormatName } from "../contracts/spec/spec.ts";
import { TEX_FORMAT } from "../framework/src/host.ts";
import { get as pakGet, loadPack, resetPack } from "../framework/src/pak.ts";
import type { PocketProfile } from "../framework/src/profile.ts";
import { compileApplication } from "../tools/compile-app.ts";

const root = resolve(import.meta.dir, "..");
const temporary: string[] = [];

afterEach(() => {
  resetPack();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function scratch(prefix = "pocketjs-pak-assets-"): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temporary.push(path);
  return path;
}

function testProfile(id: string): PocketProfile {
  return {
    format: "pocket-host/2",
    id,
    platform: "esp-idf",
    form: "takeover",
    cadences: [60],
    display: {
      logicalViewports: [[320, 240]],
      presentations: ["native"],
      rasterDensity: 1,
      animation: "repaint",
    },
    panel: { primary: [320, 240] },
    capabilities: ["input.touch", "text.glyphs.baked", "custom.renderer"],
  };
}

describe("custom .pak asset bakers and host texture format export", () => {
  test("TEX_FORMAT is exported from @pocketjs/framework/host", () => {
    expect(TEX_FORMAT.RGBA8).toBe(0);
    expect(TEX_FORMAT.BGR565).toBe(1);
    expect(TEX_FORMAT.ABGR4444).toBe(2);
    expect(TEX_FORMAT.INDEXED8).toBe(3);
    expect(TEX_FORMAT.RGB565).toBe(4);
    expect(resolveTexFormatName("rgb565")).toBe(TEX_FORMAT.RGB565);
    expect(resolveTexFormatName("bgr565")).toBe(TEX_FORMAT.BGR565);
  });

  test("defineHostTarget and defineHostConfig validate assets arrays", () => {
    const valid: PakAssetBaker = () => [];
    expect(defineHostTarget({ host: "./board.json", assets: [valid] }).assets).toEqual([valid]);
    expect(() => defineHostTarget({ host: "./board.json", assets: ["bad" as unknown as PakAssetBaker] })).toThrow(
      "assets must be an array of functions",
    );
    expect(() => defineHostConfig({ host: "web-app", assets: [42 as unknown as PakAssetBaker] })).toThrow(
      "assets must be an array of functions",
    );
  });

  test("pocket compile runs target and config asset bakers, packs entries, and records depfiles", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "node_modules/@pocketjs"), { recursive: true });
    symlinkSync(root, join(dir, "node_modules/@pocketjs/framework"), "dir");
    symlinkSync(join(root, "node_modules/solid-js"), join(dir, "node_modules/solid-js"), "dir");
    mkdirSync(join(dir, "src"), { recursive: true });

    writeFileSync(join(dir, "package.json"), JSON.stringify({
      name: "pak-assets-fixture",
      type: "module",
      dependencies: { "solid-js": "1.9.14" },
    }, null, 2));
    writeFileSync(join(dir, "board.host.json"), JSON.stringify(testProfile("test-custom-board"), null, 2));
    writeFileSync(join(dir, "src/data.bin"), new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    writeFileSync(join(dir, "src/helper.ts"), `export const MAGIC = new Uint8Array([1, 2, 3, 4]);\n`);
    writeFileSync(join(dir, "src/main.tsx"), [
      `import { mount } from "@pocketjs/framework";`,
      `import { View } from "@pocketjs/framework/components";`,
      `mount(() => <View style={{ width: 320, height: 240 }} />);`,
    ].join("\n"));

    writeFileSync(join(dir, "pocket.host.config.ts"), [
      `import { readFileSync } from "node:fs";`,
      `import { join } from "node:path";`,
      `import { defineHostConfig, defineHostTarget } from "@pocketjs/framework/host-config";`,
      `import { MAGIC } from "./src/helper.ts";`,
      ``,
      `const target = defineHostTarget({`,
      `  host: "./board.host.json",`,
      `  assets: [`,
      `    async (ctx) => {`,
      `      const rawPath = join(ctx.appDirectory, "data.bin");`,
      `      ctx.addInput(rawPath);`,
      `      ctx.addOptionalInput(join(ctx.appDirectory, "optional.json"));`,
      `      await ctx.addModuleInputs([join(ctx.appDirectory, "helper.ts")], ctx.configDirectory);`,
      `      return [{ key: "mesh:hero", data: new Uint8Array(readFileSync(rawPath)) }];`,
      `    },`,
      `  ],`,
      `});`,
      ``,
      `export default defineHostConfig({`,
      `  host: target,`,
      `  assets: [`,
      `    (ctx) => [{ key: "custom:meta", data: new Uint8Array([...MAGIC, ctx.rasterDensity]) }],`,
      `  ],`,
      `  app: {`,
      `    id: "dev.pocket-nexus.test.assets",`,
      `    title: "Assets Test",`,
      `    version: "0.1.0",`,
      `    entry: "src/main.tsx",`,
      `    output: "assets-test",`,
      `    framework: "solid",`,
      `    viewport: { fixed: { logical: [320, 240], presentation: "native" } },`,
      `    features: ["text.glyphs.baked", "input.touch", "custom.renderer"],`,
      `  },`,
      `});`,
    ].join("\n"));

    const outdir = join(dir, "out");
    const depfilePath = join(dir, "out/app.d");
    const result = await compileApplication({
      configPath: join(dir, "pocket.host.config.ts"),
      outdir,
      planRoot: join(dir, ".pocket"),
      depfile: depfilePath,
    });
    expect(result.bundle).toBeDefined();

    const bundle = decodeBundle(new Uint8Array(readFileSync(result.bundle!)));
    const pak = bundle.sections.find((s) => s.kind === BUNDLE_SECTION.pak)?.bytes;
    expect(pak).toBeDefined();
    loadPack(pak!.buffer.slice(pak!.byteOffset, pak!.byteOffset + pak!.byteLength) as ArrayBuffer);
    expect(Array.from(pakGet("mesh:hero"))).toEqual([0xde, 0xad, 0xbe, 0xef]);
    expect(Array.from(pakGet("custom:meta"))).toEqual([1, 2, 3, 4, 1]);

    const deps = readFileSync(depfilePath, "utf8");
    expect(deps).toContain(join(dir, "src/data.bin"));
    expect(deps).toContain(join(dir, "src/helper.ts"));
  }, 120_000);

  test("rejects reserved ui: keys and duplicate keys from asset bakers", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "node_modules/@pocketjs"), { recursive: true });
    symlinkSync(root, join(dir, "node_modules/@pocketjs/framework"), "dir");
    symlinkSync(join(root, "node_modules/solid-js"), join(dir, "node_modules/solid-js"), "dir");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({
      name: "pak-assets-invalid",
      type: "module",
      dependencies: { "solid-js": "1.9.14" },
    }, null, 2));
    writeFileSync(join(dir, "board.host.json"), JSON.stringify(testProfile("test-invalid-board"), null, 2));
    writeFileSync(join(dir, "src/main.tsx"), [
      `import { mount } from "@pocketjs/framework";`,
      `import { View } from "@pocketjs/framework/components";`,
      `mount(() => <View style={{ width: 320, height: 240 }} />);`,
    ].join("\n"));

    writeFileSync(join(dir, "reserved.config.ts"), [
      `import { defineHostConfig } from "@pocketjs/framework/host-config";`,
      `export default defineHostConfig({`,
      `  host: "./board.host.json",`,
      `  assets: [() => [{ key: "ui:styles", data: new Uint8Array([1]) }]],`,
      `  app: {`,
      `    entry: "src/main.tsx",`,
      `    output: "reserved",`,
      `    framework: "solid",`,
      `    viewport: { fixed: { logical: [320, 240], presentation: "native" } },`,
      `    features: ["text.glyphs.baked"],`,
      `  },`,
      `});`,
    ].join("\n"));

    await expect(
      compileApplication({
        configPath: join(dir, "reserved.config.ts"),
        outdir: join(dir, "out-reserved"),
        planRoot: join(dir, ".pocket"),
      }),
    ).rejects.toThrow();

    writeFileSync(join(dir, "dup.config.ts"), [
      `import { defineHostConfig } from "@pocketjs/framework/host-config";`,
      `export default defineHostConfig({`,
      `  host: "./board.host.json",`,
      `  assets: [`,
      `    () => [{ key: "scene:a", data: new Uint8Array([1]) }],`,
      `    () => [{ key: "scene:a", data: new Uint8Array([2]) }],`,
      `  ],`,
      `  app: {`,
      `    entry: "src/main.tsx",`,
      `    output: "dup",`,
      `    framework: "solid",`,
      `    viewport: { fixed: { logical: [320, 240], presentation: "native" } },`,
      `    features: ["text.glyphs.baked"],`,
      `  },`,
      `});`,
    ].join("\n"));

    await expect(
      compileApplication({
        configPath: join(dir, "dup.config.ts"),
        outdir: join(dir, "out-dup"),
        planRoot: join(dir, ".pocket"),
      }),
    ).rejects.toThrow();
  }, 120_000);
});
