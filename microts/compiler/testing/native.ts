// The native runner: the generated Rust of every case of a suite in one Cargo project, built
// once. The binary runs one case per process, so an abort or an endless loop ends one case.

import { Database, SQLiteError } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConformanceCase, HeadlessCase } from "./cases.ts";
import { COUNT_ALLOCATIONS, moduleFile, writeProject } from "./native-project.ts";
import type { NativeCaseUnit } from "./native-project.ts";
import { functionsFor, observeProcess, runConcurrently, skipView } from "./runner.ts";
import type { CaseOutcome, CaseRunner } from "./runner.ts";

export type { NativeCaseUnit, NativeEntry, NativeProbe } from "./native-project.ts";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));

/** The result of compiling one case to Rust. */
export type NativeCompilation =
  | { readonly kind: "unit"; readonly unit: NativeCaseUnit }
  /** The compiler reported errors; `message` is their rendered text. */
  | { readonly kind: "failed"; readonly message: string };

export interface NativeOptions {
  /** Names the Cargo package and its directory. Runs that share both take turns. */
  readonly suite: string;
  readonly compile: (testCase: HeadlessCase) => NativeCompilation | Promise<NativeCompilation>;
  /** Default: `engine/microts-next` of this repository. */
  readonly runtimeCrate?: string;
  /** Default: `.pocket-build/microts-conformance` of this repository. */
  readonly outputRoot?: string;
  /** Limit for one case; the build has no limit. */
  readonly timeoutMs?: number;
}

export function cargoPath(): string | undefined {
  return Bun.which("cargo") ?? undefined;
}

export function nativeRunner(options: NativeOptions): CaseRunner {
  return {
    name: "native",
    async run(cases) {
      using build = await buildCases(cases, options);
      const { executable, failures } = build;
      return await runConcurrently(cases, async (testCase): Promise<CaseOutcome> => {
        if (testCase.kind !== "headless") return skipView("native");
        const failure = failures.get(testCase.name);
        if (failure !== undefined || executable === undefined) {
          return { kind: "failed", message: failure ?? "the suite was not built", observations: [] };
        }
        return observeProcess({
          command: [executable, testCase.name],
          cwd: testCase.directory,
          timeoutMs: options.timeoutMs ?? 20_000,
          functions: functionsFor("native", testCase).map(({ name }) => name),
        });
      });
    },
  };
}

