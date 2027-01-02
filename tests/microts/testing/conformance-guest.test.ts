import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { discoverSuite, loadCase } from "../../../microts/compiler/testing/cases.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { formatObservation } from "../../../microts/compiler/testing/observation.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";
import { CORE_SUITE, temporarySuite } from "./conformance-fixtures.ts";

const TIMEOUT = 60_000;

const suite = temporarySuite({
  "throws/main.ts": `
    export let steps = 0;
    export const probes = ["steps"];
    export function case_error() { steps = 1; console.log("before"); throw new RangeError("out of range"); }
    export function case_value() { steps = 2; throw "text"; }
    export function case_next() { return steps; }
  `,
  "init-throws/main.ts": `
    console.log("start");
    const fail = (): number => { throw new Error("no state"); };
    export const state = fail();
    export function case_a() { return state; }
  `,
  "console/main.ts": `
    import { shout } from "./helper.ts";
    console.info("not an observation");
    export function case_log() {
      console.warn("warning"); console.error("error"); console.debug("debug");
      console.log(); console.log(-0, 1.50, undefined, [1, 2], "%s", shout("x"));
    }
  `,
  "console/helper.ts": "export const shout = (s: string): string => s.toUpperCase();",
  "reactive/main.ts": `
    import { createEffect, createRoot, createSignal } from "solid-js";
    const seen: number[] = [];
    export function case_effect() {
      createRoot(() => { const [n, set] = createSignal(1); createEffect(() => { seen.push(n()); }); set(2); });
      return seen;
    }
  `,
  "store/main.ts": `
    import { createStore } from "solid-js/store";
    export function case_store() {
      const [state, set] = createStore({ n: 1, list: [{ x: 1 }] });
      set("list", 0, "x", 2);
      return state;
    }
  `,
  "nested/main.ts": `
    let calls = 0;
    export function case_outer() { console.log("outer"); return case_inner(); }
    export function case_inner() { console.log("inner"); return ++calls; }
    export function case_late() {
      Promise.resolve().then(() => console.log("microtask"));
      setTimeout(() => console.log("timer"), 0);
      return calls;
    }
    export function case_last() { return calls; }
  `,
  "state-a/main.ts": 'import { bump } from "../shared.ts";\nexport function case_a() { Object.assign(globalThis, { leaked: 1 }); return bump(); }',
  "state-b/main.ts": 'import { bump } from "../shared.ts";\nexport function case_b() { return [bump(), "leaked" in globalThis]; }',
  "shared.ts": "let n = 0;\nexport const bump = (): number => ++n;",
  "link/main.ts": 'import { absent } from "./helper.ts";\nexport function case_a() { return absent; }',
  "link/helper.ts": "export const present = 1;",
  "flood/main.ts": "export function case_a() { return 1; }\nexport function case_flood() { for (;;) { try { console.log('x'.repeat(1000)); } catch {} } }",
  "stderr-flood/main.ts": "export function case_a() { for (let i = 0; i < 40; i++) console.error('x'.repeat(1_000_000)); process.exit(3); }",
  "no-text/main.ts": "export function case_a() { return 1; }\nexport function case_bigint() { return [1n]; }",
  "probe/main.ts": 'export const f = () => 1; export const probes = ["f"];\nexport function case_a() { return 1; }',
  "syntax/main.ts": "export function case_a() { return 1 + ; }",
  "missing/main.ts": 'import { a } from "./absent.ts";\nexport function case_a() { return a; }',
  "exit/main.ts": "export function case_a() { process.exit(0); }",
  "native/main.ts": "// @native-only: wraps\nexport function case_a() { return 1; }\n// @differs: f32\nexport function case_b() { return 2; }",
  "view/App.tsx": "export default () => null;",
});

const outcomes = new Map<string, CaseOutcome>();
beforeAll(async () => {
  const { cases } = discoverSuite(suite.directory);
  for (const [name, outcome] of await guestRunner().run(cases)) outcomes.set(name, outcome);
}, TIMEOUT);
afterAll(() => suite.remove());

function lines(outcome: CaseOutcome | undefined): readonly string[] {
  if (outcome?.kind !== "observed") throw new Error(`not observed: ${Bun.inspect(outcome)}`);
  return outcome.observations.map(formatObservation);
}

function failure(name: string): string {
  const outcome = outcomes.get(name);
  if (outcome?.kind !== "failed") throw new Error(`not failed: ${Bun.inspect(outcome)}`);
  return outcome.message;
}

