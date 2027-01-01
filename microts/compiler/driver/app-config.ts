import type { Diagnostics } from "../support/diag.ts";
import { NO_SPAN } from "../support/span.ts";
import { isIntegerIn } from "./options.ts";
import { extensionOf, isAbsolutePath, isWithin, resolvePath } from "./paths.ts";
import type { SourceHost } from "./source-host.ts";

export type FrameworkId = "solid" | "vue";

export interface AppConfig {
  /** Absolute directory of the application. */
  readonly rootDir: string;
  /** Absolute path of the root component file: .tsx for Solid, .vue for Vue. */
  readonly entry: string;
  readonly framework: FrameworkId;
  /** Frames per second of the model clock. */
  readonly tickHz: number;
  /** Animation theme, passed to the style compiler without interpretation. */
  readonly theme?: unknown;
}

/** An AppConfig whose defaulted fields may be absent. */
export type AppConfigInput = Omit<AppConfig, "tickHz"> & { readonly tickHz?: number };

export const DEFAULT_TICK_HZ = 60;
const MAX_TICK_HZ = 240;

export function completeAppConfig(input: AppConfigInput): AppConfig {
  return {
    ...input,
    rootDir: normalized(input.rootDir),
    entry: normalized(input.entry),
    tickHz: input.tickHz ?? DEFAULT_TICK_HZ,
  };
}

/** A relative path is kept as written, so validation reports what the caller passed. */
function normalized(path: string): string {
  return isAbsolutePath(path) ? resolvePath("/", path) : path;
}

export function validateAppConfig(app: AppConfig, host: SourceHost, diagnostics: Diagnostics): void {
  if (!isIntegerIn(app.tickHz, 1, MAX_TICK_HZ)) {
    diagnostics.error(
      "MT0001",
      NO_SPAN,
      `tickHz must be an integer from 1 through ${MAX_TICK_HZ}, not ${app.tickHz}`,
    );
  }
  if (!isAbsolutePath(app.rootDir)) {
    diagnostics.error("MT0001", NO_SPAN, `rootDir must be an absolute path, not "${app.rootDir}"`);
  } else if (!host.directoryExists(app.rootDir)) {
    diagnostics.error("MT0001", NO_SPAN, `rootDir ${app.rootDir} is not a directory`);
  }
  validateEntry(app, host, diagnostics);
}

function validateEntry(app: AppConfig, host: SourceHost, diagnostics: Diagnostics): void {
  const { entry, framework } = app;
  if (!isAbsolutePath(entry)) {
    diagnostics.error("MT0001", NO_SPAN, `entry must be an absolute path, not "${entry}"`);
    return;
  }
  if (isAbsolutePath(app.rootDir) && !isWithin(app.rootDir, entry)) {
    diagnostics.error("MT0001", NO_SPAN, `entry ${entry} is outside rootDir ${app.rootDir}`);
  }
  const expected = framework === "solid" ? ".tsx" : ".vue";
  if (extensionOf(entry) !== expected) {
    const name = framework === "solid" ? "Solid" : "Vue";
    diagnostics.error("MT0021", NO_SPAN, `the root component of a ${name} application is a ${expected} file, not ${entry}`);
    return;
  }
  if (!host.fileExists(entry)) diagnostics.error("MT0002", NO_SPAN, `entry ${entry} does not exist`);
}
