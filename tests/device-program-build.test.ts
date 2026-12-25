import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { POCKET_BINDING_GENERATION } from "../contracts/spec/binding-generation.ts";
import { encodeBundle } from "../contracts/spec/bundle.ts";
import { resolveAppPlan } from "../framework/compiler/app-plan.ts";
import { applicationBundle, prepareCompiledApplication } from "../tools/build/programs/application.ts";
import { buildRuntime } from "../tools/build/executor.ts";
import { makeBundle } from "../tools/bundle.ts";
import { profileRegistry, resolveProfile, type ResolvedProfile } from "../tools/profile-resolver.ts";
import { mustRunCommand } from "../tools/native-source.ts";
import { currentHost } from "../tools/targets/types.ts";

const root = resolve(import.meta.dir, "..");
const base = join(root, ".pocket-build/validation/runtime-build/device-tests");
mkdirSync(base, { recursive: true });
const temporary: string[] = [];
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });
function scratch() { const path = mkdtempSync(join(base, "run-")); temporary.push(path); return path; }
const programs = ["nokia-e7", "ios-simulator", "ipodtouch6", "ipodtouch4"];
const generic = new Set(["ipodtouch4"]);
function select(id: string) { return resolveProfile({ from: root, hostConfig: join(root, `programs/${id}/pocket.host.config.ts`), requireConfig: true }); }
function packageFixture(selected: ResolvedProfile, directory: string) {
  const app = {
    id: "dev.pocketjs.native-input", title: "Current package", version: "1.2.3", features: ["text.glyphs.baked"],
    entry: "source-does-not-exist.tsx", output: "current-package", framework: "solid", viewport: { fixed: {
      logical: selected.profile.display.logicalViewports[0], presentation: selected.profile.display.presentations[0],
    } },
  };
  const result = resolveAppPlan(app, { target: selected.profile.id }, profileRegistry(selected.profile));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const path = join(directory, "current.pkb");
  writeFileSync(path, encodeBundle(makeBundle({ plan: result.plan, js: new TextEncoder().encode("globalThis.currentPackage = 73;"), pak: new Uint8Array([7, 3, 1]) })));
  return path;
}

test("device recipes reject unsupported hosts or missing packages before generating native headers", async () => {
  const dir = scratch();
  for (const id of programs) {
    const selected = await select(id);
    if (!generic.has(id)) {
      const host = currentHost();
      const supported = host && selected.config!.value.build!.hosts.includes(host);
      await expect(buildRuntime(selected, join(dir, id))).rejects.toThrow(supported ? "--bundle" : "runtime build supports");
      expect(existsSync(join(dir, id, "pocket_profile.h"))).toBe(false);
    }
  }
}, 60_000);

test("native program inputs consume the current package without source files or default demos", async () => {
  const directory = scratch();
  const selected = await select("ipodtouch4");
  const packagePath = packageFixture(selected, directory);
  const application = prepareCompiledApplication(selected.profile, ["--bundle", packagePath], join(directory, "out"));
  const bundle = applicationBundle(application, selected.profile.id);
  expect(bundle.inputs.appOutput).toBe("current-package");
  expect(readFileSync(bundle.javaScript, "utf8")).toBe("globalThis.currentPackage = 73;");
  expect([...readFileSync(bundle.pack)]).toEqual([7, 3, 1]);
  expect(() => prepareCompiledApplication(selected.profile, [], directory)).toThrow("requires --bundle");
  expect(() => prepareCompiledApplication(selected.profile, ["--pocket", packagePath], directory)).toThrow("--pocket was removed");
  expect(() => applicationBundle(application, "other-profile")).toThrow();
});

test("native process failures include signal termination even when Bun reports exit code zero", () => {
  expect(() => mustRunCommand("native fixture", process.execPath, ["-e", 'process.kill(process.pid, "SIGTERM")'], root)).toThrow("failed");
});