/** The allocations of each function of a case, up to the return of its value. */
export async function nativeAllocations(testCase: HeadlessCase, options: NativeOptions): Promise<ReadonlyMap<string, number>> {
  using build = await buildCases([testCase], options);
  const { executable, failures } = build;
  if (executable === undefined) throw new Error(failures.get(testCase.name) ?? "the suite was not built");
  const child = Bun.spawn([executable, testCase.name, COUNT_ALLOCATIONS], { cwd: testCase.directory, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return new Map(
    stderr.trim().split("\n").map((line) => {
      const [name = "", count] = line.split(" ");
      if (count === undefined || !Number.isInteger(Number(count))) throw new Error(`the process wrote "${line}"`);
      return [name, Number(count)];
    }),
  );
}

interface CaseBuild extends SuiteBuild, Disposable {}

/** Compiles and builds the cases. Until the result is disposed of, no other run builds the suite. */
async function buildCases(cases: readonly ConformanceCase[], options: NativeOptions): Promise<CaseBuild> {
  const units = new Map<string, NativeCaseUnit>();
  const failures = new Map<string, string>();
  for (const testCase of cases) {
    if (testCase.kind !== "headless") continue;
    const compiled = await compileCase(testCase, options);
    if (compiled.kind === "unit") units.set(testCase.name, compiled.unit);
    else failures.set(testCase.name, compiled.message);
  }
  const suite = options.suite.toLowerCase().replaceAll(/[^a-z0-9_-]/g, "-");
  const outputRoot = options.outputRoot ?? join(REPOSITORY, ".pocket-build/microts-conformance");
  const directory = join(outputRoot, suite);
  // Another run of the suite would replace the sources during the build and the executable
  // before its cases have run.
  const lock = await lockDirectory(directory);
  try {
    const build = await buildUnits([...units.values()], options, { suite, outputRoot, directory });
    for (const [name, message] of build.failures) failures.set(name, message);
    return { executable: build.executable, failures, [Symbol.dispose]: () => lock[Symbol.dispose]() };
  } catch (error) {
    lock[Symbol.dispose]();
    throw error;
  }
}

/** An exception of the compiler fails the case it was compiling. */
async function compileCase(testCase: HeadlessCase, options: NativeOptions): Promise<NativeCompilation> {
  try {
    return await options.compile(testCase);
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
}

/**
 * Waits until no other runner, in this process or another one, holds the directory. SQLite
 * locks the file through the operating system, which drops the lock when the process dies.
 */
async function lockDirectory(directory: string): Promise<Disposable> {
  mkdirSync(directory, { recursive: true });
  const database = new Database(join(directory, "lock.sqlite"));
  for (;;) {
    try {
      database.run("BEGIN EXCLUSIVE");
      return { [Symbol.dispose]: () => database.close() };
    } catch (error) {
      if (!(error instanceof SQLiteError) || error.code !== "SQLITE_BUSY") {
        database.close();
        throw error;
      }
      await Bun.sleep(20);
    }
  }
}

interface BuildPlace {
  readonly suite: string;
  readonly outputRoot: string;
  /** The project directory, below `outputRoot`. */
  readonly directory: string;
}

interface SuiteBuild {
  /** Contains every unit that is not in `failures`. */
  readonly executable: string | undefined;
  readonly failures: ReadonlyMap<string, string>;
}

/**
 * Builds the units. A unit that rustc rejects is taken out and the rest is built again, so
 * one wrong case does not hide the results of the others.
 */
async function buildUnits(units: readonly NativeCaseUnit[], options: NativeOptions, place: BuildPlace): Promise<SuiteBuild> {
  const { suite, outputRoot, directory } = place;
  const failures = new Map<string, string>();
  const failAll = (rest: readonly NativeCaseUnit[], message: string): SuiteBuild => {
    for (const { name } of rest) failures.set(name, message);
    return { executable: undefined, failures };
  };
  const cargo = cargoPath();
  if (cargo === undefined) return failAll(units, "cargo is not installed");
  const runtimeCrate = options.runtimeCrate ?? join(REPOSITORY, "engine/microts-next");
  if (!existsSync(join(runtimeCrate, "Cargo.toml"))) return failAll(units, `the runtime crate ${runtimeCrate} does not exist`);

  let rest = units;
  // Each round takes out at least one unit.
  while (rest.length > 0) {
    const packageName = `microts-conformance-${suite}`;
    writeProject(rest, { packageName, directory, runtimeCrate, seedLock: join(REPOSITORY, "Cargo.lock") });
    const result = await cargoBuild(cargo, directory, join(outputRoot, "cargo-target"));
    if (result.executable !== undefined) return { executable: result.executable, failures };
    const rejected = rest.filter((unit) => result.errors.has(moduleFile(unit)));
    if (rejected.length === 0) return failAll(rest, result.output);
    for (const unit of rejected) failures.set(unit.name, (result.errors.get(moduleFile(unit)) ?? []).join("\n"));
    rest = rest.filter((unit) => !rejected.includes(unit));
  }
  return { executable: undefined, failures };
}

interface CargoResult {
  /** Present when the build succeeded. */
  readonly executable: string | undefined;
  /** Rendered errors by file, relative to `src/`. */
  readonly errors: ReadonlyMap<string, readonly string[]>;
  /** Everything cargo and rustc reported, for a failure no case module causes. */
  readonly output: string;
}

async function cargoBuild(cargo: string, directory: string, targetDirectory: string): Promise<CargoResult> {
  const child = Bun.spawn([cargo, "build", "--message-format=json", "--target-dir", targetDirectory], {
    cwd: directory,
    env: { ...process.env, CARGO_TERM_COLOR: "never" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const errors = new Map<string, string[]>();
  const rendered: string[] = [];
  let executable: string | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    const message: CargoMessage = JSON.parse(line);
    if (message.reason === "compiler-artifact" && message.executable) executable = message.executable;
    if (message.reason !== "compiler-message" || message.message?.level !== "error") continue;
    const text = message.message.rendered ?? message.message.message;
    rendered.push(text);
    for (const file of sourceFiles(message.message.spans)) {
      const list = errors.get(file) ?? [];
      list.push(text);
      errors.set(file, list);
    }
  }
  if (child.exitCode !== 0) executable = undefined;
  return { executable, errors, output: [...rendered, stderr].join("\n").trim() };
}

/**
 * The files of the project, relative to `src/`, an error points to. An error inside the
 * expansion of a macro of another crate points there, so the places of the calls count too.
 */
function sourceFiles(spans: readonly CargoSpan[]): ReadonlySet<string> {
  const files = new Set<string>();
  for (const primary of spans) {
    if (!primary.is_primary) continue;
    for (let span: CargoSpan | undefined = primary; span !== undefined; span = span.expansion?.span) {
      const file = span.file_name.replaceAll("\\", "/");
      if (file.startsWith("src/")) files.add(file.slice(4));
    }
  }
  return files;
}

interface CargoSpan {
  readonly file_name: string;
  readonly is_primary: boolean;
  /** The macro call the code of the span comes from. */
  readonly expansion?: { readonly span: CargoSpan } | null;
}

/** The fields read from cargo's JSON messages (`cargo build --message-format=json`). */
interface CargoMessage {
  readonly reason: string;
  readonly executable?: string | null;
  readonly message?: {
    readonly level: string;
    readonly message: string;
    readonly rendered: string | null;
    readonly spans: readonly CargoSpan[];
  };
}
