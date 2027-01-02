// The command for long runs of the source-level fuzzer.
//
//   bun microts/compiler/testing/fuzz/main.ts --seed 1 --count 2000
//     [--stage built|owned|native]   the last stage that is compared; default built
//     [--profile balanced|calls|closures|arrays|slots]   default: the seed selects one
//     [--out <directory>]            for the reports of defects and verdicts-<seed>.jsonl
//     [--shrink <n>]                 programs to reduce for each cause; default 3
//     [--budget <ms>]                time to reduce one program; default by the kind of the defect
//     [--skip <class>]...            classes of defects that are counted and not reduced
//     [--timeout <ms>]               time for one program; default 10000
//     [--force <names>]...           also compile each program with these forms forced (../force-args.ts)
//     [--force-random <seed> <count>]   the same with sets of forms drawn at random
//     [--rejected <n>]               also reduce every n-th rejected program, and list the shapes
//   bun microts/compiler/testing/fuzz/main.ts --file program.ts [--stage …] [--force …]   judges one program
//   bun microts/compiler/testing/fuzz/main.ts --print <seed> [--profile …]    prints a program
//
// Programs are judged one after another in one child process. The exit code is 1 when there
// is a defect.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type ForceSet, forceText } from "../../driver/force.ts";
import { takeForceArgs } from "../force-args.ts";
import { Filed, judgeFor, reduce } from "./filed.ts";
import { type Job, jobOf, jobOfSource } from "./job.ts";
import { Judge } from "./judge.ts";
import { NativeJudge } from "./native-batch.ts";
import type { Stage, Verdict } from "./oracle.ts";
import { type Profile, profileNamed } from "./profiles.ts";
import { randomProgram } from "./program.ts";
import { causeOf, isDefect, shapeOf, STAGES } from "./report.ts";
import { printProgram } from "./tree.ts";

const BATCH = 100;
const TIMEOUT_MS = 10_000;

interface Options {
  readonly seed: number;
  readonly count: number;
  readonly stage: Stage;
  readonly profile: Profile | undefined;
  readonly out: string | null;
  readonly shrinks: number;
  readonly budgetMs: number | undefined;
  readonly rejected: number;
  readonly skip: readonly string[];
  readonly timeoutMs: number;
  readonly force: readonly ForceSet[];
}

export async function main(given: readonly string[]): Promise<number> {
  const { sets: force, rest: args } = takeForceArgs(given);
  const { values } = parseArgs({
    args: [...args],
    options: {
      seed: { type: "string", default: "1" },
      count: { type: "string", default: "1000" },
      stage: { type: "string", default: "built" },
      profile: { type: "string" },
      out: { type: "string" },
      shrink: { type: "string", default: "3" },
      budget: { type: "string" },
      rejected: { type: "string", default: "0" },
      skip: { type: "string", multiple: true, default: [] },
      timeout: { type: "string", default: String(TIMEOUT_MS) },
      file: { type: "string" },
      print: { type: "string" },
    },
  });
  const stage = STAGES.find((name) => name === values.stage);
  if (stage === undefined) throw new Error(`no stage "${values.stage}"`);
  const profile = values.profile === undefined ? undefined : profileNamed(values.profile);
  if (values.profile !== undefined && profile === undefined) throw new Error(`no profile "${values.profile}"`);
  if (values.print !== undefined) {
    console.log(printProgram(randomProgram(integer(values.print), profile), "source"));
    return 0;
  }
  if (values.file !== undefined) return judgeFile(values.file, stage, force);
  return fuzz({
    seed: integer(values.seed),
    count: integer(values.count),
    stage,
    profile,
    out: values.out === undefined ? null : resolve(values.out),
    shrinks: integer(values.shrink),
    budgetMs: values.budget === undefined ? undefined : integer(values.budget),
    rejected: integer(values.rejected),
    skip: values.skip,
    timeoutMs: integer(values.timeout),
    force,
  });
}

function integer(text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) throw new Error(`"${text}" is not a count`);
  return value;
}

