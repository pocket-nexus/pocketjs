// The seed of a small program that the compiler accepts and that runs to its end, for the
// tests of the command. Which one that is depends on the generator and on the alias rules.

import { bug } from "../../../microts/compiler/support/assert.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { jobOf } from "../../../microts/compiler/testing/fuzz/job.ts";
import { judge } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";

const COUNT = 40;

export function acceptedSeed(): number {
  const jobs = Array.from({ length: COUNT }, (_, seed) => jobOf(randomProgram(seed)));
  const batch = new Batch(jobs.map(({ source }) => source));
  const bySize = [...jobs.entries()].sort(([, a], [, b]) => a.source.length - b.source.length);
  for (const [seed, job] of bySize) {
    const verdict = judge(batch, seed, job, "owned");
    if (verdict.kind === "equal" && !verdict.trapped) return seed;
  }
  return bug(`no program of the first ${COUNT} seeds is accepted`);
}
