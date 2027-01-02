// The command line of the compiler.
//
//   bun microts/compiler/driver/main.ts build <entry> --out <directory>
//
// The entry is a module without a view, or a program in the text form of MIR (.mir), which
// starts at the stage behind its phase.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { unreachable } from "../support/assert.ts";
import { renderDiagnostic } from "../support/diag.ts";
import type { AppSettings } from "./app-config.ts";
import { type Compilation, compile, compileMir, DUMPS, STAGES } from "./compile.ts";
import type { CompileOptions } from "./options.ts";
import { extensionOf, resolvePath } from "./paths.ts";
import type { StageTiming } from "./pipeline.ts";
import { nodeSourceHost } from "./source-host-node.ts";

/** The file of each dump in the output directory. */
const FILES: ReadonlyMap<string, string> = new Map([
  ["config", "config.txt"],
  ["hir", "hir.txt"],
  ["hir-mono", "hir-mono.txt"],
  ["mir-built", "built.mir"],
  ["mir-repr", "repr.mir"],
  ["mir-owned", "owned.mir"],
  ["clones", "clones.txt"],
  ["rust", "program.rs"],
]);

const EXIT = { ok: 0, errors: 1, bug: 2 } as const;

/** The members of the configuration that are not arguments of the command. */
const SETTINGS: readonly string[] = Object.keys({
  tickHz: true, theme: true, target: true, constants: true, regexpForm: true, lints: true,
} satisfies Readonly<Record<keyof AppSettings, true>>);

const USAGE = `usage: bun microts/compiler/driver/main.ts build <entry> --out <directory> [options]

  <entry>              a .ts module without a view, or a .mir file
  --out <directory>    where the files go; not needed when no file is asked for
  --root <directory>   what the paths of embedded files are relative to (default: the directory of the entry)
  --config <file>      settings of the application as JSON: an object with any of
                       ${SETTINGS.join(", ")}
  --emit <dumps>       a list separated by commas, default "rust", with --stop-after none:
                       ${DUMPS.join(", ")}
  --stop-after <stage> the last stage that runs:
                       ${STAGES.join(", ")}
  --timings            print the time of each stage

The exit status is 1 when the program or the command has an error and 2 for a defect of the compiler.
`;

export interface Terminal {
  out(text: string): void;
  error(text: string): void;
  /** Whether errors are shown with colours. */
  readonly color: boolean;
}

/** Runs the command line and returns the exit status. */
export function main(args: readonly string[], terminal: Terminal): number {
  const command = readCommand(args);
  if (typeof command === "string") {
    terminal.error(`${command}\n\n${USAGE}`);
    return EXIT.errors;
  }
  const { entry, rootDir, out, app, options, timings } = command;
  const host = nodeSourceHost();
  const isMir = extensionOf(entry) === ".mir";
  const text = isMir ? host.readFile(entry) : undefined;
  const wrong = isMir && text === undefined ? `the entry ${entry} does not exist` : isMir && rootDir !== undefined ? "--root has no meaning for a .mir file" : null;
  if (wrong !== null) {
    terminal.error(`${wrong}\n`);
    return EXIT.errors;
  }
  const compilation = text === undefined
    ? compile({ entry, host, app, options, ...(rootDir === undefined ? {} : { rootDir }) })
    : compileMir({ text, path: entry, app, options });

  const { session, result } = compilation;
  for (const diagnostic of session.diagnostics.sorted()) terminal.error(`${renderDiagnostic(diagnostic, session.sources, { color: terminal.color })}\n\n`);
  if (out !== null) writeDumps(result.dumps, out, terminal);
  if (timings) terminal.out(timingsText(result.timings));
  return exitStatus(result.outcome);
}

interface Command {
  /** Absolute paths. */
  readonly entry: string;
  readonly rootDir: string | undefined;
  /** Null when the command writes no file. */
  readonly out: string | null;
  readonly app: AppSettings;
  readonly options: Partial<CompileOptions>;
  readonly timings: boolean;
}

