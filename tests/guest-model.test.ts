// A guest runs a model's TypeScript as written; its async functions are
// tasks the frame loop resumes (framework/compiler/task-transform.ts).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { jsxPlugin } from "../framework/compiler/jsx-plugin.ts";
import { transformModelTasks } from "../framework/compiler/task-transform.ts";
import { registerModelFixture } from "./app-fixtures.ts";

const base = resolve(".pocket-build/validation/guest-model", String(process.pid));
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function load(name: string, model: string, framework: "solid" | "vue-vapor" = "solid") {
  const directory = resolve(base, name);
  mkdirSync(directory, { recursive: true });
  registerModelFixture(directory, { framework, entry: "main.ts" });
  writeFileSync(resolve(directory, "app.ts"), model);
  writeFileSync(resolve(directory, "main.ts"), `export * from "./app.ts";
${framework === "solid" ? 'export { createRoot } from "solid-js";' : 'export { effectScope } from "vue";'}
export { installHost } from ${JSON.stringify(resolve("framework/src/host.ts"))};
export { pollModelAnimations } from ${JSON.stringify(resolve("framework/src/model-animation.ts"))};
export { flushLifecycleHooks } from ${JSON.stringify(resolve(`framework/src/lifecycle-${framework === "solid" ? "solid" : "vue"}-aot.ts`))};
export { cancelRootTasks, liveTasks } from ${JSON.stringify(resolve("framework/src/guest-tasks.ts"))};
export { resumeModelTasks } from ${JSON.stringify(resolve("framework/src/model-tasks.ts"))};`);
  const entry = resolve(directory, "main.ts");
  const result = await Bun.build({ entrypoints: [entry], target: "bun", format: "esm", conditions: ["browser"], plugins: [jsxPlugin(framework, { entry })] });
  expect(result.success, result.logs.join("\n")).toBe(true);
  const output = resolve(directory, "out.mjs");
  await Bun.write(output, result.outputs[0]!);
  const module = await import(output);
  let frame = 0;
  // 16 virtual milliseconds per frame.
  // The model's part of a frame (framework/src/frame.ts).
  return { module, step(count = 1) { while (count--) { frame++; module.pollModelAnimations(); module.resumeModelTasks(frame, frame * 16); module.flushLifecycleHooks(); } } };
}

test("a compiled-model application runs its own arithmetic and arrays in the guest", async () => {
  const { module } = await load("source", `import { createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";
export const [count, setCount] = createSignal<i32>(2147483647);
export const list: i32[] = [1];
export function press(): void { setCount(count() + 1); }
export function same(): i32[] { return list; }`);
  module.press();
  expect(module.count()).toBe(2147483648);
  expect(module.same()).toBe(module.list);
});

test("tasks resume at frame boundaries and return values", async () => {
  // No semicolons: a rewritten await must not continue the line before it.
  const { module, step } = await load("tasks", `import { createSignal } from "solid-js"
import { after, all, any, frames, join, until, type i32 } from "@pocketjs/framework/solid/std"
export const log: string[] = []
export const [open, setOpen] = createSignal(false)
async function double(n: i32): Promise<i32> {
  await frames(1)
  return n * 2
}
export async function run(): Promise<void> {
  log.push("start")
  await frames(2)
  log.push("frames")
  await after(32)
  log.push("after")
  await until(() => open())
  log.push("until")
  log.push("value " + (await double(21)))
  const result = await join(double(4))
  log.push(result.kind === "done" ? "join " + result.value : "cancelled")
  const both = await all([double(5), frames(3)])
  log.push("all " + both[0])
  await any([frames(1), after(10000)])
  log.push("any")
}`);
  module.run();
  expect(module.log).toEqual(["start"]);
  step(); expect(module.log.length).toBe(1);
  step(); expect(module.log.at(-1)).toBe("frames");
  step(); expect(module.log.at(-1)).toBe("frames");
  step(); expect(module.log.at(-1)).toBe("after");
  step(3); expect(module.log.at(-1)).toBe("after");
  module.setOpen(true);
  step(); expect(module.log.at(-1)).toBe("until");
  step(12);
  expect(module.log.slice(4)).toEqual(["value 42", "join 8", "all 10", "any"]);
});

