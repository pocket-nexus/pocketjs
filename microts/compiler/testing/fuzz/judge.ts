// Judges programs in one child process, so that a compilation that does not end can be
// stopped and the memory of a long run is bounded. There is one child at a time.

import { fileURLToPath } from "node:url";
import type { ForceName, ForceSet } from "../../driver/force.ts";
import type { Job } from "./job.ts";
import { isCompared, type Stage, type Verdict, withForced } from "./oracle.ts";

export type Request =
  | { readonly kind: "load"; readonly jobs: readonly Job[]; readonly stage: Stage }
  /** `force`: the forms the compiler is forced to. */
  | { readonly kind: "judge"; readonly index: number; readonly force: readonly ForceName[] };
export type Response = { readonly kind: "loaded" } | { readonly kind: "judged"; readonly verdict: Verdict };

export interface JudgeOptions {
  readonly stage: Stage;
  /** Time for one compilation of one program and its runs. */
  readonly timeoutMs: number;
  /**
   * Each program without a defect is compiled and judged again for each set. The first
   * difference is its verdict.
   */
  readonly force?: readonly ForceSet[];
}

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

  /** The verdicts in the order of the jobs. The caller may stop early. `timeoutMs` and `sets` replace those of the options. */
  async *run(jobs: readonly Job[], timeoutMs = this.options.timeoutMs, sets = this.options.force ?? []): AsyncGenerator<Verdict> {
    const { stage } = this.options;
    if (this.batches++ >= MOST_BATCHES) this.stop();
    // The child has the jobs from `first` on. After a job without an answer a new child gets the rest.
    let first: number | null = null;
    const answer = async (index: number, force: readonly ForceName[]): Promise<Verdict> => {
      if (first === null) {
        const loaded = await this.request({ kind: "load", jobs: jobs.slice(index), stage }, LOAD_TIMEOUT_MS);
        if (loaded === null) throw new Error("the judging process did not load its programs");
        first = index;
      }
      const response = await this.request({ kind: "judge", index: index - first, force }, timeoutMs);
      if (response?.kind === "judged") return response.verdict;
      first = null;
      return { kind: "defect", class: "hang", stage: "built", detail: `no answer within ${timeoutMs} ms` };
    };
    for (const index of jobs.keys()) {
      let verdict = await answer(index, []);
      for (const force of sets) {
        if (!isCompared(verdict)) break;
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

  /** Null: no answer within the time. The child is then stopped. */
  private async request(request: Request, timeoutMs: number): Promise<Response | null> {
    const { process: child, lines } = (this.child ??= start());
    child.stdin.write(`${JSON.stringify(request)}\n`);
    await child.stdin.flush();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)));
    const line = await Promise.race([lines.next(), expired]);
    clearTimeout(timer);
    if (line === null) {
      this.stop();
      return null;
    }
    if (line.done === true) {
      this.child = null;
      throw new Error(`the judging process ended with the code ${await child.exited}`);
    }
    const response: Response = JSON.parse(line.value);
    return response;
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
