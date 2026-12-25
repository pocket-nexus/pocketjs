import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ESP_IDF_QUICKJS_NG_0_14_0 } from "../contracts/spec/quickjs-bytecode.ts";
import { findQuickJsSource } from "../tools/quickjs-bytecode.ts";

const root = new URL("..", import.meta.url).pathname;

function packArchive(cwd: string, destination: string): string {
  const result = Bun.spawnSync({
    cmd: ["npm", "pack", "--json", "--pack-destination", destination],
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const parsed = JSON.parse(result.stdout.toString()) as unknown;
  const report = (
    Array.isArray(parsed) ? parsed[0] : Object.values(parsed as object)[0]
  ) as { filename: string } | undefined;
  expect(report?.filename).toBeDefined();
  return join(destination, report!.filename);
}

describe("published npm artifacts", () => {

  // Building the compiler needs an engine source and cc; the file check does not.
  const engine = Bun.which("cc") ? findQuickJsSource(ESP_IDF_QUICKJS_NG_0_14_0) : undefined;
  test("the extracted package builds the QuickJS bytecode compiler from its own source", () => {
    const scratch = mkdtempSync(join(tmpdir(), "pocketjs-npm-bytecode-"));
    try {
      const archive = packArchive(root, scratch);
      const extract = Bun.spawnSync(["tar", "-xf", archive, "-C", scratch], { stdout: "pipe", stderr: "pipe" });
      expect(extract.success, extract.stderr.toString()).toBe(true);
      const directory = join(scratch, "package");
      expect(existsSync(join(directory, "tools/quickjs-bytecode-compiler.c"))).toBe(true);
      if (!engine) return;
      const consumer = Bun.spawnSync([process.execPath, "-e", `
import { compileQuickJsBytecode } from "./tools/quickjs-bytecode.ts";
import { ESP_IDF_QUICKJS_NG_0_14_0 as abi } from "./contracts/spec/quickjs-bytecode.ts";
const { bytecode } = compileQuickJsBytecode(abi, new TextEncoder().encode("globalThis.answer = 42;"), { buildDirectory: ${JSON.stringify(join(scratch, "build"))} });
console.log(String(bytecode[0] === abi.descriptor.engine.bytecodeVersion));`],
        { cwd: directory, env: { ...process.env, POCKETJS_QUICKJS_SOURCE: engine.directory }, stdout: "pipe", stderr: "pipe" });
      expect(consumer.success, consumer.stderr.toString()).toBe(true);
      expect(consumer.stdout.toString().trim()).toBe("true");
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }, 60_000);

  test("extracted framework resolves profiles and generic recipes without Cargo sources", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "pocketjs-npm-consumer-"));
    try {
      const archive = packArchive(root, scratch);
      const extract = Bun.spawnSync(["tar", "-xf", archive, "-C", scratch], { stdout: "pipe", stderr: "pipe" });
      expect(extract.success, extract.stderr.toString()).toBe(true);
      const directory = join(scratch, "package");
      symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "dir");
      writeFileSync(join(directory, "consumer.ts"), `
import { parsePocketProfile } from "@pocketjs/framework/profile";
import psp from "@pocketjs/framework/hosts/psp" with { type: "json" };
import { resolveRuntimeProgram } from "./tools/build/programs.ts";
import { sdkCommand } from "./tools/sdk.ts";
const external = parsePocketProfile({ ...psp, id: "external-product-with-a-long-id" });
if (external.id !== "external-product-with-a-long-id") throw Error("host contract not parsed");
const selected = await resolveRuntimeProgram({ from: ${JSON.stringify(scratch)}, target: "psp", generic: true });
if (!selected.config.value.build.genericRuntime.repack) throw Error("missing repack adapter");
if (await sdkCommand(["export", "--cargo", "--out", ${JSON.stringify(join(scratch, "program"))}])) throw Error("template failed");
console.log("npm consumer passed");
`);
      const consumer = Bun.spawnSync([process.execPath, "consumer.ts"], { cwd: directory, stdout: "pipe", stderr: "pipe" });
      expect(consumer.success, consumer.stderr.toString()).toBe(true);
      expect(consumer.stdout.toString()).toContain("npm consumer passed");
      const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
      expect(readFileSync(join(scratch, "program/Cargo.toml"), "utf8")).toContain(`pocket-archive = { git = "https://github.com/pocket-nexus/pocketjs", tag = "v${version}", default-features = false, features = ["physics","software-renderer"] }`);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }, 60_000);

  test("the package ships pocketjs.wasm without its crate, and a missing copy names reinstalling the package", () => {
    const scratch = mkdtempSync(join(tmpdir(), "pocketjs-npm-wasm-"));
    try {
      const archive = packArchive(root, scratch);
      const extract = Bun.spawnSync(["tar", "-xf", archive, "-C", scratch], { stdout: "pipe", stderr: "pipe" });
      expect(extract.success, extract.stderr.toString()).toBe(true);
      const directory = realpathSync(join(scratch, "package")), wasm = join(directory, "platforms/web/pocketjs.wasm");
      expect(existsSync(wasm)).toBe(existsSync(join(root, "platforms/web/pocketjs.wasm")));
      expect(existsSync(join(directory, "programs/web/wasm/Cargo.toml"))).toBe(false);
      rmSync(wasm, { force: true });
      const consumer = Bun.spawnSync([process.execPath, "-e", `import { missingHostWasm } from "./tools/wasm.ts"; console.log(missingHostWasm("the layout oracle"));`],
        { cwd: directory, stdout: "pipe", stderr: "pipe" });
      expect(consumer.success, consumer.stderr.toString()).toBe(true);
      expect(consumer.stdout.toString().trim()).toBe(`the layout oracle ${wasm} is missing from the installed @pocketjs/framework package, which ships it; reinstall the package`);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }, 60_000);
});
