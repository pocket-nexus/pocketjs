import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { executeModelView } from "../microts/compiler/model-view-harness.ts";
import { registerModelFixture } from "./app-fixtures.ts";

test("negative row 05 releases nested Show focus targets when the outer block unmounts", async () => {
  const fixture = resolve("tests/fixtures/aot-model/negative/05-nested-show");
  registerModelFixture(fixture);
  const expected = JSON.parse(readFileSync(resolve(fixture, "expected.json"), "utf8"));
  const { javascript, rust } = await executeModelView(fixture);
  expect(javascript.frames).toEqual(expected.frames);
  expect(rust).toEqual(javascript);
}, 120_000);

// The executor compares every frame with the guest build.
test("removing a subtree moves the focus out of it once", async () => {
  const fixture = resolve("tests/fixtures/aot-model/focus-removal");
  registerModelFixture(fixture);
  const { rust } = await executeModelView(fixture);
  const commands = rust.frames.flatMap((frame: { commands: string[] }) => frame.commands);
  expect(commands).toEqual([
    "page 1", "mount card", "toolbar",
    "page 2", "unmount card", "toolbar",
    "page 3", "toolbar",
    "reset", "toolbar",
  ]);
}, 120_000);
