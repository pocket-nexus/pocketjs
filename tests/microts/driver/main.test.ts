// The command line. golden/ has a program and the files the command writes for it:
//
//   bun microts/compiler/driver/main.ts build tests/microts/driver/golden/visits.ts \
//     --out tests/microts/driver/golden --emit config,hir,hir-mono,mir-built,mir-repr,mir-owned,clones,rust
//
// A change of a printer, a pass or the emitter changes these files; run the command again.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DUMPS, STAGES } from "../../../microts/compiler/driver/compile.ts";
import { exitStatus, main } from "../../../microts/compiler/driver/main.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";

const GOLDEN = fileURLToPath(new URL("./golden", import.meta.url));
const SOURCE = "visits.ts";
// Below the repository, where the name of the framework package resolves.
const parent = fileURLToPath(new URL("../../../.pocket-build/microts-driver-tests/", import.meta.url));
mkdirSync(parent, { recursive: true });
const scratch = mkdtempSync(join(parent, "run-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Run {
  readonly status: number;
  readonly out: string;
  readonly error: string;
}

function run(...args: readonly string[]): Run {
  let [out, error] = ["", ""];
  const status = main(args, { out: (text) => void (out += text), error: (text) => void (error += text), color: false });
  return { status, out, error };
}

/** Writes a file of the scratch directory and returns its path. */
function source(name: string, text: string): string {
  const path = join(scratch, name);
  writeFileSync(path, text);
  return path;
}

describe("the files of a program", () => {
  const files = readdirSync(GOLDEN).filter((file) => file !== SOURCE).sort();
  const out = join(scratch, "golden");

  test("each dump is written to its file", () => {
    expect(run("build", join(GOLDEN, SOURCE), "--out", out, "--emit", DUMPS.join(","))).toMatchObject({ status: 0, error: "" });
    expect(readdirSync(out).sort()).toEqual(files);
  });
  for (const file of files) test(file, () => expect(readFileSync(join(out, file), "utf8")).toBe(readFileSync(join(GOLDEN, file), "utf8")));

  test("without --emit the Rust module alone", () => {
    const alone = join(scratch, "rust");
    expect(run("build", join(GOLDEN, SOURCE), "--out", alone)).toEqual({ status: 0, out: `${join(alone, "program.rs")}\n`, error: "" });
    expect(readdirSync(alone)).toEqual(["program.rs"]);
  });

  test("the text form of MIR gives the same Rust as the source", () => {
    const again = join(scratch, "again");
    for (const entry of ["built.mir", "repr.mir", "owned.mir"]) {
      expect(run("build", join(GOLDEN, entry), "--out", again)).toMatchObject({ status: 0, error: "" });
      // The export table of the text has no entry for what the lowering left out.
      const rust = readFileSync(join(GOLDEN, "program.rs"), "utf8").split("\n").filter((line) => !line.startsWith("// The host cannot use")).join("\n");
      expect(readFileSync(join(again, "program.rs"), "utf8")).toBe(rust);
    }
  });
});

test("--stop-after alone checks the program and writes nothing", () => {
  const { status, out, error } = run("build", join(GOLDEN, SOURCE), "--stop-after", "alias", "--timings");
  expect([status, error]).toEqual([0, ""]);
  const rows = out.trimEnd().split("\n");
  expect(rows.map((row) => row.split(" ")[0])).toEqual(["program", "frontend", "instantiate", "closures", "alias", "total"]);
  expect(rows.every((row) => /^\S+ +\d+\.\d ms$/.test(row))).toBe(true);
});

describe("the settings of an application", () => {
  const entry = source("settings.ts", "export const one = 1;\n");
  const withSettings = (text: string): Run & { readonly report: string } => {
    const out = join(scratch, "settings");
    const result = run("build", entry, "--out", out, "--config", source("settings.json", text), "--emit", "config", "--stop-after", "program");
    const report = join(out, "config.txt");
    return { ...result, report: result.status === 0 ? readFileSync(report, "utf8") : "" };
  };

  test("the file and the report", () => {
    const { status, error, report } = withSettings('{ "target": { "name": "board", "doubleFpu": false }, "constants": { "RELEASE": true } }');
    expect([status, error]).toEqual([0, ""]);
    expect(report).toContain('target.name "board"\ntarget.doubleFpu false\n');
    expect(report).toEndWith("lints.numbers.double warn\nconstants.RELEASE true\n");
  });

  test("the report is also there for a program with an error in its first stage", () => {
    for (const [name, text, code] of [["typed.ts", "export const one: string = 1;\n", "MT0101"], ["text.mir", "mir phase=built dialect=solid\nentry init=@start\n", "MT0005"]] as const) {
      const out = join(scratch, `report-${name}`);
      const { status, error } = run("build", source(name, text), "--out", out, "--config", source("rate.json", '{ "tickHz": 30 }'), "--emit", "config");
      expect([status, error]).toEqual([1, expect.stringContaining(`error[${code}]`)]);
      // The settings of the file hold for both kinds of entry.
      expect(readFileSync(join(out, "config.txt"), "utf8")).toContain("tickHz 30\n");
    }
  });

  test("a constant with too many levels is an error and not a defect of the compiler", () => {
    const { status, error } = withSettings(`{ "constants": { "X": ${"[".repeat(40_000)}${"]".repeat(40_000)} } }`);
    expect(status).toBe(1);
    expect(error).toContain("error[MT0001]: constants.X nests more than 64 levels");
  });

  test("a wrong value is an error of the configuration", () => {
    const { status, error } = withSettings('{ "tickHz": 0, "target": { "jsonDepht": 3 } }');
    expect(status).toBe(1);
    expect(error).toContain('error[MT0001]: target has the unknown member "jsonDepht"');
    expect(error).toContain("error[MT0001]: tickHz must be an integer");
  });

  test("a file that has no settings", () => {
    for (const [text, message] of [
      ["[]", "the file must contain an object"],
      ["{", "JSON"],
      ['{ "entry": "a.ts" }', '"entry" is not one of tickHz, theme, target, constants, regexpForm, lints'],
      ['{ "force": ["numbers.f64"] }', '"force" is not one of'],
    ] as const) {
      const { status, error } = withSettings(text);
      expect([status, error]).toEqual([1, expect.stringContaining(message)]);
    }
  });
});

describe("a program with errors", () => {
  const entry = source(
    "wrong.ts",
    `import type { i32 } from "@pocketjs/framework/solid/std";
interface Box { n: i32 }
export function same(a: Box, b: Box): boolean {
  return a === b;
}
export function kept(): i32[] {
  const box: Box = { n: 1 };
  const boxes: Box[] = [box];
  boxes[0]!.n = 2;
  return [box.n];
}
`,
  );

  test("errors have a position, a code and the related positions", () => {
    const out = join(scratch, "wrong");
    const { status, out: printed, error } = run("build", entry, "--out", out, "--emit", "hir,rust");
    expect(status).toBe(1);
    // The frontend stops the run, so the program has no error of the alias analysis yet.
    expect(error).toStartWith("wrong.ts:4:10: error[MT2040]: ");
    expect(error).toContain("4 |   return a === b;\n  |          ^");
    expect(error).not.toContain("MT7030");
    expect([printed, existsSync(out)]).toEqual(["", false]);

    writeFileSync(entry, readFileSync(entry, "utf8").replace("a === b", "a.n === b.n"));
    const second = run("build", entry, "--out", out, "--emit", "hir,rust");
    expect(second.status).toBe(1);
    expect(second.error).toMatch(/^wrong\.ts:\d+:\d+: error\[MT7030\]: /);
    expect(second.error).toMatch(/\nwrong\.ts:\d+:\d+: (?!error)/);
    // The dumps of the stages before the error are there.
    expect(readdirSync(out)).toEqual(["hir.txt"]);
  });

  test("errors of TypeScript", () => {
    const { status, error } = run("build", source("types.ts", `export const n: number = "one";\n`), "--stop-after", "program");
    expect(status).toBe(1);
    expect(error).toStartWith("types.ts:1:14: error[MT0101]: Type 'string' is not assignable to type 'number'. (TS2322)\n");
  });

  test("errors of a text in the form of MIR", () => {
    const { status, error } = run("build", source("wrong.mir", "mir phase=built dialect=solid\nentry init=@start\n"), "--stop-after", "lower-view");
    expect(status).toBe(1);
    expect(error).toMatch(/^wrong\.mir:2:12: error\[MT0005\]: /);
  });
});

test("wrong arguments", () => {
  const usage = expect.stringContaining("usage: ");
  const messages: readonly (readonly [args: readonly string[], message: string])[] = [
    [[], "a command is required"],
    [["run", "a.ts"], 'unknown command "run"'],
    [["build"], "one entry is required"],
    [["build", "a.ts", "b.ts", "--out", "x"], "one entry is required"],
    [["build", "a.ts"], "--out names the directory of the files"],
    [["build", "a.ts", "--nope"], "'--nope'"],
    [["build", "a.ts", "--out", "x", "--force", "numbers.f64"], "--force is for tests"],
  ];
  for (const [args, message] of messages) {
    const { status, error } = run(...args);
    expect([status, error]).toEqual([1, usage]);
    expect(error.split("\n\n")[0]).toContain(message);
  }
  const named = (...args: readonly string[]): string => run("build", join(GOLDEN, SOURCE), "--out", scratch, ...args).error;
  expect(named("--emit", "lir")).toContain('error[MT0004]: emit names an unknown dump "lir"');
  expect(named("--stop-after", "link")).toContain(`stages: ${STAGES.join(", ")}`);
  expect(named("--emit", "rust", "--stop-after", "lower")).toContain('the dump "rust" is made in the stage "emit"');
  expect(run("build", join(scratch, "none.ts"), "--out", scratch)).toMatchObject({ status: 1, error: expect.stringContaining("error[MT0002]") });
  expect(run("build", join(scratch, "none.mir"), "--out", scratch)).toMatchObject({ status: 1, error: expect.stringContaining("does not exist") });
});

test("the exit status", () => {
  expect(exitStatus({ kind: "stopAfter", after: "lower", output: {} })).toBe(0);
  expect(exitStatus({ kind: "errors", after: "frontend" })).toBe(1);
  expect(exitStatus({ kind: "bug", after: "lower", error: new CompilerBug("broken") })).toBe(2);
});

test("the script prints to standard output and sets the exit status", () => {
  const script = fileURLToPath(new URL("../../../microts/compiler/driver/main.ts", import.meta.url));
  const command = (...args: readonly string[]) => Bun.spawnSync([process.execPath, script, ...args], { stdout: "pipe", stderr: "pipe" });
  const wrong = command("build");
  expect([wrong.exitCode, wrong.stdout.toString(), wrong.stderr.toString()]).toEqual([1, "", expect.stringContaining("usage:")]);
}, 30_000);
