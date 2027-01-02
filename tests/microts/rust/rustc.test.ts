import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attr, constItem, file, fn, meta } from "../../../microts/compiler/backend/rust/build-item.ts";
import { binary, lit, macroCall, path, unit } from "../../../microts/compiler/backend/rust/build.ts";
import type { Item } from "../../../microts/compiler/backend/rust/ast.ts";
import { printFile } from "../../../microts/compiler/backend/rust/print.ts";
import { samples } from "./random-expr.ts";
import { randomBlocks } from "./random-syntax.ts";
import { showcase } from "./showcase.ts";

// The printed text is checked by the Rust tools themselves.

const rustc = Bun.which("rustc");
const rustfmt = Bun.which("rustfmt");
const NOOP = "macro_rules! noop { ($($t:tt)*) => {}; }\npub(crate) use noop;\n";

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "microts-rust-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Outcome {
  readonly code: number;
  readonly stderr: string;
}

function run(command: string, args: readonly string[]): Outcome {
  const { exitCode, stderr } = Bun.spawnSync([command, ...args], { cwd: dir, stdout: "ignore", stderr: "pipe" });
  return { code: exitCode, stderr: stderr.toString() };
}

function source(name: string, text: string): string {
  const at = join(dir, name);
  writeFileSync(at, text);
  return at;
}

function compile(compiler: string, name: string, text: string): Outcome {
  const input = source(`${name}.rs`, text);
  const output = join(dir, `lib${name}.rmeta`);
  return run(compiler, ["--edition", "2021", "--crate-type", "lib", "--emit=metadata", "-o", output, input]);
}

/** One constant per sample, and an assertion that rustc computes the expected value. */
function sampleFile(seed: number): string {
  const items = samples(seed, 600, 5).flatMap(({ ty, expr, expected }, i): Item[] => [
    constItem(`C${i}`, ty, expr),
    constItem("_", { kind: "unit" }, macroCall("assert", binary(path(`C${i}`), "==", expected), lit.str(`C${i}`))),
  ]);
  return printFile(file([...items, constItem("_", { kind: "unit" }, unit)], [attr("allow", "warnings")]));
}

test("printing is deterministic", () => {
  expect(printFile(showcase())).toBe(printFile(showcase()));
  expect(sampleFile(1)).toBe(sampleFile(1));
});

describe("rustfmt", () => {
  if (rustfmt === null) {
    test.skip("rustfmt is not on PATH", () => {});
    return;
  }
  test("parses the showcase", () => {
    const at = source("showcase_fmt.rs", printFile(showcase()) + NOOP);
    expect(run(rustfmt, ["--edition", "2021", "--emit", "stdout", at])).toMatchObject({ code: 0, stderr: "" });
  });
});

describe("rustc", () => {
  if (rustc === null) {
    test.skip("rustc is not on PATH", () => {});
    return;
  }
  test("compiles the showcase", () => {
    expect(compile(rustc, "showcase", printFile(showcase()) + NOOP)).toEqual({ code: 0, stderr: "" });
  }, 30_000);

  test("parses every combination of expressions", () => {
    // A disabled item is parsed and then dropped, so the names in it need no definition.
    const disabled = [attr("cfg", meta.list("any"))];
    const items = randomBlocks(1, 3000).map((body, i) => fn(`f${i}`, [], body, { attrs: disabled }));
    expect(compile(rustc, "syntax", printFile(file(items)))).toEqual({ code: 0, stderr: "" });
  }, 30_000);

  test("computes the value of every random expression", () => {
    expect(compile(rustc, "samples", sampleFile(1))).toEqual({ code: 0, stderr: "" });
  }, 30_000);
});
