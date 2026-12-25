import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { POCKET_BINDING_GENERATION } from "../contracts/spec/binding-generation.ts";
import { compilerOnly, defineHostConfig, defineHostTarget } from "../framework/src/host-config.ts";
import type { PocketProfile } from "../framework/src/profile.ts";
import { inspectProgram } from "../tools/doctor.ts";
import { writeRuntimeManifest } from "../tools/runtime/manifest.ts";
import { resolveProfile } from "../tools/profile-resolver.ts";

const root = resolve(import.meta.dir, "..");
const cli = join(root, "tools/cli/bin.mjs");
const host = `${process.platform}-${process.arch}` as "darwin-arm64" | "darwin-x64" | "linux-arm64" | "linux-x64";
const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function scratch(prefix = "pocketjs-ext-board-"): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temporary.push(path);
  return path;
}

function boardProfile(id: string): PocketProfile {
  return {
    format: "pocket-host/2",
    id,
    platform: "esp-idf",
    form: "takeover",
    cadences: [60, 30],
    display: {
      logicalViewports: [[320, 240]],
      presentations: ["native", "integer-fit"],
      rasterDensity: 1,
      animation: "repaint",
    },
    panel: { primary: [320, 240] },
    capabilities: ["input.buttons", "input.touch", "text.glyphs.baked"],
  };
}

