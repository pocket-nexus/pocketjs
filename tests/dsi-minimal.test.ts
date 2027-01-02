import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveRuntimeProgram } from "../tools/build/programs.ts";
import { checkDsiSymbols } from "../tools/check-dsi-symbols.ts";
import { testDsiMinimal } from "../tools/test-dsi-minimal.ts";
import { writeBundleSlot } from "../tools/repack/dsi.ts";

const root = resolve(import.meta.dir, "..");

describe("the DSi program", () => {
  test("the dsi alias and the nintendo-dsi profile id select the program", async () => {
    const generic = await resolveRuntimeProgram({ from: root, target: "dsi", generic: true });
    expect(generic.config?.path).toBe(resolve(root, "programs/dsi/pocket.host.config.ts"));
    expect(generic.profile.id).toBe("nintendo-dsi");
    for (const target of ["dsi", "nintendo-dsi"]) {
      const selected = await resolveRuntimeProgram({ from: root, target });
      expect(selected.config?.path).toBe(resolve(root, "programs/dsi/pocket.host.config.ts"));
      expect(selected.profile.id).toBe("nintendo-dsi");
    }
  });

  test("every source input the build declares is a file in this repository", async () => {
    const generic = await resolveRuntimeProgram({ from: root, target: "dsi", generic: true });
    const declared = generic.config?.value.build?.sourceInputs;
    const sources = typeof declared === "function"
      ? declared({
        profile: generic.profile, profileHash: generic.profileHash, configDirectory: dirname(generic.config!.path),
        appConfigDirectory: dirname(generic.config!.path), invocationDirectory: root, outdir: root,
        output: generic.profile.id, args: [],
      })
      : declared ?? [];
    expect(sources.length).toBeGreaterThan(0);
    for (const path of sources) expect(existsSync(path), path).toBe(true);
    // The host's own sources are inputs, so an edit to the portable code rebuilds the ROM.
    for (const path of ["platforms/dsi/present.c", "platforms/dsi/bundle.c", "programs/dsi/main.c", "programs/dsi/Makefile"]) {
      expect(sources).toContain(resolve(root, path));
    }
  });

  test("the ELF check requires the facade, the runtime, the bundle slot and the present copy", () => {
    const defined = [
      "pocket_qjs_program_create_host", "pocket_qjs_program_boot_source", "pocket_native_program_create_source",
      "pocket_native_program_boot", "pocket_runtime_tick", "pocket_qjs_program_destroy", "pocket_guest_quickjs_attach",
      "pocket_dsi_bundle_view", "pocket_dsi_bundle_slot", "pocket_dsi_present", "pocket_dsi_memory_source_vtable",
    ];
    const nm = defined.map(name => `00000000 T ${name}`).join("\n");
    expect(() => checkDsiSymbols(nm)).not.toThrow();
    expect(() => checkDsiSymbols(nm.replace("00000000 T pocket_dsi_bundle_slot", ""))).toThrow("pocket_dsi_bundle_slot");
    expect(() => checkDsiSymbols("")).toThrow("lacks");
  });

  test.skipIf(!Bun.which("cc"))("a bundle repacked into the slot is the bundle the device code reads", () => {
    // The compiler folds a const object's initializer, so the slot is volatile; this
    // compiles the real bundle.c, patches its object the way repack patches a ROM, and
    // checks the bytes the code returns.
    const dir = resolve(root, `.pocket-build/validation/dsi-minimal/slot-${Date.now()}-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    const cc = process.env.CC ?? "cc";
    const flags = ["-std=c11", "-O3", "-Wall", "-Wextra", "-Werror", "-I", "platforms/dsi"];
    const build = (args: string[]) => {
      const result = Bun.spawnSync([cc, ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
      if (!result.success) throw new Error(`${cc} ${args.join(" ")} failed:\n${result.stderr.toString()}`);
    };
    const bundle = Uint8Array.from({ length: 4096 }, (_, index) => (index * 7 + 3) & 0xff);
    const expected = join(dir, "bundle.pkb");
    writeFileSync(expected, bundle);
    build([...flags, "-c", "platforms/dsi/bundle.c", "-o", join(dir, "bundle.o")]);
    build([...flags, "tests/fixtures/dsi-minimal/slot.c", join(dir, "bundle.o"), "-o", join(dir, "empty")]);
    expect(Bun.spawnSync([join(dir, "empty"), "--empty"]).exitCode).toBe(0);
    const patched = writeBundleSlot(new Uint8Array(readFileSync(join(dir, "bundle.o"))), bundle);
    writeFileSync(join(dir, "patched.o"), patched);
    build([...flags, "tests/fixtures/dsi-minimal/slot.c", join(dir, "patched.o"), "-o", join(dir, "patched")]);
    expect(Bun.spawnSync([join(dir, "patched"), "--expect", expected]).exitCode).toBe(0);
  }, 120_000);

  test.skipIf(!Bun.which("cc"))("the portable units and the composition run on the host, with zero leaked allocations", () => {
    const out = resolve(root, `.pocket-build/validation/dsi-minimal/${Date.now()}-${process.pid}`);
    expect(testDsiMinimal(out)).toContain("zero leaks passed");
  }, 600_000);
});
