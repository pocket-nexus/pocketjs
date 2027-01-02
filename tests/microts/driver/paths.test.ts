import { expect, test } from "bun:test";
import {
  extensionOf,
  isAbsolutePath,
  isWithin,
  parentDirectory,
  resolvePath,
} from "../../../microts/compiler/driver/paths.ts";

test("resolvePath joins, normalises and keeps the root", () => {
  expect(resolvePath("/a/b", "c.ts")).toBe("/a/b/c.ts");
  expect(resolvePath("/a/b", "../c/./d.ts")).toBe("/a/c/d.ts");
  expect(resolvePath("/a", "/x//y/")).toBe("/x/y");
  expect(resolvePath("/", "../..")).toBe("/");
  expect(resolvePath("/a", "C:\\app\\..\\b.ts")).toBe("C:/b.ts");
});

test("parentDirectory stops at the root", () => {
  expect(["/a/b", "/a", "/", "C:/a", "C:/"].map(parentDirectory)).toEqual(["/a", "/", "/", "C:/", "C:/"]);
});

test("isWithin compares whole segments", () => {
  expect(isWithin("/app", "/app/x.ts")).toBe(true);
  expect(isWithin("/app", "/app")).toBe(true);
  expect(isWithin("/app", "/application/x.ts")).toBe(false);
  expect(isWithin("/", "/x.ts")).toBe(true);
});

test("isAbsolutePath and extensionOf", () => {
  expect(["/a", "C:/a", "C:\\a", "a", "./a", "C:a"].map(isAbsolutePath)).toEqual([true, true, true, false, false, false]);
  expect(["/a/b.tsx", "/a.b/c", "/a/.hidden", "/a/x.d.ts"].map(extensionOf)).toEqual([".tsx", "", "", ".ts"]);
});
