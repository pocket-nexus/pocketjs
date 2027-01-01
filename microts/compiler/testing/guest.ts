// The guest runner: the case's source on the stock framework packages, in Bun. Each case has
// its own process, so module state is fresh and a case that does not end can be stopped.

import { fileURLToPath } from "node:url";
import { observeProcess, functionsFor, runConcurrently, skipView } from "./runner.ts";
import type { CaseRunner } from "./runner.ts";

/** What the child process is told to run; passed as JSON in its first argument. */
export interface GuestJob {
  readonly entry: string;
  readonly functions: readonly string[];
  readonly probes: readonly string[];
}

export interface GuestOptions {
  readonly timeoutMs?: number;
}

export function guestRunner({ timeoutMs = 20_000 }: GuestOptions = {}): CaseRunner {
  const child = fileURLToPath(new URL("./guest-child.ts", import.meta.url));
  return {
    name: "guest",
    run: (cases) =>
      runConcurrently(cases, async (testCase) => {
        if (testCase.kind !== "headless") return skipView("guest");
        const functions = functionsFor("guest", testCase).map(({ name }) => name);
        const job: GuestJob = { entry: testCase.entry, functions, probes: testCase.probes };
        return observeProcess({
          // Under its default conditions Bun resolves `solid-js` to the server build, whose
          // effects do not run.
          command: [process.execPath, "--conditions=browser", child, JSON.stringify(job)],
          cwd: testCase.directory,
          timeoutMs,
          functions,
        });
      }),
  };
}
