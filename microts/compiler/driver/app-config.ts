import { unreachable } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import { NO_SPAN } from "../support/span.ts";
import { type ConstantValue, Members, readConstants } from "./config-members.ts";
import { extensionOf, isAbsolutePath, isWithin, resolvePath } from "./paths.ts";
import type { SourceHost } from "./source-host.ts";

export type FrameworkId = "solid" | "vue";

/**
 * What the entry is:
 * - `component`: the file of the root component;
 * - `headless`: a module without a view, whose exports the host calls;
 * - `mir`: a program in the text form of MIR.
 */
export type EntryKind = "component" | "headless" | "mir";

/** The machine the program runs on. No member changes what a program computes before a limit is reached. */
export interface TargetConfig {
  readonly name: string;
  /** Whether the processor computes doubles. Without, each operation is a call of a library function. */
  readonly doubleFpu: boolean;
  /** The bytes of stack the program may use. Null when the configuration does not state it. */
  readonly stackBytes: number | null;
  /** Levels of nesting in JSON text and in dynamic data. One more raises a RangeError. */
  readonly jsonDepth: number;
  /** The largest array of constant size, in bytes, that is placed on the stack. Zero: none is. */
  readonly stackArrayBytes: number;
  /** How often one match of a regular expression may go back before it traps. */
  readonly regexpRetries: number;
  /** The bytes the matching machine may keep for going back. One match that needs more traps. */
  readonly regexpStackBytes: number;
}

/** The members a configuration states. A member is absent or has a value: what is not stated has no null. */
export type TargetSettings = { readonly [K in keyof TargetConfig]?: NonNullable<TargetConfig[K]> };

/** `auto`: a pattern is a function of its own where its form allows it. `table`: every pattern is a table for one shared machine. */
export type RegexpForm = "auto" | "table";

export type LintLevel = "allow" | "warn" | "error";

interface LintInfo {
  /** What the lint reports. */
  readonly title: string;
  /** The level for a target when the configuration gives none. */
  readonly defaultLevel: (target: TargetConfig) => LintLevel;
}

/** The warnings whose level a configuration sets. */
export const LINTS = {
  "numbers.double": { title: "an operation on doubles inside a loop", defaultLevel: ({ doubleFpu }) => (doubleFpu ? "allow" : "warn") },
} as const satisfies Readonly<Record<string, LintInfo>>;

export type LintName = keyof typeof LINTS;
export type LintLevels = Readonly<Record<LintName, LintLevel>>;

export type { ConstantValue } from "./config-members.ts";

export interface AppConfig {
  /** Absolute directory of the application. */
  readonly rootDir: string;
  /** Absolute path of the entry: .tsx or .vue for a component of Solid or Vue, .ts for a headless module, .mir for MIR. */
  readonly entry: string;
  readonly entryKind: EntryKind;
  /** The framework whose standard library and component files the application uses. */
  readonly framework: FrameworkId;
  /** Frames per second of the model clock. */
  readonly tickHz: number;
  /** Animation theme, passed to the style compiler without interpretation. */
  readonly theme?: unknown;
  readonly target: TargetConfig;
  /** The values of the names that source declares with `declare const`, ordered by name. */
  readonly constants: ReadonlyMap<string, ConstantValue>;
  readonly regexpForm: RegexpForm;
  readonly lints: LintLevels;
}

/** The settings that do not say which program is compiled. Each has a default. */
export interface AppSettings {
  readonly tickHz?: number;
  readonly theme?: unknown;
  /** A target with a name other than `host` states `doubleFpu`. */
  readonly target?: TargetSettings;
  readonly constants?: Readonly<Record<string, ConstantValue>>;
  readonly regexpForm?: RegexpForm;
  readonly lints?: Partial<LintLevels>;
}

/** An AppConfig whose defaulted members may be absent. A member that is `undefined` is absent. */
export interface AppConfigInput extends AppSettings {
  readonly rootDir: string;
  readonly entry: string;
  /** Default: `component`. */
  readonly entryKind?: EntryKind;
  readonly framework: FrameworkId;
}

export const DEFAULT_TICK_HZ = 60;
const MAX_TICK_HZ = 240;
/** Counters and sizes of a program are 32 bits wide. */
const MAX_U32 = 0xffff_ffff;

/** The name of the target when the configuration gives none: a machine that computes doubles. */
const HOST = "host";
const DEFAULT_JSON_DEPTH = 64;
/** The stack one level of nested JSON takes in the generated code, measured on thumbv7em: the least and the most. */
const JSON_LEVEL_BYTES = { least: 84, most: 152 } as const;

const APP_MEMBERS = {
  rootDir: true, entry: true, entryKind: true, framework: true, tickHz: true, theme: true, target: true, constants: true, regexpForm: true, lints: true,
} as const satisfies Readonly<Record<keyof AppConfig, true>>;

const TARGET_MEMBERS = {
  name: true, doubleFpu: true, stackBytes: true, jsonDepth: true, stackArrayBytes: true, regexpRetries: true, regexpStackBytes: true,
} as const satisfies Readonly<Record<keyof TargetConfig, true>>;

/**
 * Checks every member and fills in the defaults. The input can come from a file, so its type is
 * not relied on: each member that is unknown, of a wrong kind or out of range is one error, and
 * has its default in the result.
 */
