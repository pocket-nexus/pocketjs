// The frame loop of the guest runner: each function of a case that uses a framework is one frame.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverSuite } from "../../../microts/compiler/testing/cases.ts";
import type { HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { formatObservation } from "../../../microts/compiler/testing/observation.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";
import { temporarySuite } from "./conformance-fixtures.ts";

const TIMEOUT = 60_000;
const APP = fileURLToPath(new URL("./frame-loop-app.ts", import.meta.url));

const suite = temporarySuite({
  "solid-batch/main.ts": `
    import { createEffect, createMemo, createSignal } from "solid-js";
    import type { i32 } from "@pocketjs/framework/solid/std";
    const [count, setCount] = createSignal<i32>(1);
    const double = createMemo(() => count() * 2);
    export let seen: i32 = 0;
    export const probes = ["seen"];
    createEffect(() => { seen = double(); console.log("effect", double()); });
    console.log("loaded");
    export function case_writes(): i32 { setCount(2); setCount(3); console.log("double", double()); return seen; }
    export function case_idle(): void {}
  `,
  "solid-hooks/main.ts": `
    import { createEffect, createRoot, createSignal } from "solid-js";
    import { onCleanup, onFrame, onMount } from "@pocketjs/framework/solid/lifecycle";
    const [n, set] = createSignal(0);
    createEffect(() => console.log("effect", n()));
    let stop = (): void => {};
    createRoot(() => onFrame(() => console.log("never")));
    export function case_mount() {
      createRoot((dispose) => {
        stop = dispose;
        onFrame(() => console.log("frame"));
        onMount(() => { console.log("mount"); set(n() + 1); set(n() + 1); });
        onCleanup(() => { console.log("cleanup"); set(n() + 1); });
      });
      set(n() + 1);
      return n();
    }
    export function case_frame() { console.log("call"); return n(); }
    export function case_stop() { stop(); return n(); }
    export function case_idle() {}
  `,
  "solid-task/main.ts": `
    import { createEffect, createSignal } from "solid-js";
    import { after, frames } from "@pocketjs/framework/solid/std";
    const [n, set] = createSignal(0);
    createEffect(() => console.log("n", n()));
    async function run(): Promise<void> { set(1); await frames(1); set(2); set(3); await after(34); set(4); }
    export function case_start() { run(); return n(); }
    export function case_idle_1() {}
    export function case_idle_2() {}
    export function case_idle_3() {}
    export function case_idle_4() {}
  `,
  "solid-trap/main.ts": `
    import { createEffect, createSignal } from "solid-js";
    const [n, set] = createSignal(0);
    createEffect(() => { console.log("effect", n()); if (n() === 1) throw new Error("in effect"); });
    export function case_trap_effect() { set(1); return "returned"; }
    export function case_next() { set(2); return n(); }
    export function case_trap_handler() { set(3); throw new Error("in handler"); }
    export function case_lost() { set(4); return n(); }
  `,
  "vue-batch/main.ts": `
    import { computed, ref, watch } from "vue";
    import type { i32 } from "@pocketjs/framework/vue-vapor/std";
    const count = ref<i32>(1);
    const double = computed(() => count.value * 2);
    export let seen: i32 = 0;
    export const probes = ["seen"];
    watch(double, (value, old) => { seen = value; console.log("watch", value, old); });
    count.value = 5;
    console.log("loaded");
    export function case_writes(): i32 { count.value = 2; count.value = 3; console.log("double", double.value); return seen; }
    export function case_idle(): void {}
  `,
  "vue-ticks/main.ts": `
    import { effectScope, nextTick, ref, watch } from "vue";
    import { onFrame, onMounted, onUnmounted } from "@pocketjs/framework/vue-vapor/lifecycle";
    const n = ref(0);
    const scope = effectScope(true);
    watch(n, (v) => console.log("pre", v));
    watch(n, (v) => console.log("post", v), { flush: "post" });
    nextTick(() => console.log("module tick", n.value));
    n.value = 1;
    export function case_tick() {
      nextTick(() => console.log("before the write", n.value));
      n.value = 2;
      nextTick(() => { n.value = 3; nextTick(() => console.log("second tick")); });
      return n.value;
    }
    export function case_mount() {
      scope.run(() => {
        onFrame(() => console.log("frame"));
        onMounted(() => { console.log("mounted"); n.value++; });
        onUnmounted(() => { console.log("unmounted"); n.value++; });
      });
      n.value++;
    }
    export function case_stop() { scope.stop(); }
    export function case_idle() {}
  `,
  "vue-task/main.ts": `
    import { ref, watchEffect } from "vue";
    import { frames } from "@pocketjs/framework/vue-vapor/std";
    const n = ref(0);
    watchEffect(() => console.log("n", n.value));
    async function run(): Promise<void> { n.value = 1; await frames(2); n.value = 2; }
    export function case_start() { run(); }
    export function case_idle_1() {}
    export function case_idle_2() {}
  `,
  "vue-trap/main.ts": `
    import { ref, watch } from "vue";
    const n = ref(0);
    watch(n, (v) => { console.log("watch", v); if (v === 2) throw new Error("in watch"); });
    export function case_trap_handler() { n.value = 1; throw new Error("in handler"); }
    export function case_pending() { return n.value; }
    export function case_watch() { n.value = 2; return n.value; }
  `,
  "vue-reactive/main.ts": `
    import { ref } from "vue";
    const state = ref({ list: [1, { x: 2 }] });
    export function case_proxy() { return state.value; }
  `,
  "helper/main.ts": 'import { count, bump } from "./state.ts";\nexport function case_bump() { bump(); return count(); }',
  "helper/state.ts": `
    import { createEffect, createSignal } from "solid-js";
    export const [count, setCount] = createSignal(0);
    createEffect(() => console.log("count", count()));
    export const bump = (): void => { setCount(count() + 1); setCount(count() + 1); };
  `,
  "init-throws/main.ts": 'import { ref } from "vue";\nconsole.log("start");\nref(0);\nfunction fail(): number { throw new Error("no state"); }\nexport const s = fail();\nexport function case_a() {}',
  "missing/main.ts": 'import { ref } from "vue";\nimport { a } from "./absent.ts";\nexport function case_a() { return ref(a); }',
  "link/main.ts": 'import { ref } from "vue";\nimport { absent } from "./helper.ts";\nexport function case_a() { return ref(absent); }',
  "link/helper.ts": "export const present = 1;",
  "syntax/main.ts": 'import { ref } from "vue";\nexport function case_a() { return ref(1 + ); }',
});

const outcomes = new Map<string, CaseOutcome>();
const cases = new Map<string, HeadlessCase>();
beforeAll(async () => {
  const discovered = discoverSuite(suite.directory);
  expect(discovered.problems).toEqual([]);
  for (const testCase of discovered.cases) if (testCase.kind === "headless") cases.set(testCase.name, testCase);
  for (const [name, outcome] of await guestRunner().run(discovered.cases)) outcomes.set(name, outcome);
}, TIMEOUT);
afterAll(() => suite.remove());

function lines(name: string): readonly string[] {
  const outcome = outcomes.get(name);
  if (outcome?.kind !== "observed") throw new Error(`not observed: ${Bun.inspect(outcome)}`);
  return outcome.observations.map(formatObservation);
}

describe("Solid", () => {
  test("a call is inside the batch, and the effects run before the probes are read", () => {
    expect(lines("solid-batch")).toEqual([
      // Outside a batch and outside a root an effect runs where it is created.
      'log init "effect 2"',
      'log init "loaded"',
      'log case_writes "double 6"',
      'log case_writes "effect 6"',
      "result case_writes 2",
      "probe case_writes seen 6",
      "result case_idle undefined",
      "probe case_idle seen 6",
    ]);
  });

  test("lifecycle hooks run after the effects of the frame, in a batch of their own", () => {
    expect(lines("solid-hooks")).toEqual([
      'log init "effect 0"',
      'log case_mount "effect 1"',
      'log case_mount "mount"',
      'log case_mount "effect 3"',
      "result case_mount 1",
      'log case_frame "frame"',
      'log case_frame "call"',
      "result case_frame 3",
      'log case_stop "frame"',
      'log case_stop "cleanup"',
      'log case_stop "effect 4"',
      // Disposing a root runs its cleanup hooks at once.
      "result case_stop 4",
      "result case_idle undefined",
    ]);
  });

  test("a task resumes in the batch of a later call", () => {
    expect(lines("solid-task").filter((line) => line.startsWith("log"))).toEqual([
      'log init "n 0"',
      'log case_start "n 1"',
      'log case_idle_1 "n 3"',
      // 34 ms are three frames of 1/60 s.
      'log case_idle_4 "n 4"',
    ]);
  });

  test("an exception in an effect is a trap, and one in the call loses the effects it queued", () => {
    expect(lines("solid-trap")).toEqual([
      'log init "effect 0"',
      'log case_trap_effect "effect 1"',
      'trap case_trap_effect "in effect"',
      'log case_next "effect 2"',
      "result case_next 2",
      'trap case_trap_handler "in handler"',
      // The effect is marked as queued for good, so it does not run again.
      "result case_lost 4",
    ]);
  });

  test("the framework is found through a helper module", () => {
    expect(lines("helper")).toEqual(['log init "count 0"', 'log case_bump "count 2"', "result case_bump 2"]);
  });
});

describe("Vue", () => {
  test("the watchers run after the call and before the probes are read", () => {
    expect(lines("vue-batch")).toEqual([
      'log init "loaded"',
      'log init "watch 10 2"',
      'log case_writes "double 6"',
      'log case_writes "watch 6 10"',
      "result case_writes 10",
      "probe case_writes seen 6",
      "result case_idle undefined",
      "probe case_idle seen 6",
    ]);
  });

  test("the flush is part of the frame, and nextTick callbacks run after it", () => {
    expect(lines("vue-ticks")).toEqual([
      'log init "pre 1"',
      'log init "post 1"',
      'log init "module tick 1"',
      'log case_tick "pre 2"',
      'log case_tick "post 2"',
      'log case_tick "before the write 2"',
      'log case_tick "pre 3"',
      'log case_tick "post 3"',
      'log case_tick "second tick"',
      "result case_tick 2",
      'log case_mount "pre 4"',
      'log case_mount "post 4"',
      'log case_mount "mounted"',
      'log case_mount "pre 5"',
      'log case_mount "post 5"',
      "result case_mount undefined",
      'log case_stop "frame"',
      'log case_stop "unmounted"',
      'log case_stop "pre 6"',
      'log case_stop "post 6"',
      "result case_stop undefined",
      "result case_idle undefined",
    ]);
  });

  test("a task resumes before a later call", () => {
    expect(lines("vue-task").filter((line) => line.startsWith("log"))).toEqual(['log init "n 0"', 'log case_start "n 1"', 'log case_idle_2 "n 2"']);
  });

  test("after an exception in the call the next frame flushes; one in a watcher is not a trap", () => {
    expect(lines("vue-trap")).toEqual([
      'trap case_trap_handler "in handler"',
      'log case_pending "watch 1"',
      "result case_pending 1",
      'log case_watch "watch 2"',
      "result case_watch 2",
    ]);
  });

  test("a reactive object is the object it wraps", () => {
    expect(lines("vue-reactive")).toEqual(["result case_proxy {list:[1,{x:2}]}"]);
  });
});

test("an exception in a module initialiser ends the case", () => {
  expect(lines("init-throws")).toEqual(['log init "start"', 'trap init "no state"']);
});

test("a case that does not build fails with the reason", () => {
  const failure = (name: string): string => {
    const outcome = outcomes.get(name);
    if (outcome?.kind !== "failed") throw new Error(`not failed: ${Bun.inspect(outcome)}`);
    return outcome.message;
  };
  expect(failure("missing")).toContain("./absent.ts");
  expect(failure("link")).toContain("absent");
  expect(failure("syntax")).toContain("main.ts");
});

describe("a mounted application gives the same results and logs", () => {
  for (const name of ["solid-batch", "solid-hooks", "solid-task", "helper", "vue-batch", "vue-ticks", "vue-task"]) {
    test(name, async () => {
      const testCase = cases.get(name);
      if (testCase === undefined) throw new Error(`no case ${name}`);
      const framework = testCase.framework === "vue" ? "vue-vapor" : "solid";
      const functions = testCase.functions.map((fn) => fn.name);
      const command = [process.execPath, "--conditions=browser", APP, framework, join(suite.directory, name, "main.ts"), ...functions];
      const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (child.exitCode !== 0) throw new Error(stderr);
      expect(stdout.trimEnd().split("\n")).toEqual(lines(name).filter((line) => !line.startsWith("probe")));
    }, TIMEOUT);
  }
});
