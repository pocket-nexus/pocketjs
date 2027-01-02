// The process the guest runner starts for one case. Standard output carries observations
// only. An exit code other than 0 means the case is invalid, with the reason on standard error.
// Both outputs are bounded, because the parent keeps them in memory.

import { drainMicrotasks } from "bun:jsc";
import { writeSync } from "node:fs";
import { Console } from "node:console";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { FrameworkId } from "../driver/app-config.ts";
import { canon, CanonError } from "./canon.ts";
import type { GuestJob } from "./guest.ts";
import { MAX_OUTPUT_BYTES } from "./native-project.ts";
import { formatObservation, INIT } from "./observation.ts";
import type { Observation } from "./observation.ts";

/** Synchronous, so the observations before an endless loop reach the parent. */
function writeAll(fd: number, bytes: Uint8Array): void {
  for (let sent = 0; sent < bytes.length; ) sent += writeSync(fd, bytes, sent);
}

/** Ends the process when the observations exceed the limit. */
function createEmitter(): (observation: Observation) => void {
  let left = MAX_OUTPUT_BYTES;
  return (observation) => {
    const bytes = new TextEncoder().encode(`${formatObservation(observation)}\n`);
    left -= bytes.length;
    if (left < 0) {
      // Not an exception, which the case could catch.
      writeSync(2, `more than ${MAX_OUTPUT_BYTES} bytes of observations, in ${observation.fn}\n`);
      process.exit(1);
    }
    writeAll(1, bytes);
  };
}