function runPocket(cwd: string, args: string[], env: Record<string, string> = {}) {
  return Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    cwd,
    env: { ...process.env, POCKET_TARGET: "", POCKETJS_FRAMEWORK_ROOT: root, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

describe("external host targets", () => {
  test("defineHostTarget and defineHostConfig validate external board contracts", () => {
    const repack = async () => new Uint8Array([1]);
    expect(() => defineHostTarget({ host: "./board.ts" })).toThrow("pocket.host.json");
    expect(() => defineHostTarget({ host: "./board.json", title: "   " })).toThrow("title");
    expect(() => defineHostTarget({
      host: "./board.json",
      genericRuntime: { repack, release: { manifestUrl: "file:///tmp/manifest.json" } },
    })).toThrow("HTTP(S)");
    expect(() => defineHostTarget({
      host: "./board.json",
      genericRuntime: { repack },
      build: { hosts: [host], steps: compilerOnly(), genericRuntime: { repack } },
    })).toThrow("both genericRuntime and build.genericRuntime");

    const target = defineHostTarget({ host: "./board.json", title: "Custom Board", genericRuntime: { repack } });
    expect(target.kind).toBe("pocket-host-target/1");
    expect(() => defineHostConfig({
      hosts: ["psp", target],
      build: { hosts: [host], steps: compilerOnly() },
    })).toThrow("cannot combine top-level build");
  });

  test("app config imports external board packages for check, compile, pack --deploy, build --deploy, show, target and doctor", async () => {
    const dir = scratch();
    const appDir = join(dir, "my-app");
    const boardPkg = join(appDir, "node_modules/@vendor/pocket-boards");
    const boardADir = join(boardPkg, "board-a");
    const boardBDir = join(boardPkg, "board-b");
    mkdirSync(join(appDir, "node_modules/@pocketjs"), { recursive: true });
    symlinkSync(root, join(appDir, "node_modules/@pocketjs/framework"), "dir");
    mkdirSync(join(boardADir, "runtime"), { recursive: true });
    mkdirSync(boardBDir, { recursive: true });

    // Package metadata for the simulated third-party board package.
    writeFileSync(join(boardPkg, "package.json"), JSON.stringify({
      name: "@vendor/pocket-boards",
      version: "0.1.0",
      type: "module",
      exports: {
        "./board-a": "./board-a/index.ts",
        "./board-b": "./board-b/index.ts",
      },
    }));

    // Board A: pack-only board with local prebuilt runtimeDirectory, repack, deploy hook and toolchain.
    const profileA = boardProfile("vendor-board-a");
    writeFileSync(join(boardADir, "pocket.host.json"), JSON.stringify(profileA, null, 2));
    writeFileSync(join(boardADir, "runtime/firmware.bin"), new Uint8Array([0xe9, 0x04, 0x02, 0x10]));
    await writeRuntimeManifest(join(boardADir, "runtime"), {
      target: profileA.id,
      hostAbi: POCKET_BINDING_GENERATION,
      profile: profileA,
      files: ["firmware.bin"],
      pocketjs: "v0.17.0",
    });
    writeFileSync(join(boardADir, "index.ts"), `
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineHostTarget } from "@pocketjs/framework/host-config";
import { admitRepackBundle, readRuntime } from "@pocketjs/framework/repack";

export const boardA = defineHostTarget({
  host: "./pocket.host.json",
  root: import.meta.dir,
  title: "Vendor Board A",
  genericRuntime: {
    runtimeDirectory: "./runtime",
    extension: ".boardbin",
    toolchain: { schema: "pocket-toolchain/2", target: "vendor-flasher-a", components: [] },
    async repack(input) {
      const runtime = await readRuntime(input.runtime, "vendor-board-a");
      const admitted = await admitRepackBundle(input.bundle, runtime, input.identity);
      const fw = input.runtime.get("firmware.bin")!;
      const out = new Uint8Array(fw.length + admitted.bytes.length);
      out.set(fw, 0);
      out.set(admitted.bytes, fw.length);
      return out;
    },
    async deploy(ctx) {
      const log = process.env.BOARD_A_DEPLOY_LOG;
      if (log) {
        writeFileSync(log, JSON.stringify({
          target: ctx.profile.id,
          configDirectory: ctx.configDirectory,
          appConfigDirectory: ctx.appConfigDirectory,
          output: ctx.output,
          bundlePath: ctx.bundlePath,
          args: ctx.args,
          hasFirmware: ctx.runtime.has("firmware.bin"),
        }));
      }
      await ctx.run([process.execPath, "-e", "process.exit(0)"]);
    },
  },
});
`);

    // Board B: source-build board with root-relative sourceInputs, build recipe, deploy hook and toolchain.
    const profileB = boardProfile("vendor-board-b");
    writeFileSync(join(boardBDir, "pocket.host.json"), JSON.stringify(profileB, null, 2));
    writeFileSync(join(boardBDir, "firmware.c"), "// board-b bsp\n");
    writeFileSync(join(boardBDir, "index.ts"), `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compilerOnly, defineHostTarget } from "@pocketjs/framework/host-config";

export const boardB = defineHostTarget({
  host: "./pocket.host.json",
  root: import.meta.dir,
  title: "Vendor Board B",
  build: {
    hosts: [${JSON.stringify(host)}],
    input: "bundle",
    toolchain: { schema: "pocket-toolchain/2", target: "vendor-sdk-b", components: [] },
    sourceInputs: ["firmware.c"],
    steps: compilerOnly(),
    artifact: "{outdir}/board-b.bin",
    run(ctx) {
      const bsp = readFileSync(join(ctx.configDirectory, "firmware.c"), "utf8");
      const bundle = readFileSync(ctx.application!.bundlePath);
      writeFileSync(join(ctx.outdir, "board-b.bin"), bsp + "bytes:" + bundle.length);
    },
    deploy(ctx) {
      const log = process.env.BOARD_B_DEPLOY_LOG;
      if (log) writeFileSync(log, JSON.stringify({ target: ctx.profile.id, configDirectory: ctx.configDirectory, appConfigDirectory: ctx.appConfigDirectory, args: ctx.args }));
    },
  },
});
`);

    // Application using built-in "psp" + both external boards in one pocket.host.config.ts.
    writeFileSync(join(appDir, "package.json"), JSON.stringify({
      name: "multi-board-app",
      dependencies: { "@pocketjs/framework": "*", "@vendor/pocket-boards": "0.1.0" },
    }));
    writeFileSync(join(appDir, "main.tsx"), `
import { mount } from "@pocketjs/framework";
import { View } from "@pocketjs/framework/components";
mount(() => <View class="w-full h-full bg-slate-900" />);
`);
    writeFileSync(join(appDir, "pocket.host.config.ts"), `
import { defineHostConfig } from "@pocketjs/framework/host-config";
import { boardA } from "@vendor/pocket-boards/board-a";
import { boardB } from "@vendor/pocket-boards/board-b";

export default defineHostConfig({
  hosts: ["psp", boardA, boardB],
  app: {
    id: "dev.example.multi.board",
    title: "Multi Board App",
    version: "0.1.0",
    author: "Board Tester",
    entry: "main.tsx",
    output: "multi-board",
    framework: "solid",
    viewport: { logical: [320, 240], presentation: "integer-fit" },
    features: ["input.buttons", "text.glyphs.baked"],
  },
});
`);

    // 1. `pocket show --json` reports both external board toolchains and all 3 hosts.
    const show = runPocket(appDir, ["show", "--json"]);
    expect(show.exitCode, show.stderr.toString()).toBe(0);
    const report = JSON.parse(show.stdout.toString());
    expect(report.project.profiles.map((p: { id: string }) => p.id)).toEqual(["psp", "vendor-board-a", "vendor-board-b"]);
    expect(report.targets.some((t: { id: string; state: string }) => t.id === "vendor-flasher-a" && t.state === "nothing to install")).toBe(true);
    expect(report.targets.some((t: { id: string; state: string }) => t.id === "vendor-sdk-b" && t.state === "nothing to install")).toBe(true);

    // 2. `pocket target list --check` and `pocket target add` succeed for both board toolchains.
    const targetCheck = runPocket(appDir, ["target", "list", "--check"]);
    expect(targetCheck.exitCode, targetCheck.stderr.toString()).toBe(0);
    const targetAdd = runPocket(appDir, ["target", "add"]);
    expect(targetAdd.exitCode, targetAdd.stderr.toString()).toBe(0);
    expect(targetAdd.stdout.toString()).toContain("vendor-flasher-a");
    expect(targetAdd.stdout.toString()).toContain("vendor-sdk-b");

    // 3. `pocket +vendor-board-a check` checks the app against Board A's host contract.
    const checkA = runPocket(appDir, ["+vendor-board-a", "check"]);
    expect(checkA.exitCode, checkA.stderr.toString() + checkA.stdout.toString()).toBe(0);

    // 4. `pocket +vendor-board-a pack --deploy -- --app-only --port /dev/ttyTEST`
    //    auto-compiles `.pkb`, repacks with Board A's runtimeDirectory, and invokes deploy with forwarded args.
    const deployALog = join(dir, "deploy-a.json");
    const packedOut = join(appDir, "dist/tab-a.boardbin");
    const packA = runPocket(appDir, [
      "+vendor-board-a", "pack", "--out", packedOut, "--deploy", "--", "--app-only", "--port", "/dev/ttyTEST",
    ], { BOARD_A_DEPLOY_LOG: deployALog });
    expect(packA.exitCode, packA.stderr.toString() + packA.stdout.toString()).toBe(0);
    expect(existsSync(packedOut)).toBe(true);
    const packedBytes = readFileSync(packedOut);
    expect([...packedBytes.subarray(0, 4)]).toEqual([0xe9, 0x04, 0x02, 0x10]);
    // Bundle magic "PKBD" immediately follows the 4-byte firmware fixture.
    expect(packedBytes.subarray(4, 8).toString("ascii")).toBe("PKBD");
    const observedDeployA = JSON.parse(readFileSync(deployALog, "utf8"));
    expect(observedDeployA.target).toBe("vendor-board-a");
    expect(observedDeployA.configDirectory).toBe(boardADir);
    expect(observedDeployA.appConfigDirectory).toBe(appDir);
    expect(observedDeployA.output).toBe(packedOut);
    expect(observedDeployA.args).toEqual(["--app-only", "--port", "/dev/ttyTEST"]);
    expect(observedDeployA.hasFirmware).toBe(true);

    // 5. Running `pocket build --deploy` on pack-only Board A gives a clear directive to use `pocket pack`.
    const buildA = runPocket(appDir, ["+vendor-board-a", "build", "--deploy"]);
    expect(buildA.exitCode).toBe(1);
    expect(buildA.stderr.toString()).toContain("pocket pack");

    // 6. `pocket +vendor-board-b build --deploy -- --flash` resolves sourceInputs against Board B's root,
    //    auto-compiles the app, writes into app's outdir, and runs Board B's deploy hook. Run from outside
    //    the app with --config, the hook still receives the app's config directory.
    const deployBLog = join(dir, "deploy-b.json");
    const buildBOut = join(appDir, "dist/board-b-out");
    const buildB = runPocket(dir, [
      "+vendor-board-b", "build", "--config", "my-app/pocket.host.config.ts", "--out", buildBOut, "--deploy", "--", "--flash",
    ], { BOARD_B_DEPLOY_LOG: deployBLog });
    expect(buildB.exitCode, buildB.stderr.toString() + buildB.stdout.toString()).toBe(0);
    expect(readFileSync(join(buildBOut, "board-b.bin"), "utf8")).toContain("// board-b bsp");
    const receiptB = JSON.parse(readFileSync(join(buildBOut, "build-receipt.json"), "utf8"));
    expect(receiptB.success).toBe(true);
    expect(receiptB.target).toBe("vendor-board-b");
    expect(receiptB.sourceInputs).toEqual([join(boardBDir, "firmware.c")]);
    expect(JSON.parse(readFileSync(deployBLog, "utf8"))).toEqual({
      target: "vendor-board-b",
      configDirectory: boardBDir,
      appConfigDirectory: appDir,
      args: ["--flash"],
    });

    // 7. `doctor` inspects external targets cleanly (both pack-only and source-build boards).
    const docA = await inspectProgram({ from: appDir, target: "vendor-board-a" });
    expect(docA.ok).toBe(true);
    expect(docA.checks.find(c => c.name === "toolchain")?.status).toBe("ok");
    const docB = await inspectProgram({ from: appDir, target: "vendor-board-b", buildReceipt: join(buildBOut, "build-receipt.json") });
    expect(docB.ok).toBe(true);
    expect(docB.checks.find(c => c.name === "build receipt")?.status).toBe("ok");

    // 8. Dependency tracking includes the external board package files.
    const resolvedA = await resolveProfile({ from: appDir, target: "vendor-board-a", requireConfig: true });
    expect(resolvedA.target?.root).toBe(boardADir);
    expect(resolvedA.dependencies).toContain(join(boardADir, "pocket.host.json"));
    expect(resolvedA.dependencies).toContain(join(boardADir, "index.ts"));
  }, 120_000);

  test("@pocketjs/framework/repack export bundles for a browser/Worker with no Node or Bun APIs", async () => {
    const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const BUILTIN = new RegExp(`^(node:.*|bun:.*|bun|${builtinModules.map(escape).join("|")})(/.*)?$`);
    const HOST_APIS = /\bBun\.|\bprocess\.|\brequire\(|__dirname|__filename|import\.meta\.(dir|path|file|main)\b|\bDeno\./g;
    const builtins: string[] = [];
    const result = await Bun.build({
      entrypoints: [join(root, "tools/repack/shared/runtime.ts")],
      target: "browser",
      format: "esm",
      plugins: [{
        name: "node-builtins",
        setup(build) {
          build.onResolve({ filter: BUILTIN }, args => {
            builtins.push(args.path);
            return { path: args.path, external: true };
          });
        },
      }],
    });
    expect(result.success).toBe(true);
    expect(builtins).toEqual([]);
    expect((await result.outputs[0]!.text()).match(HOST_APIS) ?? []).toEqual([]);
  });
});