test("a second call restarts a task, cancel stops it and a factory's cleanup cancels its tasks", async () => {
  const { module, step } = await load("cancel", `import { cancel, frames, type i32 } from "@pocketjs/framework/solid/std";
export const log: string[] = [];
export async function tick(name: string): Promise<void> {
  for (let i: i32 = 0; i < 100; i++) { await frames(1); log.push(name); }
}
export function stop(): void { cancel(tick); }
export function createTimer(name: string) {
  async function run(): Promise<void> { for (let i: i32 = 0; i < 100; i++) { await frames(1); log.push(name); } }
  return { run };
}`);
  module.stop();
  module.tick("a"); step();
  module.tick("b"); step(2);
  expect(module.log).toEqual(["a", "b", "b"]);
  module.stop(); step();
  expect(module.log.length).toBe(3);
  const dispose = module.createRoot((end: () => void) => { module.createTimer("x").run(); module.createTimer("y").run(); return end; });
  step();
  expect(module.log.slice(3)).toEqual(["x", "y"]);
  dispose(); module.flushLifecycleHooks(); step(2);
  expect(module.log.length).toBe(5);
});

test("a task animates a node slot and awaits the end of the animation", async () => {
  const { module, step } = await load("animate", `import { animate, createNodeRef, jump } from "@pocketjs/framework/animation";
import { frames } from "@pocketjs/framework/solid/std";
export const log: string[] = [];
export const box = createNodeRef();
export async function run(): Promise<void> {
  jump(box, "width", 10);
  log.push("result " + (await animate(box, "width", 100, { dur: 50 })));
  log.push("result " + (await animate(box, "width", 0)));
}`);
  const calls: unknown[][] = [];
  let completions: [number, number][] = [];
  module.installHost({ ops: {
    setProp: (...args: unknown[]) => { calls.push(["setProp", ...args.slice(0, 1), args[2]]); },
    animate: (...args: unknown[]) => { calls.push(["animate", args[0], args[2], args[3]]); return 7; },
    takeAnimationCompletions: () => { const value = JSON.stringify(completions); completions = []; return value; },
  } });
  module.box({ id: 3, children: [] });
  module.run();
  expect(calls).toEqual([]);
  step(2);
  expect(calls).toEqual([["setProp", 3, 10], ["animate", 3, 100, 50]]);
  expect(module.log).toEqual([]);
  completions = [[7, 0]];
  module.box(null); // the second animation starts without its node
  step();
  expect(module.log).toEqual(["result ended"]);
  step();
  expect(module.log).toEqual(["result ended", "result dropped"]);
});

test("memos and effects of a module follow their signals", async () => {
  const { module } = await load("reactive", `import { createSignal } from "solid-js";
import { createEffect, createMemo, on } from "@pocketjs/framework/solid/reactive";
export const log: string[] = [];
export const [n, setN] = createSignal(1);
export const twice = createMemo(() => n() * 2);
createEffect(on([n], () => { log.push("changed " + n()); }, { defer: true }));
createEffect(() => { log.push("twice " + twice()); });`);
  // Effects run from the mount on.
  expect(module.log).toEqual([]);
  module.flushLifecycleHooks();
  expect(module.log).toEqual(["twice 2"]);
  module.setN(3);
  expect(module.twice()).toBe(6);
  expect(module.log.slice(1).sort()).toEqual(["changed 3", "twice 6"]);
});

