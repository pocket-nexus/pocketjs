// Judges programs in one child process, so that a compilation that does not end can be
// stopped and the memory of a long run is bounded. There is one child at a time.

import { fileURLToPath } from "node:url";
import type { ForceName, ForceSet } from "../../driver/force.ts";
import { bug } from "../../support/assert.ts";
import type { Job } from "./job.ts";
import { type Activity, isSound, type Stage, type Verdict, withForced } from "./oracle.ts";
import type { Seeded } from "./seeded.ts";

export type Request =
  | { readonly kind: "load"; readonly jobs: readonly Job[]; readonly stage: Stage; readonly seeded: Seeded | null }
  /** `force`: the forms the compiler is forced to. `isEndless`: the run on the guest did not come to its end and is not asked for again. */
  | { readonly kind: "judge"; readonly index: number; readonly force: readonly ForceName[]; readonly isEndless: boolean };
/** One line of the child. It writes "entered" before each activity, so the last one is what it does when it gives no answer. */
export type Response =
  | { readonly kind: "loaded" }
  | { readonly kind: "entered"; readonly activity: Activity }
  | { readonly kind: "judged"; readonly verdict: Verdict };

export interface JudgeOptions {
  readonly stage: Stage;
  /** Time for each activity of one judgement: the run on the guest, or a stage. */
  readonly timeoutMs: number;
  /**
   * Each program without a defect is compiled and judged again for each set. The first
   * difference is its verdict.
   */
  readonly force?: readonly ForceSet[];
  readonly seeded?: Seeded | null;
}

/** How a request ended: with an answer, or during an activity. */
type Ending =
  | { readonly kind: "answer"; readonly response: Exclude<Response, { readonly kind: "entered" }> }
  | { readonly kind: "expired" | "exited"; readonly during: Activity | null; readonly detail: string };

const CHILD = fileURLToPath(new URL("./judge-child.ts", import.meta.url));
/** Batches after which the child is replaced. */
const MOST_BATCHES = 60;
const LOAD_TIMEOUT_MS = 120_000;

interface Child {
  readonly process: Bun.Subprocess<"pipe", "pipe", "inherit">;
  readonly lines: AsyncIterator<string>;
}

export class Judge implements Disposable {
  private child: Child | null = null;
  private batches = 0;

  constructor(readonly options: JudgeOptions) {}

  /**
   * The verdicts in the order of the jobs. The caller may stop early. `shorterMs` and `sets`
   * replace the time and the sets of the options. With a time of its own the caller looks for
   * programs that are likely to hang, and no such answer is asked for twice.
   */
  async *run(jobs: readonly Job[], shorterMs?: number, sets = this.options.force ?? []): AsyncGenerator<Verdict> {
    const timeoutMs = shorterMs ?? this.options.timeoutMs;
    const isConfirmed = shorterMs === undefined;
    const { stage } = this.options;
    if (this.batches++ >= MOST_BATCHES) this.stop();
    // The child has the jobs from `first` on. After a job without an answer a new child gets the rest.
    let first: number | null = null;
    const ask = async (index: number, force: readonly ForceName[], isEndless: boolean): Promise<Ending> => {
      if (first === null) {
        const loaded = await this.request({ kind: "load", jobs: jobs.slice(index), stage, seeded: this.options.seeded ?? null }, LOAD_TIMEOUT_MS);
        if (loaded.kind !== "answer") throw new Error(`the judging process did not load its programs: ${loaded.detail}`);
        first = index;
      }
      const ending = await this.request({ kind: "judge", index: index - first, force, isEndless }, timeoutMs);
      if (ending.kind === "answer") return ending;
      first = null;
      // A run on the guest that takes too long, or that ends the process for its memory. The
      // compiler is asked without it.
      return ending.during === "guest" ? ask(index, force, true) : ending;
    };
    const answer = async (index: number, force: readonly ForceName[]): Promise<Verdict> => {
      let ending = await ask(index, force, false);
      // A process can end or stall for a cause of its own, such as its memory
      // or an error of the engine, so a program without an answer gets a second process.
      if (isConfirmed && ending.kind !== "answer") ending = await ask(index, force, false);
      if (ending.kind === "answer") return ending.response.kind === "judged" ? ending.response.verdict : bug("the judging process answers another request");
      const { kind, during, detail } = ending;
      const at = during === null || during === "guest" ? "built" : during;
      return { kind: "defect", class: kind === "expired" ? "hang" : "crash", stage: at, detail };
    };
    for (const index of jobs.keys()) {
      let verdict = await answer(index, []);
      for (const force of sets) {
        if (!isSound(verdict)) break;
        verdict = withForced(verdict, await answer(index, [...force]), force);
      }
      yield verdict;
    }
  }

  async all(jobs: readonly Job[], timeoutMs?: number, sets?: readonly ForceSet[]): Promise<readonly Verdict[]> {
    const verdicts: Verdict[] = [];
    for await (const verdict of this.run(jobs, timeoutMs, sets)) verdicts.push(verdict);
    return verdicts;
  }

  [Symbol.dispose](): void {
    this.stop();
  }

  private stop(): void {
    this.child?.process.kill("SIGKILL");
    this.child = null;
    this.batches = 0;
  }

  /** `timeoutMs` counts from the request, and again from each activity. A child that does not answer is stopped. */
  private async request(request: Request, timeoutMs: number): Promise<Ending> {
    const { process: child, lines } = (this.child ??= start());
    child.stdin.write(`${JSON.stringify(request)}\n`);
    await child.stdin.flush();
    for (let during: Activity | null = null; ; ) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)));
      const line = await Promise.race([lines.next(), expired]);
      clearTimeout(timer);
      if (line === null) {
        this.stop();
        return { kind: "expired", during, detail: `no answer within ${timeoutMs} ms` };
      }
      if (line.done === true) {
        this.stop();
        await child.exited;
        return { kind: "exited", during, detail: `the compiling process ended with ${child.signalCode === null ? `the code ${child.exitCode}` : `the signal ${child.signalCode}`}` };
      }
      const response: Response = JSON.parse(line.value);
      if (response.kind !== "entered") return { kind: "answer", response };
      during = response.activity;
    }
  }
}

function start(): Child {
  const child = Bun.spawn([process.execPath, CHILD], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  return { process: child, lines: linesOf(child.stdout)[Symbol.asyncIterator]() };
}

async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  const reader = stream.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    const lines = (rest + decoder.decode(chunk.value, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    yield* lines;
  }
}
