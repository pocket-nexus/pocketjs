import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { compileAot } from "../tools/aot-compile.ts";
import { exportAotProfile } from "../tools/build/aot-profile.ts";
import { resolveAppPlan } from "../framework/compiler/app-plan.ts";
import { profileRegistry } from "../tools/profile-resolver.ts";
import { POCKET_PROFILES } from "../hosts/index.ts";
import { analyzeAot } from "../microts/compiler/aot-build.ts";
import { AOT_CARGO_ENV } from "../microts/compiler/cargo-target.ts";
import { parsePocketProfile } from "../framework/src/profile.ts";
import { decodePng, encodeImageEntry } from "../framework/compiler/pak.ts";
import { IMG_FLAG_LINEAR, IMG_FLAG_RLE, TEX_FORMAT } from "../contracts/spec/spec.ts";
import { encodePNG } from "../tools/png.ts";
import { missingHostWasm } from "../tools/wasm.ts";
const gba = POCKET_PROFILES["gba"];

const ROOT = resolve(import.meta.dir, "..");
const RUNS = resolve(ROOT, ".pocket-build/validation/aot-compile");
mkdirSync(RUNS, { recursive: true });
function temporary() { return mkdtempSync(join(RUNS, "test-")); }
const files = (path: string): string[] => readdirSync(path, { withFileTypes: true }).flatMap(item => item.isDirectory() ? files(join(path, item.name)) : [join(path, item.name)]);