test("a Vue model runs its own watchers and tasks", async () => {
  const { module, step } = await load("vue", `import { computed, ref } from "vue";
import { watch, watchEffect } from "@pocketjs/framework/vue-vapor/reactive";
import { frames, type i32 } from "@pocketjs/framework/vue-vapor/std";
export const log: string[] = [];
export const n = ref<i32>(2147483647);
const twice = computed(() => n.value * 2);
watch(n, value => { log.push("watch " + value); });
watchEffect(() => { log.push("effect " + twice.value); });
export async function run(): Promise<void> {
  await frames(2);
  n.value = n.value + 1;
  await frames(1);
  log.push("end");
}
export function createTimer() {
  async function tick(): Promise<void> { for (let i: i32 = 0; i < 100; i++) { await frames(1); log.push("tick"); } }
  return { tick };
}`, "vue-vapor");
  expect(module.log).toEqual([]);
  module.flushLifecycleHooks();
  expect(module.log).toEqual(["effect 4294967294"]);
  module.run();
  step();
  expect(module.log.length).toBe(1);
  step();
  expect(module.log.slice(1).sort()).toEqual(["effect 4294967296", "watch 2147483648"]);
  step();
  expect(module.log.at(-1)).toBe("end");
  const scope = module.effectScope();
  scope.run(() => { module.createTimer().tick(); });
  step();
  expect(module.log.at(-1)).toBe("tick");
  const length = module.log.length;
  scope.stop(); module.flushLifecycleHooks(); step(2);
  expect(module.log.length).toBe(length);
});

test("a module may declare memos and effects above what they read", async () => {
  const { module } = await load("order", `import { createSignal } from "solid-js";
import { createEffect, createMemo, on } from "@pocketjs/framework/solid/reactive";
export const total: number[] = [];
export const twice = createMemo(() => n() * 2);
createEffect(() => { total.push(n() + STEP); });
export const [n, setN] = createSignal(1);
const STEP = 3;`);
  expect(module.twice()).toBe(2);
  module.flushLifecycleHooks();
  module.setN(2);
  expect(module.total).toEqual([4, 5]);
  expect(module.twice()).toBe(4);
});

test("tasks keep the values, parameters and errors of plain async functions", async () => {
  const { module, step } = await load("values", `import { frames } from "@pocketjs/framework/solid/std";
export const log: unknown[] = [];
const shared = new Map([["a", 1]]);
async function value(): Promise<Map<string, number>> {await frames(1); return shared}
async function last(){return await value()}
async function fails(): Promise<void> { await frames(1); throw new Error("late"); }
export async function tick(tick: { n: number }): Promise<void> { await frames(1); log.push(tick.n, arguments.length); }
export async function run(): Promise<void> {
  log.push((await last()) === shared);
  try { await fails(); } catch (error) { log.push((error as Error).message); }
  try { await frames(100); } finally { log.push("finally"); }
}
// Not rewritten: arrow functions await the same values.
export const arrow = async () => { await frames(2); log.push("arrow"); return 5; };
export const other = async () => { log.push(await last() === shared); };`);
  module.tick({ n: 7 }); step();
  expect(module.log.splice(0)).toEqual([7, 1]);
  module.run(); step(8);
  expect(module.log.splice(0)).toEqual([true, "late"]);
  module.run(); // restarts: the cancelled run leaves its try block
  expect(module.log.splice(0)).toEqual(["finally"]);
  module.cancelRootTasks();
  // The engine's jobs run after each frame.
  const frame = async () => { await Bun.sleep(0); step(); await Bun.sleep(0); };
  const result = module.arrow();
  await frame();
  expect(module.log).toEqual([]);
  await frame();
  expect(module.log.splice(0)).toEqual(["arrow"]);
  expect(await result).toBe(5);
  module.other();
  for (let i = 0; i < 5; i++) await frame();
  expect(module.log).toEqual([true]);
});

