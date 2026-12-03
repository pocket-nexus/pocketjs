// Tasks of a guest application: what `await frames(1)` waits for, and the
// frame loop's side of it. The compiler turns the async functions of a model
// module into generators (framework/compiler/task-transform.ts); their waits
// end at a frame boundary. Other async functions await the same values through
// `then` and continue in the engine's job queue after that boundary.
import { virtualFrame, virtualNow } from "./clock.ts";
import type { Join, Wait } from "./model-tasks.ts";

type Outcome = { value?: unknown } | "cancelled" | undefined;
/** Undefined while the wait lasts; throws the error a failed task ended with. */
type Poll = () => Outcome;

let boundary: { frame: number; now: number } | undefined;
const clock = () => boundary ?? { frame: virtualFrame(), now: virtualNow() * 1000 };
/** Virtual milliseconds at the last frame boundary. */
export const taskTime = (): number => clock().now;
const live = new Set<Task>();
export const liveTasks = (): number => live.size;

/** A wait a task awaits. The prototype tells it from an application's object with a `kind`. */
class Awaitable {
  then<A, B>(done?: ((value: any) => A | PromiseLike<A>) | null, failed?: ((error: any) => B | PromiseLike<B>) | null): Promise<A | B> {
    const wait = this;
    return new Task((function* () { return yield wait; })(), false).start().then(done, failed);
  }
}
export const awaitable = <T>(wait: Wait): PromiseLike<T> & Wait => Object.assign(new Awaitable(), wait) as unknown as PromiseLike<T> & Wait;

const thenable = (value: unknown): value is PromiseLike<unknown> => !!value && (typeof value === "object" || typeof value === "function") && typeof (value as PromiseLike<unknown>).then === "function";

function poll(source: unknown): Poll {
  if (source instanceof Task) { source.observed = true; return () => source.outcome(); }
  if (source instanceof Awaitable) {
    const wait = source as unknown as Wait, { frame, now } = clock();
    switch (wait.kind) {
      case "frames": return () => clock().frame >= frame + Math.max(1, wait.count) ? {} : undefined;
      case "after": return () => clock().now >= now + wait.ms ? {} : undefined;
      case "until": return () => wait.predicate() ? { value: wait.value?.() } : undefined;
      case "join": {
        const joined = poll(wait.task);
        return () => {
          const outcome = joined();
          return outcome && { value: (outcome === "cancelled" ? { kind: "cancelled" } : { kind: "done", value: outcome.value }) as Join<unknown> };
        };
      }
      case "all": case "any": {
        const members = (wait.members as unknown[]).map(poll), outcomes: Outcome[] = members.map(() => undefined);
        return () => {
          members.forEach((member, index) => { outcomes[index] ??= member(); });
          if (wait.kind === "any") return outcomes.find(outcome => outcome);
          if (outcomes.includes("cancelled")) return "cancelled";
          return outcomes.every(outcome => outcome) ? { value: outcomes.map(outcome => (outcome as { value?: unknown }).value) } : undefined;
        };
      }
      default: throw new TypeError(`a guest task cannot await ${wait.kind}`);
    }
  }
  let outcome: Outcome, failure: { error: unknown } | undefined;
  (source as PromiseLike<unknown>).then(value => { outcome = { value }; }, error => { failure = { error }; });
  return () => { if (failure) throw failure.error; return outcome; };
}

export class Task implements PromiseLike<any> {
  status: "live" | "done" | "failed" | "cancelled" = "live";
  /** Another task or a promise receives this one's error. */
  observed = false;
  private result: unknown;
  private wait?: Poll;
  /** The body returned the value the task waits for. */
  private returning = false;
  private running = false;
  private listeners: (() => void)[] = [];
  constructor(private body: Generator<unknown, unknown, any>, readonly owned: boolean) {}

  start(): this { live.add(this); this.run(() => this.body.next()); return this; }

