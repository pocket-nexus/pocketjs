import { expect, test } from "bun:test";
import type { AppConfigInput } from "../../../microts/compiler/driver/app-config.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { Session, tableKey, type TableKey } from "../../../microts/compiler/driver/session.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { memorySession, reported } from "./fixtures.ts";

const host = memorySourceHost({ "/app/App.tsx": "", "/app/App.vue": "" });

test("defaults are filled in and a valid configuration reports nothing", () => {
  const session = memorySession();
  expect(session.options).toEqual({ strict: false, verify: false, instrument: "none", force: new Set() });
  expect(session.app.tickHz).toBe(60);
  expect(reported(session)).toEqual([]);
});

test("the file of an entry follows from its kind", () => {
  const files = memorySourceHost({ "/app/App.tsx": "", "/app/main.ts": "", "/app/program.mir": "" });
  const codes = (entryKind: Session["app"]["entryKind"], file: string): string[] =>
    new Session({ host: files, app: { rootDir: "/app", entry: `/app/${file}`, entryKind, framework: "solid" } }).diagnostics.all().map((d) => d.code);
  expect([codes("component", "App.tsx"), codes("headless", "main.ts"), codes("mir", "program.mir")]).toEqual([[], [], []]);
  expect([codes("component", "main.ts"), codes("headless", "App.tsx"), codes("mir", "main.ts")]).toEqual([["MT0021"], ["MT0021"], ["MT0021"]]);
});

test("a session can continue the files of another one", () => {
  const first = memorySession();
  const file = first.sources.addFile("/app/a.ts", "a");
  expect(memorySession({ sources: first.sources }).sources.displayPath(file)).toBe("a.ts");
});

test("paths are normalised", () => {
  const session = new Session({ host, app: { rootDir: "/app/", entry: "/app/./App.vue", framework: "vue" } });
  expect([session.app.rootDir, session.app.entry]).toEqual(["/app", "/app/App.vue"]);
  expect(reported(session)).toEqual([]);
});

test("each invalid setting is reported", () => {
  const codes = (app: Partial<AppConfigInput>, options = {}): string[] =>
    new Session({
      host,
      options,
      app: { rootDir: "/app", entry: "/app/App.tsx", framework: "solid", ...app },
    }).diagnostics
      .all()
      .map((d) => d.code);

  for (const tickHz of [0, 241, 1.5, Number.NaN]) expect(codes({ tickHz })).toEqual(["MT0001"]);
  for (const tickHz of [1, 240]) expect(codes({ tickHz })).toEqual([]);
  expect(codes({ rootDir: "/none" })).toEqual(["MT0001", "MT0001"]); // not a directory; entry outside it
  expect(codes({ rootDir: "app" })).toEqual(["MT0001"]);
  expect(codes({ entry: "App.tsx" })).toEqual(["MT0001"]);
  expect(codes({ entry: "/app/Missing.tsx" })).toEqual(["MT0002"]);
  expect(codes({ framework: "vue" })).toEqual(["MT0021"]);
  expect(codes({ entry: "/app/App.vue" })).toEqual(["MT0021"]);
  expect(codes({}, { recursionLimit: 0 })).toEqual(["MT0004"]);
});

test("tables are created once per session and belong to it", () => {
  let created = 0;
  const key = tableKey("names", () => {
    created++;
    return new Map<string, number>();
  });
  const a = memorySession();
  const b = memorySession();
  expect(a.hasTable(key)).toBe(false);
  a.table(key).set("x", 1);
  expect(a.table(key).get("x")).toBe(1);
  expect(b.table(key).size).toBe(0);
  expect(created).toBe(2);
});

test("keys with one name are different tables", () => {
  const session = memorySession();
  const first = tableKey<number>("n");
  const second = tableKey<string>("n");
  session.provide(first, 1);
  session.provide(second, "two");
  expect(session.table(first)).toBe(1);
  expect(session.table(second)).toBe("two");
});

test("misuse of a table is a compiler bug", () => {
  const session = memorySession();
  const key = tableKey<number>("late");
  expect(() => session.table(key)).toThrow(CompilerBug);
  session.provide(key, 1);
  expect(() => session.provide(key, 2)).toThrow("provided twice");
  const cyclic: TableKey<number> = tableKey("cyclic", (s) => s.table(cyclic));
  expect(() => session.table(cyclic)).toThrow("reads itself");
});