test("an error no one receives reaches the next frame after the other tasks have run", async () => {
  const { module, step } = await load("errors", `import { cancel, frames } from "@pocketjs/framework/solid/std";
export const log: string[] = [];
export async function early(): Promise<void> { throw new Error("early"); }
export async function parent(): Promise<void> { await bad(); }
export function stopParent(): void { cancel(parent); }
export async function quits(): Promise<void> { await frames(1); cancel(quits); throw new Error("after cancel"); }
export async function bad(): Promise<void> { await frames(1); throw new Error("bad task"); }
export async function good(): Promise<void> { for (let i = 0; i < 9; i++) { await frames(1); log.push("good"); } }
export function press(): void { async function go(): Promise<void> { await frames(1); log.push("go"); } go(); }`);
  module.bad(); module.good();
  step();
  expect(() => step()).toThrow("bad task");
  expect(module.log).toEqual(["good", "good"]);
  step();
  expect(module.log).toEqual(["good", "good", "good"]);
  // A call returns before its error is reported, as a plain async function's does.
  module.early(); module.log.push("after");
  expect(() => step()).toThrow("early");
  // The task that awaited the failing one is gone.
  module.parent(); module.stopParent(); step();
  expect(() => step()).toThrow("bad task");
  module.quits();
  step();
  expect(() => step()).toThrow("after cancel");
  step();
  // A function declared inside another has a task per call, and none of them stays behind.
  module.log.length = 0; module.cancelRootTasks();
  for (let i = 0; i < 50; i++) module.press();
  expect(module.liveTasks()).toBe(50);
  step();
  expect(module.log.length).toBe(50);
  expect(module.liveTasks()).toBe(0);
});

test("a task awaits an animation on a host that reports no completions", async () => {
  const { module, step } = await load("no-completions", `import { animate, createNodeRef } from "@pocketjs/framework/animation";
import { frames } from "@pocketjs/framework/solid/std";
export const log: string[] = [];
export const box = createNodeRef();
export async function run(): Promise<void> { log.push(await animate(box, "width", 100, { dur: 50, delay: 10 })); }`);
  module.installHost({ ops: { animate: () => 3, setProp() {} } });
  module.box({ id: 3, children: [] });
  module.run();
  // It starts in the first frame, at 16 ms, and lasts 60 ms.
  step(4);
  expect(module.log).toEqual([]);
  step();
  expect(module.log).toEqual(["ended"]);
});

test("the guest compiler and runtime import nothing from the MicroTS compiler", () => {
  for (const file of new Bun.Glob("framework/**/*.{ts,tsx}").scanSync({ cwd: resolve(".") })) {
    if (file.includes("node_modules") || file.endsWith(".d.ts")) continue;
    // Type imports count: the guest compiler builds without MicroTS.
    expect(`${file}: ${readFileSync(file, "utf8").match(/(?:from|import)\s*\(?\s*["'][^"']*microts\/compiler[^"']*["']/)?.[0] ?? "none"}`).toBe(`${file}: none`);
  }
});

test("the rewrite is limited to modules that import a frame wait", () => {
  const ordinary = 'export async function load() { return await fetch("x"); }';
  expect(transformModelTasks(ordinary, "/virtual/a.ts", "solid")).toBeUndefined();
  expect(transformModelTasks(`import type { frames } from "@pocketjs/framework/solid/std";${ordinary}`, "/virtual/a.ts", "solid")).toBeUndefined();
  // No space after a brace: the rewrite's insertions and replacements share a position.
  for (const tight of ["export function make() {async function go() { await frames(1); } return go; }", "export async function outer() {await frames(1); async function inner() { await frames(1); } await inner(); }"]) {
    const output = transformModelTasks(`import { frames } from "@pocketjs/framework/solid/std";\n${tight}`, "/virtual/a.ts", "solid")!;
    expect(new Bun.Transpiler({ loader: "ts" }).transformSync(output)).not.toMatch(/\basync\b|\bawait\b/);
  }
  // Forms a generator cannot stand in for stay native.
  const wait = 'import { frames } from "@pocketjs/framework/solid/std";\n';
  for (const native of ["export const run = async () => { await frames(1); };", "export async function* run() { await frames(1); yield 1; }", "export async function run(list) { for await (const x of list) await frames(x); }"])
    expect(transformModelTasks(wait + native, "/virtual/a.ts", "solid")).toBeUndefined();
});