  private run(resume: () => IteratorResult<unknown, unknown>): void {
    for (;;) {
      let step: IteratorResult<unknown, unknown>;
      this.running = true;
      try { step = resume(); }
      catch (error) {
        if (this.status !== "live") return;
        this.settle("failed", error);
        if (!this.observed) throw error;
        return;
      } finally { this.running = false; }
      if (this.status !== "live") { this.body.return(undefined); return; }
      const value = step.value;
      if (value instanceof Task || value instanceof Awaitable || thenable(value)) { this.returning = !!step.done; this.wait = poll(value); return; }
      if (step.done) { this.settle("done", value); return; }
      resume = () => this.body.next(value);
    }
  }

  /** What to run at this frame boundary; undefined while the task waits. */
  ready(): (() => void) | undefined {
    let outcome: Outcome;
    try { outcome = this.wait?.(); }
    catch (error) { return () => { if (this.status === "live") this.run(() => this.body.throw(error)); }; }
    if (!outcome) return;
    if (outcome === "cancelled") return () => this.cancel();
    const { value } = outcome;
    return () => {
      if (this.status !== "live") return;
      if (this.returning) this.settle("done", value); else this.run(() => this.body.next(value));
    };
  }

  outcome(): Outcome {
    if (this.status === "failed") throw this.result;
    return this.status === "live" ? undefined : this.status === "cancelled" ? "cancelled" : { value: this.result };
  }

  private settle(status: "done" | "failed" | "cancelled", result?: unknown): void {
    this.status = status; this.result = result; this.wait = undefined;
    live.delete(this);
    const listeners = this.listeners; this.listeners = [];
    for (const listener of listeners) listener();
  }

  /** Runs the body's `finally` blocks. A promise of a cancelled task stays pending. */
  cancel(): void {
    if (this.status !== "live") return;
    this.settle("cancelled");
    if (!this.running) this.body.return(undefined);
  }

  then<A, B>(done?: ((value: any) => A | PromiseLike<A>) | null, failed?: ((error: any) => B | PromiseLike<B>) | null): Promise<A | B> {
    this.observed = true;
    return new Promise<any>((resolve, reject) => {
      const settle = () => { if (this.status === "done") resolve(this.result); else if (this.status === "failed") reject(this.result); };
      if (this.status === "live") this.listeners.push(settle); else settle();
    }).then(done, failed);
  }
}

/** Runs at the start of a frame. Every wait is read before a task runs; a
 *  task's error ends the frame after the others have run. */
export function resumeGuestTasks(frame: number, now: number): void {
  boundary = { frame, now };
  if (!live.size) return;
  const ready = [...live].flatMap(task => task.ready() ?? []);
  let failure: { error: unknown } | undefined;
  for (const run of ready) try { run(); } catch (error) { failure ??= { error }; }
  if (failure) throw failure.error;
}
export function resetGuestTaskClock(): void { boundary = undefined; }
/** The application's unmount cancels the tasks no component owns. */
export function cancelRootTasks(): void { for (const task of [...live]) if (!task.owned) task.cancel(); }

const cancels = new WeakMap<Function, () => void>();
export function cancel(fn: (...args: any[]) => Promise<unknown>): void { cancels.get(fn)?.(); }

/** The async functions declared in one module or function body. A call
 *  restarts the function's task. `own` registers the scope's cleanup with the
 *  current component and reports whether there is one. */
export function taskScope(own: (dispose: () => void) => boolean, functions: readonly Function[]) {
  const tasks: (Task | undefined)[] = [];
  let disposed = false;
  const owned = own(() => { disposed = true; for (const task of tasks) task?.cancel(); });
  functions.forEach((fn, id) => cancels.set(fn, () => tasks[id]?.cancel()));
  return (id: number, self: unknown, args: ArrayLike<unknown>, body: (...args: any[]) => Generator<unknown, unknown, any>): Task => {
    tasks[id]?.cancel();
    const task = tasks[id] = new Task(body.apply(self, args as any), owned);
    task.start();
    if (disposed) task.cancel();
    return task;
  };
}
