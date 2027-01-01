import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";

test("in-memory files define their directories", () => {
  const host = memorySourceHost({ "/app/a.ts": "a", "/app/lib/b.ts": "", "rel.ts": "r" }, { currentDirectory: "/cwd" });
  expect(host.readFile("/app/a.ts")).toBe("a");
  expect(host.readFile("/app/lib/b.ts")).toBe("");
  expect(host.readFile("/cwd/rel.ts")).toBe("r");
  expect(host.readFile("/app/lib/../a.ts")).toBe("a");
  expect(host.readFile("/app/none.ts")).toBeUndefined();
  expect([host.fileExists("/app/lib"), host.directoryExists("/app/lib"), host.directoryExists("/app/a.ts")]).toEqual([
    false,
    true,
    false,
  ]);
  expect(host.getDirectories("/app")).toEqual(["lib"]);
  expect(host.getDirectories("/")).toEqual(["app", "cwd"]);
  expect(host.currentDirectory()).toBe("/cwd");
  expect(host.realpath("/app/a.ts")).toBe("/app/a.ts");
});

test("an overlay hides files of its base and adds to its directories", () => {
  const base = memorySourceHost({ "/app/a.ts": "base", "/app/x/c.ts": "c" }, { libDirectory: "/lib" });
  const host = memorySourceHost({ "/app/a.ts": "over", "/app/y/d.ts": "d" }, { base });
  expect(host.readFile("/app/a.ts")).toBe("over");
  expect(host.readFile("/app/x/c.ts")).toBe("c");
  expect(host.getDirectories("/app").sort()).toEqual(["x", "y"]);
  expect(host.libDirectory()).toBe("/lib");
});

test("the node host reads the disk and finds TypeScript's lib directory", () => {
  const host = nodeSourceHost();
  const root = import.meta.dir;
  expect(host.fileExists(import.meta.path)).toBe(true);
  expect(host.fileExists(root)).toBe(false);
  expect(host.directoryExists(root)).toBe(true);
  expect(host.readFile(`${root}/none.ts`)).toBeUndefined();
  expect(host.getDirectories(`${root}/none`)).toEqual([]);
  expect(host.getDirectories(`${root}/..`)).toContain("driver");
  expect(host.realpath(`${root}/none.ts`)).toBe(`${root}/none.ts`);
  expect(host.fileExists(`${host.libDirectory()}/lib.esnext.d.ts`)).toBe(true);
});

test("the node host treats a path below a file, a too long path and a link cycle as absent", () => {
  const directory = mkdtempSync(join(tmpdir(), "microts-host-"));
  try {
    symlinkSync(join(directory, "loop"), join(directory, "loop"));
    const host = nodeSourceHost();
    for (const path of [`${import.meta.path}/package.json`, `${directory}/${"x".repeat(5000)}`, `${directory}/loop`]) {
      expect([host.fileExists(path), host.directoryExists(path)]).toEqual([false, false]);
      expect(host.readFile(path)).toBeUndefined();
      expect(host.getDirectories(path)).toEqual([]);
    }
    expect(host.getDirectories(directory)).toEqual([]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("the node host drops a byte order mark", () => {
  const directory = mkdtempSync(join(tmpdir(), "microts-host-"));
  try {
    writeFileSync(join(directory, "a.ts"), "\uFEFFexport {};");
    expect(nodeSourceHost().readFile(join(directory, "a.ts"))).toBe("export {};");
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("directories are listed in one order, whatever the order of the files", () => {
  const base = memorySourceHost({ "/app/m/x.ts": "" });
  const names = ["/app/z/x.ts", "/app/a/x.ts", "/app/B/x.ts"];
  for (const order of [names, names.toReversed()]) {
    const host = memorySourceHost(Object.fromEntries(order.map((name) => [name, ""])), { base });
    expect(host.getDirectories("/app")).toEqual(["B", "a", "m", "z"]);
  }
});

test("a relative path resolves against the overlay's directory in the base too", () => {
  const base = memorySourceHost({ "/app/x/c.ts": "c" }, { currentDirectory: "/elsewhere" });
  const host = memorySourceHost({}, { base, currentDirectory: "/app" });
  expect([host.readFile("x/c.ts"), host.fileExists("x/c.ts"), host.directoryExists("x")]).toEqual(["c", true, true]);
  expect([host.getDirectories("."), host.realpath("x/c.ts")]).toEqual([["x"], "/app/x/c.ts"]);
});

test("the memory host bundles for a browser without node modules", async () => {
  const built = await Bun.build({
    entrypoints: [`${import.meta.dir}/../../../microts/compiler/driver/source-host.ts`],
    target: "browser",
  });
  expect(built.success).toBe(true);
  expect(await built.outputs[0]?.text()).not.toContain("node:");
});
