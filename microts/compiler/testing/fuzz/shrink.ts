// Makes a program smaller while its verdict keeps its cause. Edits are tried one by one on
// the same program; those that keep the cause are then applied together where that works. An
// edit that gives a program with a type error has another verdict and is dropped.

import { applyEdits, type Edit, PASSES } from "./edits.ts";
import { type Job, jobOf } from "./job.ts";
import type { Verdict } from "./oracle.ts";
import { type Program, printProgram } from "./tree.ts";

/** Programs compiled together. */
const STEP = 64;

/** What the shrinker needs of a `Judge`. */
export interface Judging {
  run(jobs: readonly Job[], timeoutMs?: number): AsyncIterable<Verdict>;
}

export interface ShrinkOptions {
  /** Time for all steps. The result is then the smallest program so far. */
  readonly budgetMs: number;
  /**
   * The cause is that a program takes longer than this. Each program that keeps the cause
   * then costs this time, so the first one is taken and the others are not tried.
   */
  readonly hangMs?: number;
}

export async function shrink(program: Program, judge: Judging, isSame: (verdict: Verdict) => boolean, { budgetMs, hangMs }: ShrinkOptions): Promise<Program> {
  const end = performance.now() + budgetMs;
  /** The edits that keep the cause, each on its own. */
  const successes = async (base: Program, edits: readonly Edit[], seen: Set<string>): Promise<readonly Edit[]> => {
    const { length } = printProgram(base, "source");
    const tried = edits.map((edit) => ({ edit, job: jobOf(applyEdits(base, [edit])) })).filter(({ job: { source } }) => source.length < length && !seen.has(source) && seen.add(source));
    const found: Edit[] = [];
    let at = 0;
    for await (const verdict of judge.run(tried.map(({ job }) => job), hangMs)) {
      const edit = tried[at++]?.edit;
      if (edit === undefined || !isSame(verdict)) continue;
      found.push(edit);
      if (hangMs !== undefined) break;
    }
    return found;
  };
  const keepsCause = async (candidate: Program): Promise<boolean> => {
    for await (const verdict of judge.run([jobOf(candidate)], hangMs)) return isSame(verdict);
    return false;
  };
  /** As many of the edits as keep the cause together. Each of them does on its own. */
  const together = async (base: Program, edits: readonly Edit[]): Promise<Program> => {
    let kept: readonly Edit[] = edits.slice(0, 1);
    for (let rest = edits.slice(1), size = rest.length; rest.length > 0 && performance.now() < end; ) {
      const added = [...kept, ...rest.slice(0, size)];
      if (await keepsCause(applyEdits(base, added))) {
        kept = added;
        rest = rest.slice(size);
        size = rest.length;
      } else if (size > 1) size = Math.ceil(size / 2);
      else rest = rest.slice(1);
      size = Math.min(size, rest.length);
    }
    return applyEdits(base, kept);
  };

  let current = program;
  const seen = new Set<string>();
  for (let before = ""; before !== printProgram(current, "source"); ) {
    before = printProgram(current, "source");
    for (const pass of PASSES) {
      // An edit that failed fails again after another edit as a rule, so a pass goes on where
      // it was. The outer loop tries the earlier edits again.
      for (let skip = 0; performance.now() < end; ) {
        const edits = take(pass(current), skip, STEP);
        if (edits.length === 0) break;
        const found = await successes(current, edits, seen);
        if (found.length > 0) current = await together(current, found);
        skip += edits.length - found.length;
      }
    }
  }
  return current;
}

function take<T>(items: Iterable<T>, skip: number, count: number): T[] {
  return [...items].slice(skip, skip + count);
}