async function judgeFile(path: string, stage: Stage, force: readonly ForceSet[]): Promise<number> {
  using judge = new Judge({ stage, timeoutMs: TIMEOUT_MS, force });
  const [verdict] = await verdictsOf(judge, [jobOfSource(readFileSync(path, "utf8"))]);
  if (verdict === undefined) throw new Error("the program got no verdict");
  console.log(causeOf(verdict));
  if (verdict.kind === "rejected") console.log(verdict.rendered);
  if (verdict.kind === "ill-typed") console.log(verdict.errors.join("\n"));
  if (isDefect(verdict)) console.log(verdict.detail);
  return isDefect(verdict) ? 1 : 0;
}

async function verdictsOf(judge: Judge, jobs: readonly Job[]): Promise<readonly Verdict[]> {
  return judge.options.stage === "native" ? Array.fromAsync(new NativeJudge(judge).run(jobs)) : judge.all(jobs);
}

async function fuzz(options: Options): Promise<number> {
  const { seed: first, count, stage, profile, out, force, budgetMs } = options;
  using judge = new Judge({ stage, timeoutMs: options.timeoutMs, force });
  const causes = new Map<string, number>();
  const reduced = new Map<string, number>();
  const shapes = new Map<string, Shape>();
  const filed = new Filed(out);
  const list: string[] = [];
  let defects = 0;
  let rejections = 0;
  const started = performance.now();
  if (out !== null) mkdirSync(out, { recursive: true });

  for (let from = first; from < first + count; from += BATCH) {
    const programs = Array.from({ length: Math.min(BATCH, first + count - from) }, (_, i) => randomProgram(from + i, profile));
    const verdicts = await verdictsOf(judge, programs.map(jobOf));
    for (const [i, verdict] of verdicts.entries()) {
      const program = programs[i];
      if (program === undefined) continue;
      const cause = causeOf(verdict);
      causes.set(cause, (causes.get(cause) ?? 0) + 1);
      list.push(`${JSON.stringify({ seed: program.seed, profile: program.profile, cause })}\n`);
      if (isDefect(verdict)) {
        defects++;
        console.log(`seed ${program.seed} (${program.profile}): ${cause}`);
        const known = reduced.get(cause) ?? 0;
        if (known >= options.shrinks || options.skip.includes(verdict.class)) continue;
        reduced.set(cause, known + 1);
        const judging = judgeFor(verdict, judge);
        console.log(await filed.add(program, verdict, await reduce(program, verdict, judging, budgetMs), judging));
      } else if (verdict.kind === "rejected" && options.rejected > 0 && rejections++ % options.rejected === 0) {
        const small = await reduce(program, verdict, judge, budgetMs);
        const source = printProgram(small, "source");
        const shape = `${verdict.code}\n${shapeOf(source)}`;
        const entry = shapes.get(shape);
        if (entry === undefined) {
          const [again] = await judge.all([jobOf(small)]);
          shapes.set(shape, { count: 1, source, rendered: again?.kind === "rejected" ? again.rendered : "" });
        } else entry.count++;
        if (out !== null) writeFileSync(join(out, `rejected-${first}.txt`), shapesText([...shapes.values()]));
      }
    }
    // The whole list each time: a directory that is synchronised during the run can lose what is appended to a file.
    if (out !== null) writeFileSync(join(out, `verdicts-${first}.jsonl`), list.join(""));
  }
  const range = `seeds ${first} to ${first + count - 1}, profile ${profile?.name ?? "by seed"}, stage ${stage}${force.map((set) => `, --force ${forceText(set)}`).join("")}`;
  console.log(`\n${range}: ${defects} defects in ${count} programs, ${Math.round((performance.now() - started) / 1000)} s`);
  for (const [cause, times] of [...causes].sort((a, b) => b[1] - a[1])) console.log(`${String(times).padStart(7)}  ${cause}`);
  if (shapes.size > 0 && out === null) console.log(shapesText([...shapes.values()]));
  return defects > 0 ? 1 : 0;
}

interface Shape {
  count: number;
  readonly source: string;
  readonly rendered: string;
}

function shapesText(shapes: readonly Shape[]): string {
  return shapes.toSorted((a, b) => b.count - a.count).map(({ count, source, rendered }) => `### ${count} ×\n${source}\n${rendered}\n`).join("\n");
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
