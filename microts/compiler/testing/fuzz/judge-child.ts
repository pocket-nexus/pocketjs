// The process that compiles and runs programs for `judge.ts`. It reads one request per line
// from standard input and answers with one line, after one line for each activity it enters.
// Nothing else is written to standard output.

import { createInterface } from "node:readline";
import { writeSync } from "node:fs";
import { Batch } from "./batch.ts";
import { unreachable } from "../../support/assert.ts";
import type { Request, Response } from "./judge.ts";
import type { Job } from "./job.ts";
import { type Activity, judge, type Stage } from "./oracle.ts";
import type { Seeded } from "./seeded.ts";

// It does not keep the process alive: without it the process ends with its input.
new Worker(new URL("./judge-watch.ts", import.meta.url)).unref();

let jobs: readonly Job[] = [];
let batch = new Batch([]);
let stage: Stage = "built";
let seeded: Seeded | null = null;

const enter = (activity: Activity): void => send({ kind: "entered", activity });

function answer(request: Request): Response {
  switch (request.kind) {
    case "load":
      ({ jobs, stage, seeded } = request);
      batch = new Batch(jobs.map(({ source }) => source));
      return { kind: "loaded" };
    case "judge": {
      const job = jobs[request.index];
      if (job === undefined) throw new Error(`no job ${request.index}`);
      return { kind: "judged", verdict: judge(batch, request.index, job, stage, new Set(request.force), { enter, seeded, isEndless: request.isEndless }) };
    }
    default:
      return unreachable(request, "request");
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const request: Request = JSON.parse(line);
  send(answer(request));
}

/** The line has left the process when this returns, so it is read also when the next step does not end. */
function send(response: Response): void {
  const bytes = new TextEncoder().encode(`${JSON.stringify(response)}\n`);
  try {
    for (let sent = 0; sent < bytes.length; ) sent += writeSync(1, bytes, sent);
  } catch (error) {
    // The process that asked has ended, and nothing reads the answer.
    if (error instanceof Error && "code" in error && error.code === "EPIPE") process.exit(0);
    throw error;
  }
}