export function readAppConfig(input: AppConfigInput, host: SourceHost, diagnostics: Diagnostics): AppConfig {
  const members = new Members("", input, Object.keys(APP_MEMBERS), diagnostics);
  const before = diagnostics.errorCount;
  const program = {
    rootDir: normalized(members.text("rootDir", "")),
    entry: normalized(members.text("entry", "")),
    entryKind: members.oneOf<EntryKind>("entryKind", ["component", "headless", "mir"], "component"),
    framework: members.oneOf<FrameworkId>("framework", ["solid", "vue"], "solid"),
  };
  // The files are looked for only when it is known which ones are meant.
  if (diagnostics.errorCount === before) validateFiles(program, host, diagnostics);

  const target = readTarget(members.object("target", Object.keys(TARGET_MEMBERS)), diagnostics);
  const theme = members.any("theme");
  return {
    ...program,
    tickHz: members.integer("tickHz", [1, MAX_TICK_HZ]) ?? DEFAULT_TICK_HZ,
    ...(theme === undefined ? {} : { theme }),
    target,
    constants: readConstants(members.any("constants"), diagnostics),
    regexpForm: members.oneOf<RegexpForm>("regexpForm", ["auto", "table"], "auto"),
    lints: readLints(members.object("lints", Object.keys(LINTS)), target),
  };
}

function readTarget(members: Members, diagnostics: Diagnostics): TargetConfig {
  const name = members.text("name", HOST);
  if (name !== HOST && !members.has("doubleFpu")) {
    diagnostics.error("MT0001", NO_SPAN, `target "${name}" has no doubleFpu: state whether its processor computes doubles`);
  }
  const stackBytes = members.integer("stackBytes", [1, MAX_U32]) ?? null;
  const jsonDepth = members.integer("jsonDepth", [1, MAX_U32]);
  const stackArrayBytes = members.integer("stackArrayBytes", [0, MAX_U32]);
  const target: TargetConfig = {
    name,
    doubleFpu: members.boolean("doubleFpu", true),
    stackBytes,
    jsonDepth: jsonDepth ?? defaultJsonDepth(stackBytes),
    stackArrayBytes: stackArrayBytes ?? 64,
    regexpRetries: members.integer("regexpRetries", [1, MAX_U32]) ?? 1_000_000,
    regexpStackBytes: members.integer("regexpStackBytes", [1, MAX_U32]) ?? 4096,
  };
  // A limit has to fit the stack when the configuration states both. A default is not an error.
  if (stackBytes === null) return target;
  const needed = (jsonDepth ?? 0) * JSON_LEVEL_BYTES.least;
  if (needed > stackBytes) {
    diagnostics.error("MT0001", NO_SPAN, `target.jsonDepth is ${jsonDepth}, which takes at least ${needed} bytes of stack, and target.stackBytes is ${stackBytes}`);
  }
  if (stackArrayBytes !== undefined && stackArrayBytes > stackBytes) {
    diagnostics.error("MT0001", NO_SPAN, `target.stackArrayBytes is ${stackArrayBytes}, which is more than target.stackBytes, ${stackBytes}`);
  }
  return target;
}

/** The levels take at most half of a stack whose size is stated. */
function defaultJsonDepth(stackBytes: number | null): number {
  if (stackBytes === null) return DEFAULT_JSON_DEPTH;
  return Math.min(DEFAULT_JSON_DEPTH, Math.max(1, Math.floor(stackBytes / 2 / JSON_LEVEL_BYTES.most)));
}

function readLints(members: Members, target: TargetConfig): LintLevels {
  const level = (name: LintName): LintLevel => members.oneOf<LintLevel>(name, ["allow", "warn", "error"], LINTS[name].defaultLevel(target));
  return { "numbers.double": level("numbers.double") };
}

/** A relative path is kept as written, so that the error about it has what the caller passed. */
function normalized(path: string): string {
  return isAbsolutePath(path) ? resolvePath("/", path) : path;
}

type ProgramFiles = Pick<AppConfig, "rootDir" | "entry" | "entryKind" | "framework">;

function validateFiles(app: ProgramFiles, host: SourceHost, diagnostics: Diagnostics): void {
  if (!isAbsolutePath(app.rootDir)) {
    diagnostics.error("MT0001", NO_SPAN, `rootDir must be an absolute path, not "${app.rootDir}"`);
  } else if (!host.directoryExists(app.rootDir)) {
    diagnostics.error("MT0001", NO_SPAN, `rootDir ${app.rootDir} is not a directory`);
  }
  validateEntry(app, host, diagnostics);
}

function validateEntry(app: ProgramFiles, host: SourceHost, diagnostics: Diagnostics): void {
  const { entry } = app;
  if (!isAbsolutePath(entry)) {
    diagnostics.error("MT0001", NO_SPAN, `entry must be an absolute path, not "${entry}"`);
    return;
  }
  if (isAbsolutePath(app.rootDir) && !isWithin(app.rootDir, entry)) {
    diagnostics.error("MT0001", NO_SPAN, `entry ${entry} is outside rootDir ${app.rootDir}`);
  }
  const { extension, what } = entryFile(app);
  if (extensionOf(entry) !== extension) {
    diagnostics.error("MT0021", NO_SPAN, `${what} is a ${extension} file, not ${entry}`);
    return;
  }
  if (!host.fileExists(entry)) diagnostics.error("MT0002", NO_SPAN, `entry ${entry} does not exist`);
}

function entryFile({ entryKind, framework }: ProgramFiles): { readonly extension: string; readonly what: string } {
  switch (entryKind) {
    case "component":
      return framework === "solid"
        ? { extension: ".tsx", what: "the root component of a Solid application" }
        : { extension: ".vue", what: "the root component of a Vue application" };
    case "headless":
      return { extension: ".ts", what: "the entry of a headless program" };
    case "mir":
      return { extension: ".mir", what: "a program in the text form of MIR" };
    default:
      return unreachable(entryKind, "entry kind");
  }
}