/** The command, or what is wrong with the arguments. Names of stages and dumps are checked by the pipeline. */
function readCommand(args: readonly string[]): Command | string {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        out: { type: "string" },
        root: { type: "string" },
        config: { type: "string" },
        emit: { type: "string" },
        "stop-after": { type: "string" },
        timings: { type: "boolean", default: false },
        force: { type: "string", multiple: true },
      },
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const { values, positionals } = parsed;
  const [name, entry, ...extra] = positionals;
  if (name !== "build") return name === undefined ? "a command is required" : `unknown command "${name}"`;
  if (values.force !== undefined) return "--force is for tests: the conformance command and the fuzzer take it";
  if (entry === undefined || extra.length > 0) return "one entry is required";
  const stopAfter = values["stop-after"];
  const emit = values.emit?.split(",").map((dump) => dump.trim()) ?? (stopAfter === undefined ? ["rust"] : []);
  if (emit.length > 0 && values.out === undefined) return "--out names the directory of the files";
  const absolute = (path: string): string => resolvePath(process.cwd(), path);
  const app = values.config === undefined ? {} : readSettings(absolute(values.config));
  if (typeof app === "string") return app;
  return {
    entry: absolute(entry),
    rootDir: values.root === undefined ? undefined : absolute(values.root),
    out: emit.length === 0 || values.out === undefined ? null : absolute(values.out),
    app,
    options: { verify: true, emit, ...(stopAfter === undefined ? {} : { stopAfter }) },
    timings: values.timings,
  };
}

/** The settings of a file, or what is wrong with it. The session checks the value of each one. */
function readSettings(path: string): AppSettings | string {
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return `--config ${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!isObject(settings)) return `--config ${path}: the file must contain an object`;
  const other = Object.keys(settings).find((name) => !SETTINGS.includes(name));
  return other === undefined ? settings : `--config ${path}: "${other}" is not one of ${SETTINGS.join(", ")}`;
}

/** Every member of AppSettings is optional, and the kind of each is an error the session reports. */
function isObject(value: unknown): value is AppSettings {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A run that stopped at an error leaves the dumps of the stages before it, which are written too. */
function writeDumps(dumps: ReadonlyMap<string, string>, directory: string, terminal: Terminal): void {
  if (dumps.size === 0) return;
  mkdirSync(directory, { recursive: true });
  for (const [dump, text] of dumps) {
    const file = join(directory, FILES.get(dump) ?? `${dump}.txt`);
    writeFileSync(file, text);
    terminal.out(`${file}\n`);
  }
}

function timingsText(timings: readonly StageTiming[]): string {
  const total = timings.reduce((sum, { milliseconds }) => sum + milliseconds, 0);
  const rows = [...timings, { stage: "total", milliseconds: total }];
  const width = Math.max(...rows.map(({ stage }) => stage.length));
  return rows.map(({ stage, milliseconds }) => `${stage.padEnd(width)} ${milliseconds.toFixed(1).padStart(8)} ms\n`).join("");
}

export function exitStatus(outcome: Compilation["result"]["outcome"]): number {
  switch (outcome.kind) {
    case "complete":
    case "stopAfter":
      return EXIT.ok;
    case "errors":
      return EXIT.errors;
    case "bug":
      return EXIT.bug;
    default:
      return unreachable(outcome, "outcome");
  }
}

/** An exception that is not a CompilerBug is a defect of the compiler as well. */
function run(): number {
  const terminal: Terminal = {
    out: (text) => void process.stdout.write(text),
    error: (text) => void process.stderr.write(text),
    color: process.stderr.isTTY && process.env["NO_COLOR"] === undefined,
  };
  try {
    return main(process.argv.slice(2), terminal);
  } catch (error) {
    terminal.error(`internal compiler error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return EXIT.bug;
  }
}

if (import.meta.main) process.exitCode = run();
