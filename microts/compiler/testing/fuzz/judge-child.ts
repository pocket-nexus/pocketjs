// The process that compiles and runs programs for `judge.ts`. It reads one request per line
// from standard input and answers with one line. Nothing else is written to standard output.

import { createInterface } from "node:readline";
import { writeSync } from "node:fs";
import { Batch } from "./batch.ts";
import type { Request, Response } from "./judge.ts";
import type { Job } from "./job.ts";
import { judge, type Stage } from "./oracle.ts";

let jobs: readonly Job[] = [];
let batch = new Batch([]);
let stage: Stage = "built";

function answer(request: Request): Response {
  switch (request.kind) {
    case "load":
      ({ jobs, stage } = request);
      batch = new Batch(jobs.map(({ source }) => source));
      return { kind: "loaded" };
    case "judge": {
      const job = jobs[request.index];
      if (job === undefined) throw new Error(`no job ${request.index}`);
      return { kind: "judged", verdict: judge(batch, request.index, job, stage, new Set(request.force)) };
    }
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const request: Request = JSON.parse(line);
  writeAll(`${JSON.stringify(answer(request))}\n`);
}

function writeAll(text: string): void {
  const bytes = new TextEncoder().encode(text);
  for (let sent = 0; sent < bytes.length; ) sent += writeSync(1, bytes, sent);
}