/** Standard error up to the limit; the rest is dropped. */
function boundedStderr(): Writable {
  let left = MAX_OUTPUT_BYTES;
  return new Writable({
    decodeStrings: true,
    write(chunk: Uint8Array, _encoding, done) {
      left -= chunk.length;
      if (left >= 0) writeAll(2, chunk);
      done();
    },
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function canonOf(value: unknown, what: string): string {
  try {
    return canon(value);
  } catch (error) {
    throw error instanceof CanonError ? new CanonError(`${what}: ${error.message}`) : error;
  }
}

interface LoadedCase {
  readonly module: Readonly<Record<string, unknown>>;
  /** Calls a case function and completes the work its call caused. */
  readonly call: (fn: () => void) => void;
}

/** What the entry of the bundle exports. */
interface FrameLoop {
  readonly module: LoadedCase["module"];
  readonly advanceClock: () => void;
  readonly runFrameHooks: (buttons: number, axisDeltas?: undefined, resolveInput?: () => void) => void;
}

const FRAMEWORK_SOURCES = new URL("../../../framework/src/", import.meta.url);

/**
 * The build plugin of the framework. The module is named by a computed location, because it
 * belongs to the framework's project and is checked under that project's options, not these.
 */
const JSX_PLUGIN = new URL("../../../framework/compiler/jsx-plugin.ts", import.meta.url).href;

/** What this file uses of the module at `JSX_PLUGIN`. */
interface GuestBuild {
  readonly jsxPlugin: (guest: string, options: { readonly entry: string }) => Bun.BunPlugin;
}

/** The modules `render()` of each framework takes its frame loop from. */
const FRAME_MODULES = {
  solid: { guest: "solid", frame: "frame.ts", lifecycle: "lifecycle-solid-aot.ts" },
  vue: { guest: "vue-vapor", frame: "frame-vue-vapor.ts", lifecycle: "lifecycle-vue-aot.ts" },
} as const satisfies Record<FrameworkId, { guest: string; frame: string; lifecycle: string }>;

/**
 * The entry of the bundle. It evaluates the modules of the case and then does what `render()`
 * does around the mount: the callbacks and timers registered while the modules load are
 * dropped, and the first flush runs before any microtask.
 */
function bundleEntry(entry: string, framework: FrameworkId): string {
  const source = (file: string): string => JSON.stringify(fileURLToPath(new URL(file, FRAMEWORK_SOURCES)));
  const { frame, lifecycle } = FRAME_MODULES[framework];
  return `${framework === "vue" ? `import ${source("prelude.ts")};` : ""}
import { resetFrameHooks, runFrameHooks } from ${source(frame)};
import { flushLifecycleHooks } from ${source(lifecycle)};
import { __advanceClock as advanceClock, resetClock } from ${source("clock.ts")};
import * as module from ${JSON.stringify(entry)};
resetFrameHooks();
resetClock();
flushLifecycleHooks();
export { advanceClock, module, runFrameHooks };
`;
}

/** The program as tools/build.ts bundles the guest of an application. */
async function bundle(entry: string, framework: FrameworkId): Promise<string> {
  const path = "/conformance-case.js";
  const define = { "process.env.NODE_ENV": '"production"', ...(framework === "vue" ? { document: "globalThis.__pocketDocument" } : {}) };
  // Loaded here, because most cases use no framework.
  const { jsxPlugin }: GuestBuild = await import(JSX_PLUGIN);
  const plugins = [jsxPlugin(FRAME_MODULES[framework].guest, { entry })];
  try {
    const { outputs } = await Bun.build({
      entrypoints: [path],
      files: { [path]: bundleEntry(entry, framework) },
      target: "browser",
      format: "esm",
      conditions: ["browser"],
      define,
      plugins,
    });
    const [output] = outputs;
    if (output === undefined) throw new Error("the build has no output");
    return await output.text();
  } catch (error) {
    throw error instanceof AggregateError ? new Error(error.errors.map(String).join("\n")) : error;
  }
}

/** Returns the function that evaluates the modules of the case. */
async function prepare({ entry, framework }: GuestJob): Promise<() => Promise<LoadedCase>> {
  if (framework === undefined) return async () => ({ module: await import(entry), call: (fn) => fn() });
  const url = URL.createObjectURL(new Blob([await bundle(entry, framework)], { type: "text/javascript" }));
  return async () => {
    const { module, advanceClock, runFrameHooks }: FrameLoop = await import(url);
    drainMicrotasks();
    return {
      module,
      // A host advances the clock, runs the frame and then drains the job queue. After a frame
      // that threw it does not drain the queue.
      call(fn) {
        advanceClock();
        runFrameHooks(0, undefined, fn);
        drainMicrotasks();
      },
    };
  };
}

async function main(job: GuestJob): Promise<void> {
  const { functions, probes } = job;
  const emit = createEmitter();
  let running = INIT;
  // Only console.log is a host command. Other console output goes to standard error.
  const stderr = boundedStderr();
  const stderrConsole = new Console({ stdout: stderr, stderr });
  stderrConsole.log = (...args: readonly unknown[]): void => emit({ kind: "log", fn: running, text: args.map(String).join(" ") });
  Reflect.set(globalThis, "console", stderrConsole);

  const load = await prepare(job);
  let loaded: LoadedCase;
  try {
    loaded = await load();
  } catch (error) {
    // A module that does not parse, resolve or link is an invalid case, not a fault of the
    // program. An import of a name the other module does not export is a SyntaxError.
    if (
      error instanceof AggregateError || error instanceof BuildMessage || error instanceof ResolveMessage ||
      error instanceof SyntaxError
    ) throw error;
    emit({ kind: "trap", fn: INIT, message: errorText(error) });
    return;
  }

  const { module, call } = loaded;
  for (const name of functions) {
    running = name;
    const fn = module[name];
    if (typeof fn !== "function") throw new Error(`${name} is not a function`);
    let value: unknown;
    try {
      call(() => {
        value = fn();
      });
    } catch (error) {
      emit({ kind: "trap", fn: name, message: errorText(error) });
      continue;
    }
    emit({ kind: "result", fn: name, text: canonOf(value, name) });
    for (const probe of probes) {
      emit({ kind: "probe", fn: name, name: probe, text: canonOf(module[probe], `probe ${probe} after ${name}`) });
    }
  }
  // Before further microtasks run: a log from a callback that a function left behind is not made
  // during a call, and it would be attributed to the last function.
  process.exit(0);
}

try {
  const job: GuestJob = JSON.parse(process.argv[2] ?? "");
  await main(job);
} catch (error) {
  writeSync(2, `${errorText(error)}\n`);
  process.exit(1);
}
// A trap in a module initialiser. Timers it left behind do not keep the process alive.
process.exit(0);
