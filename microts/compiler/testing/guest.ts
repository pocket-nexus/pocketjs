// The guest runner: the case's source on the stock framework packages, in Bun. Each case has
// its own process, so module state is fresh and a case that does not end can be stopped.
//
// A case that uses a framework is built as the guest of an application is, and each function is
// called in one frame of the framework's frame loop.

import { fileURLToPath } from "node:url";
import type { FrameworkId } from "../driver/app-config.ts";
import { observeProcess, functionsFor, runConcurrently, skipView } from "./runner.ts";
import type { CaseRunner } from "./runner.ts";

/** What the child process is told to run; passed as JSON in its first argument. */
export interface GuestJob {
  readonly entry: string;
  readonly functions: readonly string[];
  readonly probes: readonly string[];
  /** The framework whose frame loop calls the functions. */
  readonly framework?: FrameworkId;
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
        const { entry, probes, framework } = testCase;
        const job: GuestJob = { entry, functions, probes, ...(framework === undefined ? {} : { framework }) };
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
