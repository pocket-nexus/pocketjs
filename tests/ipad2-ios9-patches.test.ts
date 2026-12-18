import { test, expect, describe } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HOST_SYMBOLS } from "../hosts/ipad2-ios9-dev/manifest.ts";
import { checkCScope } from "../tools/ipad2-ios9/c_scope.ts";
import { parseOptions } from "../tools/ipad2-ios9.ts";
import { BUILTIN_PROFILE_IDS } from "../hosts/ids.ts";
import { POCKET_PROFILES } from "../hosts/index.ts";
import { PROGRAMS } from "../tools/build/programs.ts";
import { hashPocketProfile, readPocketProfile } from "../framework/src/profile.ts";

const ROOT = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

describe("programs/ipad2-ios9 host invariants and patches", () => {
  const host = read("programs/ipad2-ios9/host.c");
  const runtime = read("programs/ipad2-ios9/runtime.c");
  const runtimePatch = read("programs/ipad2-ios9/runtime.c.patch");

  test("runtime.c.patch uses LF endings and terminates with newline", () => {
    expect(runtimePatch).not.toContain("\r\n");
    expect(runtimePatch.endsWith("\n")).toBe(true);
    expect(runtimePatch).toContain("diff --git a/programs/ipodtouch4/runtime.c b/programs/ipad2-ios9/runtime.c");
    expect(runtime).toContain("pocket_ipad_receipt_path");
  });

  test("host.c admits only 1024x768 @1 and excludes iPod touch 4 dimensions", () => {
    expect(host).toContain("g_package.raster_density != 1 ||\n      g_package.view_width != 1024 || g_package.view_height != 768");
    expect(host).not.toMatch(/\b(320|480|640|960)\b/);
    expect(host).toContain("static int g_package_width = 768;");
  });

  test("host.c installs a portrait-only root view controller before makeKeyAndVisible", () => {
    const assign = host.indexOf('send_void_object(g_window, "setRootViewController:", g_root_controller);');
    const visible = host.indexOf('send_void(g_window, "makeKeyAndVisible");');
    expect(assign).toBeGreaterThan(0);
    expect(visible).toBeGreaterThan(assign);
    expect(host).toContain('objc_getClass("UIViewController"), "PocketJSRuntimeViewController"');
    expect(host).toContain("#define POCKET_INTERFACE_ORIENTATION_MASK_PORTRAIT 2U");
  });

  test("host.c keeps every extern symbol, ObjC class, and dlsym inside HOST_SYMBOLS", () => {
    const declared = [...host.matchAll(/^extern [^(;]*?\**\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm)].map((m) => `_${m[1]}`);
    const inventory = new Set(Object.values(HOST_SYMBOLS.link).flat() as string[]);
    expect(declared.filter((s) => !inventory.has(s))).toEqual([]);

    const own = new Set(["PocketJSRuntimeView", "PocketJSErrorView", "PocketJSRuntimeViewController", "PocketJSRuntimeDelegate"]);
    const classes = new Set(
      [...host.matchAll(/objc_getClass\("([A-Za-z]+)"\)/g)].map((m) => m[1]!).filter((c) => !own.has(c))
    );
    expect([...classes].filter((c) => !(HOST_SYMBOLS.objcClasses as readonly string[]).includes(c))).toEqual([]);

    const dl = [...host.matchAll(/dlsym\([a-z]+, "([A-Za-z]+)"\)/g)].map((m) => m[1]!);
    const dlInv = new Set(Object.values(HOST_SYMBOLS.dlsym).flat() as string[]);
    expect(dl.length).toBe(11);
    expect(dl.filter((s) => !dlInv.has(s))).toEqual([]);
  });

  test("host.c includes boot_sections.h and has no conditional-scope leaks or iOS 6 references", () => {
    expect(host).toContain('#include "boot_sections.h"');
    expect(host).not.toContain("arranque.h");
    expect(checkCScope(host)).toEqual([]);
    expect(host).not.toMatch(/installer|MobileInstallation/);
    expect(runtime).not.toMatch(/installer|MobileInstallation/);
  });
});

describe("integration with the current main", () => {
  test("runtime.c.patch applies to programs/ipodtouch4/runtime.c and reproduces programs/ipad2-ios9/runtime.c", () => {
    const dir = mkdtempSync(join(tmpdir(), "ipad2-patch-"));
    try {
      mkdirSync(join(dir, "programs/ipodtouch4"), { recursive: true });
      writeFileSync(join(dir, "programs/ipodtouch4/runtime.c"), read("programs/ipodtouch4/runtime.c"));
      writeFileSync(join(dir, "runtime.c.patch"), read("programs/ipad2-ios9/runtime.c.patch"));
      const applied = Bun.spawnSync(["git", "apply", "--unsafe-paths", "-p1", "runtime.c.patch"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      expect(applied.stderr.toString()).toBe("");
      expect(applied.exitCode).toBe(0);
      expect(readFileSync(join(dir, "programs/ipad2-ios9/runtime.c"), "utf8")).toBe(read("programs/ipad2-ios9/runtime.c"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("host.c reads the .pkb bundle, never the removed .pocket container", () => {
    const host = read("programs/ipad2-ios9/host.c");
    expect(host).toContain("app.pkb");
    expect(host).not.toMatch(/app\.pocket|\.pocket\b/);
  });

  test("ipad2-ios9-dev is a built-in host with a program recipe and a host config", () => {
    expect(BUILTIN_PROFILE_IDS).toContain("ipad2-ios9-dev");
    expect(POCKET_PROFILES["ipad2-ios9-dev"].id).toBe("ipad2-ios9-dev");
    expect(hashPocketProfile(POCKET_PROFILES["ipad2-ios9-dev"])).toBe(hashPocketProfile(readPocketProfile(resolve(ROOT, "hosts/ipad2-ios9-dev/pocket.host.json"))));
    expect(PROGRAMS.find(program => program.id === "ipad2-ios9")).toEqual({ id: "ipad2-ios9", profile: "ipad2-ios9-dev", directory: "ipad2-ios9" });
    expect(readFileSync(resolve(ROOT, "package.json"), "utf8")).toContain('"./hosts/ipad2-ios9-dev"');
  });

  test("the iPad 2 packaging tool no longer uses the removed .pocket container or framework/src/manifest", () => {
    for (const file of ["tools/ipad2-ios9.ts", "tools/ipad2-ios9/package.ts", "hosts/ipad2-ios9-dev/contract.ts"]) {
      const text = read(file);
      expect(text).not.toMatch(/framework\/src\/manifest|app\.pocket|\.pocket\b/);
    }
    expect(() => parseOptions(["--pocket", "x.pocket"])).toThrow(/--pocket was removed/);
    expect(parseOptions(["--bundle", "x.pkb"]).bundle).toEndWith("x.pkb");
  });
});
