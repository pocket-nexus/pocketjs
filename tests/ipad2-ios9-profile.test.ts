import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  PROFILE_ID,
  DISPLAY,
  admitPlan,
  expectedDrawable,
  viewTransform,
  infoPlist,
  checkIpaLayout,
  expectedIpaFiles,
} from "../hosts/ipad2-ios9-dev/contract.ts";
import { validateSdkManifest, REQUIRED_SYSROOT, generateTbd } from "../hosts/ipad2-ios9-dev/manifest.ts";
import { parseTbd, resolveSymbols } from "../tools/ipad2-ios9/tbd.ts";

const ROOT = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

describe("ipad2-ios9-dev host profile", () => {
  test("pocket.host.json matches pocket-host/2 and 1024x768 @1 landscape", () => {
    const host = JSON.parse(read("hosts/ipad2-ios9-dev/pocket.host.json"));
    expect(host.format).toBe("pocket-host/2");
    expect(host.id).toBe(PROFILE_ID);
    expect(host.platform).toBe("ios");
    expect(host.form).toBe("takeover");
    expect(host.cadences).toEqual([60]);
    expect(host.display.logicalViewports).toEqual([[1024, 768]]);
    expect(host.display.rasterDensity).toBe(1);
    expect(host.panel.primary).toEqual([768, 1024]);
  });

  test("admitPlan accepts 1024x768 @1 native and rejects mismatched dimensions or companions", () => {
    expect(
      admitPlan({
        target: { id: PROFILE_ID },
        viewport: { logical: [1024, 768], rasterDensity: 1, presentation: "native" },
        companions: [],
      })
    ).toEqual({ ok: true });

    expect(
      admitPlan({
        target: { id: PROFILE_ID },
        viewport: { logical: [320, 480], rasterDensity: 2, presentation: "native" },
      }).ok
    ).toBe(false);

    expect(
      admitPlan({
        target: { id: PROFILE_ID },
        viewport: { logical: [1024, 768], rasterDensity: 1, presentation: "native" },
        companions: ["audio"],
      }).ok
    ).toBe(false);
  });

  test("drawable geometry and Info.plist target iPad (UIDeviceFamily 2, MinimumOSVersion 9.0)", () => {
    expect(DISPLAY.logical).toEqual([1024, 768]);
    expect(expectedDrawable()).toEqual({ width: 1024, height: 768 });
    expect(viewTransform().affine).toEqual([0, 1, -1, 0, 0, 0]);

    const id = { id: "dev.local.ipad2-hello", title: "iPad 2 Hello", version: "0.1.0", executable: "PocketJSHello" };
    const plist = infoPlist(id);
    expect(plist).toContain("<integer>2</integer>");
    expect(plist).toContain("<string>9.0</string>");
    expect(plist).toContain("UIInterfaceOrientationPortrait");
    expect(checkIpaLayout(expectedIpaFiles(id), id)).toEqual([]);
  });
});

describe("ipad2-ios9-dev SDK 9.3 toolchain manifest", () => {
  test("toolchain.json passes validateSdkManifest with all 7 required sysroot stubs", () => {
    const tc = JSON.parse(read("hosts/ipad2-ios9-dev/toolchain.json"));
    expect(validateSdkManifest(tc)).toEqual({ errors: [], pending: [], approved: true });
    for (const stub of REQUIRED_SYSROOT) {
      expect(tc.compiler.sysrootFiles[stub].archs).toContain("armv7");
    }
  });

  test("rejects placeholder hashes and empty-file hashes", () => {
    const tc = JSON.parse(read("hosts/ipad2-ios9-dev/toolchain.json"));
    tc.sdk.sdkSettingsSha256 = "0".repeat(64);
    expect(validateSdkManifest(tc).errors.length).toBeGreaterThan(0);

    const tc2 = JSON.parse(read("hosts/ipad2-ios9-dev/toolchain.json"));
    tc2.compiler.sysrootFiles["usr/lib/libobjc.tbd"].sha256 =
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    expect(validateSdkManifest(tc2).errors.length).toBeGreaterThan(0);
  });

  test("TAPI parser resolves symbols across v4 stubs", () => {
    const tbd = generateTbd("/usr/lib/libSystem.B.dylib", ["_malloc", "_free", "_dlsym"]);
    const docs = parseTbd(tbd);
    const res = resolveSymbols(["_malloc", "_missing"], ["/usr/lib/libSystem.B.dylib"], docs);
    expect(res.get("_malloc")).toBe("/usr/lib/libSystem.B.dylib");
    expect(res.get("_missing")).toBeNull();
  });
});

describe("apps/ipad2-ios9-hello host config", () => {
  test("targets 1024x768 native Solid app", async () => {
    const config = (await import("../apps/ipad2-ios9-hello/pocket.host.config.ts")).default;
    expect(config.hosts).toEqual([PROFILE_ID]);
    expect(config.app.framework).toBe("solid");
    expect(config.app.viewport.fixed.logical).toEqual([1024, 768]);
    expect(config.app.viewport.fixed.presentation).toBe("native");
    expect(config.app.features).toContain("text.glyphs.baked");
  });
});