describe("AOT application artifact", () => {
  test("compile --aot resolves an AOT application and emits input dependencies without a package", async () => {
    const directory = temporary();
    try {
      const source = resolve(ROOT, "apps/ipodnano-hero/pocket.host.config.ts");
      const out = join(directory, "generated"), dependencyFile = join(directory, "generated.d");
      const child = Bun.spawn([process.execPath, resolve(ROOT, "tools/pocket.ts"), "compile", "--aot", "--target", "ipodnano", "--config", source, "--project-root", ROOT, "--plan-dir", join(directory, "plans"), "--out", out, "--depfile", dependencyFile], { cwd: ROOT, env: { ...process.env, PATH: "" }, stdout: "pipe", stderr: "pipe" });
      const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect({ status, signal: child.signalCode, stderr }, stdout).toEqual({ status: 0, signal: null, stderr: "" });
      expect(existsSync(join(out, "include.rs"))).toBe(true);
      expect(files(out).some(file => /\.(?:pocket|js)$/.test(file))).toBe(false);
      const dependencies = readFileSync(dependencyFile, "utf8");
      expect(dependencies).toContain(source);
      expect(dependencies).toContain(resolve(ROOT, "apps/ipodnano-hero/app.ts"));
      expect(dependencies).toContain(resolve(ROOT, "hosts/ipodnano/pocket.host.json"));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 120_000);

  test("GBA and iPod nano generate source and assets with no native build process", async () => {
    const directory = temporary();
    try {
      // The application compiler has no executable native tools available.
      // A regression to the former wasm/Cargo subprocess fails this command.
      const script = `import {compileBuiltinAot} from ${JSON.stringify(resolve(ROOT, "tools/aot-compile.ts"))};\nfor(const target of ['gba','ipodnano']) await compileBuiltinAot(target,${JSON.stringify(directory)}+'/'+target);`;
      const child = Bun.spawn([process.execPath, "-e", script], { cwd: ROOT, env: { ...process.env, PATH: "" }, stdout: "pipe", stderr: "pipe" });
      const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect({ status, signal: child.signalCode, stderr }).toEqual({ status: 0, signal: null, stderr: "" });
      for (const target of ["gba", "ipodnano"]) {
        const out = join(directory, target), generated = files(out).map(path => relative(out, path));
        expect(generated).toContain("include.rs");
        expect(generated).toContain("mod.rs");
        expect(generated).toContain("app_model.rs");
        expect(generated.some(file => /font-\d+\.bin$/.test(file))).toBe(true);
        expect(generated.filter(file => file.endsWith(".img"))).toHaveLength(9);
        expect(generated.some(file => /\.(?:js|pocket|wasm|elf|gba|a|rock)$/.test(file))).toBe(false);
        expect(readFileSync(join(out, "include.rs"), "utf8")).not.toContain(directory);
        const dependencies = JSON.parse(readFileSync(join(out, "dependencies.json"), "utf8"));
        expect(dependencies.kind).toBe("aot");
        expect(dependencies.inputs.some((input: { path: string }) => input.path === resolve(ROOT, `apps/${target}-hero/main.tsx`))).toBe(true);
        expect(dependencies.inputs.some((input: { path: string }) => input.path === resolve(ROOT, `apps/${target}-hero/app.ts`))).toBe(true);
        expect(dependencies.inputs.some((input: { path: string }) => input.path.endsWith("Inter-Regular.ttf"))).toBe(true);
        expect(dependencies.outputs.some((output: { sources: string[] }) => output.sources.some(path => path.endsWith("assets/images/logo.png")))).toBe(true);
        expect(readFileSync(join(out, "dependencies.d"), "utf8")).toContain("dependencies.json:");
        // The program build exports the profile the compiler recorded for these sources.
        const exported = join(directory, `${target}-profile`);
        const hashBytes = dependencies.profileHash.slice(7).match(/../g).map((byte: string) => Number.parseInt(byte, 16)).join(", ");
        expect(readFileSync(exportAotProfile(dependencies, exported), "utf8")).toContain(`pub const PROFILE_HASH: [u8; 32] = [${hashBytes}];`);
        expect(() => exportAotProfile({ ...dependencies, profileHash: `sha256:${"0".repeat(64)}` }, exported)).toThrow("compiled for profile");
        const layers = JSON.parse(readFileSync(join(out, "layers.json"), "utf8"));
        // gba-hero states app.tickHz 30; ipodnano-hero runs at the default 60.
        expect(layers.tickRate).toBe(target === "gba" ? 30 : 60);
        expect(layers.layers.length > 0).toBe(target === "gba");
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 120_000);

  test("a Vue mount module generates its root and tracks imported model contracts", async () => {
    const project = temporary();
    try {
      writeFileSync(join(project, "main.ts"), "import App from './App.vue'; export default App;");
      writeFileSync(join(project, "App.vue"), `<script setup lang="ts">
import {View, Text} from '@pocketjs/framework/vue-vapor/components';
import {label} from './App';
</script><template><View class="w-[20] h-[20]"><Text>{{label}}</Text></View></template>`);
      writeFileSync(join(project, "App.d.ts"), "export declare const label: string;");
      const app = { id: "dev.test.vue-aot", title: "Vue AOT", version: "1.0.0", features: ["text.glyphs.baked"],
        entry: "main.ts", framework: "vue-vapor", aot: true, viewport: { fixed: { logical: [240,160], presentation: "native" } },
      } as const;
      const configPath = join(project, "pocket.host.config.ts");
      writeFileSync(configPath, `import { defineHostConfig } from "@pocketjs/framework/host-config";\nexport default defineHostConfig({ host: "gba", app: ${JSON.stringify(app)} });\n`);
      const resolved = resolveAppPlan(app, { target: "gba" }, profileRegistry(gba));
      if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
      const result = await compileAot({ plan: resolved.plan, projectRoot: project, configPath, outdir: join(project, "out") });
      expect(result.result.entry).toBe(join(project, "App.vue"));
      expect(result.dependencies).toContain(join(project, "App.d.ts"));
      expect(result.dependencies).toContain(join(project, "main.ts"));
      expect(result.dependencies).toContain(configPath);
      expect(result.files).toContain(join(project, "out/include.rs"));
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  test("images bake from the guest build's inputs: @Nx sibling, images.json format and sampling, texture size check", async () => {
    const project = temporary();
    try {
      const profile = parsePocketProfile({ format: "pocket-host/2", id: "aot-density-2", platform: "esp-idf", form: "takeover", cadences: [30],
        display: { logicalViewports: [[160, 120]], presentations: ["native"], rasterDensity: 2, animation: "repaint" },
        panel: { primary: [320, 240] }, capabilities: ["input.buttons", "text.glyphs.baked"] });
      const app = { id: "dev.test.aot-images", title: "AOT images", version: "1.0.0", features: ["text.glyphs.baked"],
        entry: "app.tsx", framework: "solid", aot: true, viewport: { logical: [160, 120], presentation: "native" } } as const;
      const resolved = resolveAppPlan(app, { target: profile.id }, profileRegistry(profile));
      if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
      const png = (path: string, width: number, height: number, value: number) =>
        writeFileSync(join(project, path), encodePNG(new Uint8Array(width * height * 4).fill(value), width, height));
      writeFileSync(join(project, "app.tsx"), `import {Image, View} from '@pocketjs/framework/solid/components';\nexport default function App(){return <View class="w-full h-full"><Image class="w-8 h-8" src="logo.png"/></View>}`);
      png("logo.png", 32, 32, 0x40);
      png("logo@2x.png", 64, 64, 0xc0);
      writeFileSync(join(project, "images.json"), JSON.stringify({ "logo.png": { format: "rgba4", linear: true } }));
      const out = join(project, "out");
      const result = await compileAot({ plan: resolved.plan, projectRoot: project, outdir: out });
      expect(readFileSync(join(out, "include.rs"), "utf8")).toContain(`{ let id = ui.core_mut().upload_img_entry(include_bytes!("images/image-0.img")); assert!(id >= 0); ui.register_image("logo.png", id); }`);
      const entry = readFileSync(join(out, "images/image-0.img"));
      expect([entry.readUInt16LE(0), entry.readUInt16LE(2), entry[4], entry[5], entry.length]).toEqual([64, 64, TEX_FORMAT.ABGR4444, IMG_FLAG_LINEAR, 8 + 64 * 64 * 2]);
      expect(entry.equals(encodeImageEntry(decodePng(readFileSync(join(project, "logo@2x.png"))), TEX_FORMAT.ABGR4444, IMG_FLAG_LINEAR))).toBe(true);
      expect(result.dependencies).toContain(join(project, "logo@2x.png"));
      expect(result.dependencies).toContain(join(project, "images.json"));
      const dependencies = JSON.parse(readFileSync(result.dependencyManifest, "utf8"));
      expect(dependencies.outputs.find((output: { file: string }) => output.file === "images/image-0.img").sources)
        .toEqual(expect.arrayContaining([join(project, "logo.png"), join(project, "logo@2x.png"), join(project, "images.json")]));
      expect(readFileSync(join(out, "dependencies.d"), "utf8")).toContain(join(project, "logo@2x.png"));

      const mono = { ...profile, capabilities: [...profile.capabilities, "display.grayscale"] };
      const gray = resolveAppPlan(app, { target: mono.id }, profileRegistry(mono));
      if (!gray.ok) throw new Error(JSON.stringify(gray.diagnostics));
      await compileAot({ plan: gray.plan, projectRoot: project, outdir: out });
      const cooked = readFileSync(join(out, "images/image-0.img"));
      expect([cooked[4], cooked[5]]).toEqual([TEX_FORMAT.INDEXED8, IMG_FLAG_LINEAR | IMG_FLAG_RLE]);
      expect([...cooked.subarray(8, 12)]).toEqual([192, 192, 192, 192]);

      png("logo@2x.png", 60, 60, 0xc0);
      await expect(compileAot({ plan: resolved.plan, projectRoot: project, outdir: out })).rejects.toThrow(`density asset ${join(project, "logo@2x.png")} is 60x60; expected 64x64`);
      rmSync(join(project, "logo@2x.png"));
      png("logo.png", 100, 60, 0x40);
      await expect(compileAot({ plan: resolved.plan, projectRoot: project, outdir: out })).rejects.toThrow("pak image: dims must be pow2 <= 512, got 100x60");
      png("logo.png", 32, 32, 0x40);
      writeFileSync(join(project, "images.json"), JSON.stringify({ "logo.png": { psm: 2 } }));
      await expect(compileAot({ plan: resolved.plan, projectRoot: project, outdir: out })).rejects.toThrow(/replaced by "format"/);
      writeFileSync(join(project, "images.json"), JSON.stringify({ "logo.png": { format: "bogus" } }));
      await expect(compileAot({ plan: resolved.plan, projectRoot: project, outdir: out })).rejects.toThrow(/unknown texture format/);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  test("every leaf of a conditional src is baked and registered; a missing leaf is an error at its element", async () => {
    const project = temporary();
    try {
      const profile = parsePocketProfile({ format: "pocket-host/2", id: "aot-src", platform: "esp-idf", form: "takeover", cadences: [30],
        display: { logicalViewports: [[240, 160]], presentations: ["native"], rasterDensity: 1, animation: "repaint" },
        panel: { primary: [240, 160] }, capabilities: ["input.buttons", "text.glyphs.baked"] });
      const app = { id: "dev.test.aot-src", title: "AOT src", version: "1.0.0", features: ["text.glyphs.baked"], entry: "app.tsx", framework: "solid",
        aot: true, model: "compiled", viewport: { fixed: { logical: [240, 160], presentation: "native" } } } as const;
      const resolved = resolveAppPlan(app, { target: profile.id }, profileRegistry(profile));
      if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
      writeFileSync(join(project, "app.ts"), `import { createSignal } from "solid-js";\nimport type { i32 } from "@pocketjs/framework/solid/std";\nexport const [level, setLevel] = createSignal<i32>(0);\n`);
      writeFileSync(join(project, "app.tsx"), `import { Image, Text, View } from "@pocketjs/framework/solid/components";\nimport { level } from "./app";\nexport default function App() {\n  return <View class="w-full h-full">\n    <Image class="w-4 h-4" src={level() > 1 ? "full.png" : level() > 0 ? "half.png" : "empty.png"} />\n    <Image class="w-4 h-4" src="logo.png" />\n    <Text>A</Text>\n  </View>;\n}\n`);
      for (const name of ["empty.png", "full.png", "half.png", "logo.png"]) writeFileSync(join(project, name), encodePNG(new Uint8Array(16 * 16 * 4).fill(0x80), 16, 16));
      const out = join(project, "out");
      const result = await compileAot({ plan: resolved.plan, projectRoot: project, outdir: out });
      const include = readFileSync(join(out, "include.rs"), "utf8");
      ["empty.png", "full.png", "half.png", "logo.png"].forEach((name, index) =>
        expect(include).toContain(`{ let id = ui.core_mut().upload_img_entry(include_bytes!("images/image-${index}.img")); assert!(id >= 0); ui.register_image(${JSON.stringify(name)}, id); }`));
      expect(files(join(out, "images")).map(path => relative(out, path)).sort()).toEqual(["images/image-0.img", "images/image-1.img", "images/image-2.img", "images/image-3.img"]);
      expect(result.dependencies).toContain(join(project, "half.png"));
      // A sprite-layer host bakes its background once: the changing image would stay frozen in it.
      const sprites = resolveAppPlan(app, { target: "gba" }, profileRegistry(gba));
      if (!sprites.ok) throw new Error(JSON.stringify(sprites.diagnostics));
      await expect(compileAot({ plan: sprites.plan, projectRoot: project, outdir: join(project, "gba") })).rejects.toThrow(`${join(project, "app.tsx")}:5:5: error: gba layers: <Image>: a conditional src outside a layout-baked page has no sprite layer`);
      rmSync(join(project, "half.png"));
      await expect(compileAot({ plan: resolved.plan, projectRoot: project, outdir: out })).rejects.toThrow(`${join(project, "app.tsx")}:5:5: error: image "half.png" not found`);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  test("custom app theme and application tick rate are isolated across compilations", async () => {
    const project = temporary();
    try {
      const entry = join(project, "app.tsx");
      writeFileSync(entry, `import {View} from '@pocketjs/framework/solid/components';\nexport default function App(){return <View class="w-[20] h-[20] animate-app-fade"/>}`);
      const app = { id: "dev.test.aot", title: "AOT", version: "1.0.0", features: ["text.glyphs.baked"],
        entry: "app.tsx", framework: "solid", aot: true, tickHz: 30, viewport: { fixed: { logical: [240,160], presentation: "native" } },
        theme: { keyframes: { fade: { from: {opacity: 0}, to: {opacity: 1} } }, animation: { "app-fade": "fade 1s linear" } },
      } as const;
      // Without a config path the plan's settings are registered for the entry's directory.
      const resolved = resolveAppPlan(app, { target: "gba" }, profileRegistry(gba));
      if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
      const first = await compileAot({ plan: resolved.plan, projectRoot: project, outdir: join(project, "out") });
      expect(first.result.program.styles.anims.length).toBeGreaterThan(0);
      expect(first.result.program.styles.anims[0]!.tracks[0]!.segments.at(-1)!.t1).toBe(30);
      expect(() => analyzeAot(entry, { strict: true })).toThrow("animate-app-fade");
      await expect(compileAot({ plan: resolved.plan, projectRoot: project, outdir: join(project, "missing-wasm"), wasmPath: join(project, "absent.wasm") }))
        .rejects.toThrow(`AOT: the layout oracle passed as wasmPath does not exist: ${join(project, "absent.wasm")}`);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  // The installed-package case runs in the packed package (npm-package.test.ts).
  test("a checkout missing the layout oracle names the command that builds it", () => {
    expect(existsSync(join(ROOT, "programs/web/wasm/Cargo.toml"))).toBe(true);
    expect(missingHostWasm("the layout oracle")).toBe(`the layout oracle ${join(ROOT, "platforms/web/pocketjs.wasm")} is missing; ` +
      `build it with \`bun tools/wasm.ts\` in ${ROOT} (needs \`rustup target add wasm32-unknown-unknown\`)`);
  });

  // Solid views report the class string, Vue templates the class attribute.
  test.each([
    { framework: "solid", entry: "main.tsx", view: "app.tsx", wobble: "app.tsx:7:17" },
    { framework: "vue-vapor", entry: "main.ts", view: "App.vue", wobble: "App.vue:9:11" },
  ] as const)("the $framework guest build and compile --aot bake the class literals of the app theme", async ({ framework, entry, view, wobble }) => {
    const project = temporary();
    try {
      writeFileSync(join(project, "pocket.host.json"), JSON.stringify({
        format: "pocket-host/2", id: "test-aot-theme", platform: "esp-idf", form: "takeover", cadences: [30],
        display: { logicalViewports: [[240, 240]], presentations: ["native"], rasterDensity: 1, animation: "repaint" },
        panel: { primary: [240, 240] }, capabilities: ["input.buttons", "text.glyphs.baked"],
      }));
      const app = { id: "dev.test.aot-theme", title: "AOT theme", version: "1.0.0", entry, output: "theme", framework,
        viewport: { logical: [240, 240], presentation: "native" }, features: ["input.buttons", "text.glyphs.baked"], aot: true, model: "compiled",
        theme: { keyframes: { blink: { "0%,49.99%": { opacity: 1 }, "50%,100%": { opacity: 0 } } }, animation: { blink: "blink 1s linear infinite" } } };
      writeFileSync(join(project, "pocket.host.config.ts"), `import { defineHostConfig } from "@pocketjs/framework/host-config";\nexport default defineHostConfig({ host: "./pocket.host.json", app: ${JSON.stringify(app)} });\n`);
      const source = (extra: string) => framework === "solid" ? `import { Text, View } from "@pocketjs/framework/solid/components";
import { count } from "./app";
export default function App() {
  return <View class="w-full h-full">
    <View class="w-8 h-8 animate-spin" />
    <View class="w-8 h-8 animate-blink" />${extra}
    <Text class="text-lg">{count()}</Text>
  </View>;
}
` : `<script setup lang="ts">
import { Text, View } from "@pocketjs/framework/vue-vapor/components";
import { count } from "./App";
</script>
<template>
  <View class="w-full h-full">
    <View class="w-8 h-8 animate-spin" />
    <View class="w-8 h-8 animate-blink" />${extra}
    <Text class="text-lg">{{ count }}</Text>
  </View>
</template>
`;
      if (framework === "solid") {
        writeFileSync(join(project, "main.tsx"), `import { mount } from "@pocketjs/framework/solid";\nimport App from "./app.tsx";\nmount(() => <App />);\n`);
        writeFileSync(join(project, "app.ts"), `import { createSignal } from "solid-js";\nimport type { i32 } from "@pocketjs/framework/solid/std";\nexport const [count, setCount] = createSignal<i32>(0);\n`);
      } else {
        writeFileSync(join(project, "main.ts"), `import App from "./App.vue";\nexport default App;\n`);
        writeFileSync(join(project, "App.ts"), `import { ref } from "vue";\nimport type { i32 } from "@pocketjs/framework/vue-vapor/std";\nexport const count = ref<i32>(0);\n`);
      }
      const compile = async (...args: string[]) => {
        const child = Bun.spawn([process.execPath, resolve(ROOT, "tools/pocket.ts"), "compile", "--config", "pocket.host.config.ts", ...args], { cwd: project, stdout: "pipe", stderr: "pipe" });
        const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { status, output: (stdout + stderr).replace(/\x1b\[[0-9;]*m/g, "") };
      };
      const guest = ["--output", "out/app.pkb"], aot = ["--aot", "--out", "gen"];
      writeFileSync(join(project, view), source(""));
      const built = await compile(...guest);
      expect(built.status, built.output).toBe(0);
      expect(built.output).toContain("2 baked timeline(s)");
      const generated = await compile(...aot);
      expect(generated.status, generated.output).toBe(0);
      // An animation no theme defines is an admission error, reported at its literal. A guest build
      // admits no AOT subset and builds. It names the literal in TSX; an SFC keeps no literal positions.
      writeFileSync(join(project, view), source(`\n    <View class="w-8 h-8 animate-wobble" />`));
      const reported = await compile(...guest);
      expect(reported.status, reported.output).toBe(0);
      if (framework === "solid") expect(reported.output).toContain("animate-wobble");
      const rejected = await compile(...aot);
      expect(rejected.status).not.toBe(0);
      expect(rejected.output).toContain(`${wobble}: error: Unsupported class literal "w-8 h-8 animate-wobble"`);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  test("include.rs loaders compile without warnings with and without images", async () => {
    const project = temporary();
    try {
      const roots = {
        empty: { imports: "View", root: `<View class="w-[20] h-[20]"/>`, images: "_" },
        assets: { imports: "Image, Text, View", root: `<View class="w-[40] h-[40]"><Image class="w-[16] h-[16]" src="logo.png"/><Text>A</Text></View>`, images: "ui" },
      };
      for (const [name, { imports, root, images }] of Object.entries(roots)) {
        const directory = join(project, name);
        mkdirSync(join(directory, "harness/src"), { recursive: true });
        writeFileSync(join(directory, "app.tsx"), `import {${imports}} from '@pocketjs/framework/solid/components';\nexport default function App(){return ${root}}`);
        const app = { id: `dev.test.${name}`, title: name, version: "1.0.0", features: ["text.glyphs.baked"],
          entry: "app.tsx", framework: "solid", aot: true, viewport: { fixed: { logical: [240,160], presentation: "native" } } } as const;
        const resolved = resolveAppPlan(app, { target: "gba" }, profileRegistry(gba));
        if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
        const result = await compileAot({ plan: resolved.plan, projectRoot: directory, outdir: join(directory, "out") });
        const include = readFileSync(result.includeFile, "utf8");
        // A loader with nothing to load leaves its parameter unnamed.
        const fonts = files(join(directory, "out")).some(file => /font-\d+\.bin$/.test(file));
        expect(include).toContain(`fn load_fonts(${fonts ? "ui" : "_"}: &mut microts::Ui)`);
        expect(include).toContain(`fn load_images(${images}: &mut microts::Ui)`);
        expect(include).toContain(`fn load_fonts_in_place(${fonts ? "ui" : "_"}: &mut microts::Ui)`);
        expect(include).toContain(`fn load_images_in_place(${images}: &mut microts::Ui)`);
        // A product crate built with warnings denied calls either pair of loaders.
        writeFileSync(join(directory, "harness/Cargo.toml"), `[package]\nname = "aot-include-${name}"\nversion = "0.0.0"\nedition = "2021"\n[workspace]\n[dependencies]\nmicrots = { path = ${JSON.stringify(resolve(ROOT, "engine/microts-runtime"))} }\n`);
        writeFileSync(join(directory, "harness/src/lib.rs"), `#![no_std]\n#![deny(warnings)]\nextern crate alloc;\ninclude!(${JSON.stringify(result.includeFile)});\npub use generated::*;\npub fn mount(ui: &mut microts::Ui) -> u32 {\n    load_fonts(ui);\n    load_images(ui);\n    TICK_HZ\n}\npub fn mount_in_place(ui: &mut microts::Ui) {\n    load_fonts_in_place(ui);\n    load_images_in_place(ui);\n}\n`);
        const check = Bun.spawnSync(["cargo", "check", "--quiet", "--manifest-path", join(directory, "harness/Cargo.toml")], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...AOT_CARGO_ENV } });
        expect({ status: check.exitCode, stderr: check.stderr.toString() }).toEqual({ status: 0, stderr: "" });
      }
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 300_000);

  test("app.fonts: the atlases, the layout oracle and the dependency outputs use the selected face", async () => {
    const project = temporary();
    try {
      const profile = parsePocketProfile({ format: "pocket-host/2", id: "aot-fonts", platform: "esp-idf", form: "takeover", cadences: [30],
        display: { logicalViewports: [[240, 240]], presentations: ["native"], rasterDensity: 1, animation: "repaint" },
        panel: { primary: [240, 240] }, capabilities: ["input.buttons", "text.glyphs.baked"] });
      const app = { id: "dev.test.aot-fonts", title: "AOT fonts", version: "1.0.0", features: ["text.glyphs.baked"],
        entry: "app.tsx", framework: "solid", aot: true, viewport: { logical: [240, 240], presentation: "native" } } as const;
      // The header's box is the width and line height of its text: the oracle measures it with the baked atlas.
      writeFileSync(join(project, "app.tsx"), `import {Text, View} from '@pocketjs/framework/solid/components';
export default function App(){return <View class="w-full h-full layout-baked bg-slate-100"><View class="absolute left-[8] top-[8] flex-col"><Text class="text-lg text-slate-900">Hello PocketJS</Text></View></View>}`);
      mkdirSync(join(project, "fonts"));
      const face = join(project, "fonts/W95FA.otf");
      writeFileSync(face, readFileSync(resolve(ROOT, "assets/fonts/W95FA.otf")));
      const compile = async (fonts: { regular?: string; bold?: string } | undefined, outdir: string) => {
        const resolved = resolveAppPlan({ ...app, ...(fonts ? { fonts } : {}) }, { target: profile.id }, profileRegistry(profile));
        if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
        return compileAot({ plan: resolved.plan, projectRoot: project, outdir: join(project, outdir) });
      };
      const plain = await compile(undefined, "plain"), selected = await compile({ regular: "fonts/W95FA.otf" }, "selected");
      const atlases = (result: Awaited<ReturnType<typeof compile>>) => result.files.filter(file => /font-\d+\.bin$/.test(file)).map(file => relative(result.outdir, file));
      expect(atlases(selected)).toEqual(atlases(plain));
      expect(atlases(plain).length).toBeGreaterThan(0);
      for (const file of atlases(plain)) expect(readFileSync(join(selected.outdir, file)).equals(readFileSync(join(plain.outdir, file)))).toBe(false);
      const rects = (result: Awaited<ReturnType<typeof compile>>) => [...readFileSync(join(result.outdir, "app.rs"), "utf8").matchAll(/set_layout_static\(node\d+, ([^)]*)\)/g)].map(match => match[1]);
      expect(rects(plain).length).toBeGreaterThan(0);
      expect(rects(selected)).not.toEqual(rects(plain));
      // The face is an input of the build and a source of every atlas.
      expect(selected.dependencies).toContain(face);
      expect(selected.dependencies.some(path => path.endsWith("Inter-Regular.ttf"))).toBe(false);
      const manifest = JSON.parse(readFileSync(selected.dependencyManifest, "utf8"));
      expect(manifest.inputs.find((input: { path: string }) => input.path === face).sha256).toMatch(/^[0-9a-f]{64}$/);
      for (const output of manifest.outputs.filter((output: { file: string }) => /^font-\d+\.bin$/.test(output.file))) expect(output.sources).toContain(face);
      expect(readFileSync(join(selected.outdir, "dependencies.d"), "utf8")).toContain(face);
      // A face the plan names must be a readable file, used slot or not.
      await expect(compile({ bold: "fonts/Absent-Bold.ttf" }, "absent")).rejects.toThrow(`app.fonts.bold names ${join(project, "fonts/Absent-Bold.ttf")}, which is not a readable file`);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  test("app.fonts.slots: the classes, the atlases and the layout oracle use the application's slots", async () => {
    const project = temporary();
    try {
      const profile = parsePocketProfile({ format: "pocket-host/2", id: "aot-font-slots", platform: "esp-idf", form: "takeover", cadences: [30],
        display: { logicalViewports: [[240, 240]], presentations: ["native"], rasterDensity: 1, animation: "repaint" },
        panel: { primary: [240, 240] }, capabilities: ["input.buttons", "text.glyphs.baked"] });
      mkdirSync(join(project, "fonts"));
      const face = join(project, "fonts/W95FA.otf");
      writeFileSync(face, readFileSync(resolve(ROOT, "assets/fonts/W95FA.otf")));
      const app = { id: "dev.test.aot-font-slots", title: "AOT font slots", version: "1.0.0", features: ["text.glyphs.baked"],
        entry: "app.tsx", framework: "solid", aot: true, viewport: { logical: [240, 240], presentation: "native" },
        fonts: { faces: { w95: "fonts/W95FA.otf" }, slots: [{ slot: 24, px: 64, face: "regular" }, { slot: 25, px: 30, face: "w95", lineHeight: 40 }] } } as const;
      // Each line's box is the line height of the slot its classes select.
      writeFileSync(join(project, "app.tsx"), `import {Text, View} from '@pocketjs/framework/solid/components';
export default function App(){return <View class="w-full h-full layout-baked bg-slate-100"><View class="absolute left-[8] top-[8] flex-col"><Text class="text-[64px] text-slate-900">42</Text><Text class="text-[30px] font-w95 text-slate-900">12:34</Text></View></View>}`);
      const resolved = resolveAppPlan(app, { target: profile.id }, profileRegistry(profile));
      if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
      const result = await compileAot({ plan: resolved.plan, projectRoot: project, outdir: join(project, "out") });
      const atlas = (slot: number) => readFileSync(join(result.outdir, `font-${slot}.bin`));
      // Header bytes 11 and 12: line height and slot (contracts/spec/spec.ts, FONT ATLAS).
      expect(atlas(24)[12]).toBe(24);
      expect([atlas(25)[11], atlas(25)[12]]).toEqual([40, 25]);
      const manifest = JSON.parse(readFileSync(result.dependencyManifest, "utf8"));
      expect(manifest.outputs.find((output: { file: string }) => output.file === "font-25.bin").sources).toContain(face);
      // The oracle measures each line with its slot's atlas: root, column, the 64 px line, the 30 px line.
      const heights = [...readFileSync(join(result.outdir, "app.rs"), "utf8").matchAll(/set_layout_static\(node\d+, ([^)]*)\)/g)]
        .map(match => Number.parseFloat(match[1]!.split(",").at(-1)!));
      expect(heights).toEqual([240, atlas(24)[11]! + 40, atlas(24)[11]!, 40]);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);

  test("include.rs in-place loaders share the atlases and register an image decoded at its first draw", async () => {
    const directory = temporary();
    try {
      mkdirSync(join(directory, "harness/src"), { recursive: true });
      mkdirSync(join(directory, "harness/tests"), { recursive: true });
      writeFileSync(join(directory, "app.tsx"), `import {Image, Text, View} from '@pocketjs/framework/solid/components';\nexport default function App(){return <View class="w-[40] h-[40]"><Image class="w-[16] h-[16]" src="logo.png"/><Text>A</Text></View>}`);
      writeFileSync(join(directory, "logo.png"), encodePNG(new Uint8Array(16 * 16 * 4).fill(0x80), 16, 16));
      const app = { id: "dev.test.in-place", title: "in place", version: "1.0.0", features: ["text.glyphs.baked"],
        entry: "app.tsx", framework: "solid", aot: true, viewport: { fixed: { logical: [240,160], presentation: "native" } } } as const;
      const resolved = resolveAppPlan(app, { target: "gba" }, profileRegistry(gba));
      if (!resolved.ok) throw new Error(JSON.stringify(resolved.diagnostics));
      const out = join(directory, "out");
      const result = await compileAot({ plan: resolved.plan, projectRoot: directory, outdir: out });
      const slots = files(out).flatMap(file => /font-(\d+)\.bin$/.exec(file)?.[1] ?? []);
      expect(slots.length).toBeGreaterThan(0);
      writeFileSync(join(directory, "harness/Cargo.toml"), `[package]\nname = "aot-include-in-place"\nversion = "0.0.0"\nedition = "2021"\n[workspace]\n[dependencies]\nmicrots = { path = ${JSON.stringify(resolve(ROOT, "engine/microts-runtime"))} }\n`);
      writeFileSync(join(directory, "harness/src/lib.rs"), `#![no_std]\n#![deny(warnings)]\nextern crate alloc;\ninclude!(${JSON.stringify(result.includeFile)});\npub const FONT_SLOTS: [u8; ${slots.length}] = [${slots.join(", ")}];\npub struct Model;\nimpl generated::AppViewModel for Model {}\npub type App = generated::AppApp<Model>;\npub fn mount(copy: bool) -> App {\n    let mut ui = microts::Ui::new();\n    ui.core_mut().set_viewport(240.0, 160.0);\n    assert!(ui.load_styles(include_bytes!(${JSON.stringify(join(out, "styles.bin"))})));\n    if copy {\n        load_fonts(&mut ui);\n        load_images(&mut ui);\n    } else {\n        load_fonts_in_place(&mut ui);\n        load_images_in_place(&mut ui);\n    }\n    App::new(ui, generated::AppProps {}, Model)\n}\n`);
      writeFileSync(join(directory, "harness/tests/load.rs"), `use aot_include_in_place::{mount, FONT_SLOTS};
use microts::Input;

#[test]
fn in_place_loaders_read_the_included_bytes() {
    for copy in [false, true] {
        let mut app = mount(copy);
        let core = app.ui().core();
        for slot in FONT_SLOTS {
            assert_eq!(core.font_atlas(slot).expect("atlas").bitmap.is_shared(), !copy, "slot {slot}");
        }
        // The one image is texture 0; the in-place texture holds no pixels until a frame draws it.
        assert_eq!(core.texture_slot_count(), 1);
        assert_eq!(core.texture_resident(0), Some(copy));
        app.frame(&Input::default());
        app.ui_mut().core_mut().draw();
        // The Image node drew the texture registered under "logo.png": its pixels are the picture's.
        assert_eq!(app.ui().core().texture_resident(0), Some(true));
        assert_eq!(app.ui().core().texture(0).expect("texture").pixels, &[0x80u8; 16 * 16 * 4][..]);
    }
}
`);
      const run = Bun.spawnSync(["cargo", "test", "--quiet", "--manifest-path", join(directory, "harness/Cargo.toml")], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...AOT_CARGO_ENV } });
      expect(run.exitCode, run.stdout.toString() + run.stderr.toString()).toBe(0);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 300_000);

  test("pocket compile typechecks and builds a Solid AOT application whose model is a sibling .d.ts", async () => {
    const project = temporary();
    try {
      writeFileSync(join(project, "pocket.host.json"), JSON.stringify({
        format: "pocket-host/2", id: "repro-esp32s3", platform: "esp-idf", form: "takeover", cadences: [30],
        display: { logicalViewports: [[240, 240]], presentations: ["native"], rasterDensity: 1, animation: "repaint" },
        panel: { primary: [240, 240] }, capabilities: ["input.buttons", "text.glyphs.baked"],
      }));
      writeFileSync(join(project, "pocket.host.config.ts"), `import { defineHostConfig } from "@pocketjs/framework/host-config";
export default defineHostConfig({
  host: "./pocket.host.json",
  app: {
    id: "dev.example.repro", title: "Repro", version: "0.1.0", entry: "main.tsx", output: "repro",
    framework: "solid", viewport: { logical: [240, 240], presentation: "native" },
    features: ["input.buttons", "text.glyphs.baked"], aot: true,
  },
});\n`);
      writeFileSync(join(project, "main.tsx"), `import { mount } from "@pocketjs/framework/solid";\nimport App from "./app.tsx";\nmount(() => <App />);\n`);
      writeFileSync(join(project, "app.d.ts"), `import type { Accessor, Setter } from "solid-js";\nimport type { i32 } from "@pocketjs/framework/solid/std";\nexport declare const count: Accessor<i32>;\nexport declare const setCount: Setter<i32>;\n`);
      writeFileSync(join(project, "app.tsx"), `import { Text, View } from "@pocketjs/framework/solid/components";\nimport { count, setCount } from "./app";\nexport default function App() {\n  return <View class="w-full h-full p-4 bg-slate-100" focusable onPress={() => setCount(count() + 1)}><Text class="text-lg text-slate-900">Count {count()}</Text></View>;\n}\n`);
      const run = (...flags: string[]) => Bun.spawnSync([process.execPath, resolve(ROOT, "tools/pocket.ts"), "compile", "--config", join(project, "pocket.host.config.ts"), ...flags], { cwd: project, stdout: "pipe", stderr: "pipe" });
      const aot = run("--aot", "--out", "gen");
      expect(aot.exitCode, aot.stdout.toString() + aot.stderr.toString()).toBe(0);
      expect(existsSync(join(project, "gen/include.rs"))).toBe(true);
      const manifest = JSON.parse(readFileSync(join(project, "gen/dependencies.json"), "utf8"));
      expect(manifest.inputs.some((input: { path: string }) => input.path.endsWith("/app.d.ts"))).toBe(true);
      const guest = run("--output", "out/app.pkb");
      expect(guest.exitCode, guest.stdout.toString() + guest.stderr.toString()).toBe(0);
      expect(existsSync(join(project, "out/app.pkb"))).toBe(true);
    } finally { rmSync(project, { recursive: true, force: true }); }
  }, 120_000);
});