describe("guest runner", () => {
  test("the core seed cases", async () => {
    const cases = ["aggregates", "arithmetic", "logging", "strings"].map((name) => loadCase(join(CORE_SUITE, name)));
    const core = await guestRunner().run(cases);
    expect([...core.keys()]).toEqual(["aggregates", "arithmetic", "logging", "strings"]);
    expect(lines(core.get("logging"))).toEqual([
      'log init "limit 2"',
      'log case_log "step 0 true"',
      'log case_log "step 1 false"',
      "result case_log 2",
      'log case_quotes "a \\"quoted\\"\\nline"',
      "result case_quotes undefined",
    ]);
    expect(lines(core.get("arithmetic"))).toEqual([
      "result case_integers -7",
      "probe case_integers calls 2",
      "result case_division [3,-3,2,-1]",
      "probe case_division calls 2",
      "result case_floats [0.3333333333333333,3,0,1e+21,1e-7]",
      "probe case_floats calls 2",
    ]);
    expect(lines(core.get("aggregates"))).toContain('probe case_push items [{count:2,label:"b",note:"two"},{count:1,label:"a"}]');
    expect(lines(core.get("strings"))).toContain('result case_template "PocketJS has 3 \\"runners\\"\\n"');
  }, TIMEOUT);

  test("an exception is a trap, and the next function runs with the state left behind", () => {
    expect(lines(outcomes.get("throws"))).toEqual([
      'log case_error "before"',
      'trap case_error "out of range"',
      'trap case_value "text"',
      "result case_next 2",
      "probe case_next steps 2",
    ]);
  });

  test("an exception in a module initialiser ends the case", () => {
    expect(lines(outcomes.get("init-throws"))).toEqual(['log init "start"', 'trap init "no state"']);
  });

  test("console.log is the only console method that is observed", () => {
    expect(lines(outcomes.get("console"))).toEqual(['log case_log ""', 'log case_log "0 1.5 undefined 1,2 %s X"', "result case_log undefined"]);
  });

  test("solid-js is the client build", () => {
    // The effect runs when the root body has ended. The server build never runs it.
    expect(lines(outcomes.get("reactive"))).toEqual(["result case_effect [2]"]);
  });

  test("a store is its plain object", () => {
    expect(lines(outcomes.get("store"))).toEqual(["result case_store {list:[{x:2}],n:1}"]);
  });

  test("a log belongs to the function the harness called, and callbacks left behind do not run", () => {
    expect(lines(outcomes.get("nested"))).toEqual([
      'log case_outer "outer"',
      'log case_outer "inner"',
      "result case_outer 1",
      'log case_inner "inner"',
      "result case_inner 2",
      "result case_late 2",
      "result case_last 2",
    ]);
  });

  test("cases do not share modules or globals", () => {
    expect(lines(outcomes.get("state-a"))).toEqual(["result case_a 1"]);
    expect(lines(outcomes.get("state-b"))).toEqual(["result case_b [1,false]"]);
  });

  test("the output of a case is bounded", () => {
    expect(failure("flood")).toBe("more than 16777216 bytes of observations, in case_flood");
    expect(failure("stderr-flood").length).toBeLessThanOrEqual(16 * 1024 * 1024);
  });

  test("native-only functions are not called", () => {
    expect(lines(outcomes.get("native"))).toEqual(["result case_b 2"]);
  });

  test("invalid cases fail with the reason", () => {
    expect(failure("no-text")).toBe("case_bigint: a bigint has no canonical text (at value[0])");
    expect(outcomes.get("no-text")).toHaveProperty("observations", [{ kind: "result", fn: "case_a", text: "1" }]);
    expect(failure("probe")).toBe("probe f after case_a: a function has no canonical text (at value)");
    expect(failure("missing")).toContain("./absent.ts");
    expect(failure("link")).toContain("absent");
    expect(failure("syntax")).not.toBe("");
    expect(failure("exit")).toBe("the process ended in case_a");
    expect(outcomes.get("view")?.kind).toBe("skipped");
  });

  test("a function that does not end is stopped", async () => {
    const hang = temporarySuite({
      "hang/main.ts": "export function case_a() { return 1; }\nexport function case_hang() { for (;;) {} }",
      "other/main.ts": "export function case_b() { return 2; }",
    });
    try {
      const result = await guestRunner({ timeoutMs: 1500 }).run(discoverSuite(hang.directory).cases);
      expect(result.get("hang")).toEqual({
        kind: "failed",
        message: "no end after 1500 ms, in case_hang",
        observations: [{ kind: "result", fn: "case_a", text: "1" }],
      });
      expect(lines(result.get("other"))).toEqual(["result case_b 2"]);
    } finally {
      hang.remove();
    }
  }, TIMEOUT);
});
