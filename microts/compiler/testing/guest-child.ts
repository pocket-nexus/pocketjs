// The process the guest runner starts for one case. Standard output carries observations
// only. An exit code other than 0 means the case is invalid, with the reason on standard error.
// Both outputs are bounded, because the parent keeps them in memory.

import { writeSync } from "node:fs";
import { Console } from "node:console";
import { Writable } from "node:stream";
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

async function main({ entry, functions, probes }: GuestJob): Promise<void> {
  const emit = createEmitter();
  let running = INIT;
  // Only console.log is a host command. Other console output goes to standard error.
  const stderr = boundedStderr();
  const stderrConsole = new Console({ stdout: stderr, stderr });
  stderrConsole.log = (...args: readonly unknown[]): void => emit({ kind: "log", fn: running, text: args.map(String).join(" ") });
  Reflect.set(globalThis, "console", stderrConsole);

  let module: Readonly<Record<string, unknown>>;
  try {
    module = await import(entry);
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

  for (const name of functions) {
    running = name;
    const fn = module[name];
    if (typeof fn !== "function") throw new Error(`${name} is not a function`);
    let value: unknown;
    try {
      value = fn();
    } catch (error) {
      emit({ kind: "trap", fn: name, message: errorText(error) });
      continue;
    }
    emit({ kind: "result", fn: name, text: canonOf(value, name) });
    for (const probe of probes) {
      emit({ kind: "probe", fn: name, name: probe, text: canonOf(module[probe], `probe ${probe} after ${name}`) });
    }
  }
  // Before the microtasks run: a log from a callback that a function left behind is not made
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
