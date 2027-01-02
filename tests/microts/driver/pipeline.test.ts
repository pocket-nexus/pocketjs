import { expect, test } from "bun:test";
import type { CompileOptions } from "../../../microts/compiler/driver/options.ts";
import { Pipeline, runPipeline, type Stage } from "../../../microts/compiler/driver/pipeline.ts";
import { bug, CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { NO_SPAN } from "../../../microts/compiler/support/span.ts";
import { memorySession, reported } from "./fixtures.ts";

const parse: Stage<string, number> = {
  name: "parse",
  run: (text) => Number(text),
  dumps: { ast: (n) => `ast ${n}`, tokens: (n) => `tokens ${n}` },
};
const double: Stage<number, number> = { name: "double", run: (n) => n * 2, dumps: { hir: (n) => `hir ${n}` } };
const print: Stage<number, string> = { name: "print", run: (n) => `<${n}>` };
const pipeline = Pipeline.of(parse).pipe(double).pipe(print);

const withOptions = (options: Partial<CompileOptions>) => memorySession({ options });

test("stages run in order and are timed", () => {
  let clock = 0;
  const result = runPipeline(pipeline, "21", memorySession(), { now: () => (clock += 5) });
  expect(result.outcome).toEqual({ kind: "complete", output: "<42>" });
  expect(result.timings).toEqual([
    { stage: "parse", milliseconds: 5 },
    { stage: "double", milliseconds: 5 },
    { stage: "print", milliseconds: 5 },
  ]);
  expect(result.dumps.size).toBe(0);
});

test("requested dumps are collected and the others are not printed", () => {
  const result = runPipeline(pipeline, "1", withOptions({ emit: ["hir", "ast"] }));
  expect([...result.dumps]).toEqual([
    ["ast", "ast 1"],
    ["hir", "hir 2"],
  ]);
});

test("stopAfter ends the run after the stage; the last stage completes it", () => {
  const stopped = runPipeline(pipeline, "1", withOptions({ stopAfter: "double", emit: ["hir"] }));
  expect(stopped.outcome).toEqual({ kind: "stopAfter", after: "double", output: 2 });
  expect(stopped.timings.map((t) => t.stage)).toEqual(["parse", "double"]);
  expect(stopped.dumps.get("hir")).toBe("hir 2");
  expect(runPipeline(pipeline, "1", withOptions({ stopAfter: "print" })).outcome.kind).toBe("complete");
});

test("a report is also made when its stage reports an error and has an output", () => {
  const stageOf = (output: number | null): Stage<string, number> => ({
    name: "analyse",
    run(_, session) {
      session.diagnostics.error("MT0003", NO_SPAN, "e");
      return output;
    },
    reports: { facts: (n) => `facts ${n}` },
    dumps: { tree: (n) => `tree ${n}` },
  });
  const made = (output: number | null) => {
    const { outcome, dumps } = runPipeline(Pipeline.of(stageOf(output)), "", withOptions({ emit: ["tree", "facts"] }));
    return [outcome.kind, ...dumps.values()];
  };
  expect(made(3)).toEqual(["errors", "facts 3"]);
  expect(made(null)).toEqual(["errors"]);
  expect(Pipeline.of(stageOf(3)).dumps).toEqual(["facts", "tree"]);
  const asked = runPipeline(Pipeline.of(stageOf(3)), "", withOptions({ emit: ["tree"] }));
  expect(asked.dumps.size).toBe(0);
});

test("a report of the input is made whatever its stage reports", () => {
  const stageOf = (run: Stage<string, number>["run"]): Stage<string, number> => ({
    name: "analyse",
    run,
    inputReports: { given: (text) => `given ${text}` },
    reports: { facts: (n) => `facts ${n}` },
  });
  const failing = stageOf((_, { diagnostics }) => (diagnostics.error("MT0003", NO_SPAN, "e"), null));
  for (const stage of [stageOf(() => 1), failing, stageOf(() => bug("broken"))]) {
    const { dumps } = runPipeline(Pipeline.of(stage), "x", withOptions({ emit: ["given"] }));
    expect([...dumps]).toEqual([["given", "given x"]]);
  }
  expect(runPipeline(Pipeline.of(failing), "x", withOptions({ emit: ["facts"] })).dumps.size).toBe(0);
  expect(Pipeline.of(failing).dumps).toEqual(["given", "facts"]);
});

test("unknown stage and dump names are configuration errors", () => {
  const session = withOptions({ stopAfter: "link", emit: ["lir"] });
  expect(runPipeline(pipeline, "1", session).outcome).toEqual({ kind: "errors" });
  expect(reported(session)).toEqual([
    'MT0004 stopAfter names an unknown stage "link"',
    'MT0004 emit names an unknown dump "lir"',
  ]);
});

test("a dump of a stage behind the last one is a configuration error", () => {
  const session = withOptions({ stopAfter: "parse", emit: ["ast", "hir"] });
  expect(runPipeline(pipeline, "1", session).outcome).toEqual({ kind: "errors" });
  expect(reported(session)).toEqual(['MT0004 the dump "hir" is made in the stage "double", and the run stops after "parse"']);
});

test("a stage that reports an error is the last one; a warning does not stop the run", () => {
  const warn: Stage<number, number> = {
    name: "warn",
    run(n, session) {
      session.diagnostics.warning("MT1010", NO_SPAN, "w");
      return n;
    },
  };
  let verified = false;
  const fail: Stage<number, number> = {
    name: "fail",
    run(n, session) {
      session.diagnostics.error("MT0003", NO_SPAN, "e");
      return n;
    },
    verify: () => void (verified = true),
    dumps: { bad: () => "bad" },
  };
  const session = withOptions({ verify: true, emit: ["bad"] });
  const result = runPipeline(Pipeline.of(parse).pipe(warn).pipe(fail).pipe(print), "1", session);
  expect(result.outcome).toEqual({ kind: "errors", after: "fail" });
  expect(result.timings.map((t) => t.stage)).toEqual(["parse", "warn", "fail"]);
  expect([verified, result.dumps.size]).toEqual([false, 0]);
});

test("a session with errors does not start", () => {
  const session = memorySession();
  session.diagnostics.error("MT0001", NO_SPAN, "bad");
  const result = runPipeline(pipeline, "1", session);
  expect(result.outcome).toEqual({ kind: "errors" });
  expect(result.timings).toEqual([]);
});

test("a CompilerBug becomes MT9000 with the stage, the pass and the node", () => {
  const broken: Stage<number, number> = {
    name: "lower",
    run: () => bug("no such local", { pass: "ownership", detail: "let x" }),
  };
  const session = memorySession();
  const { outcome } = runPipeline(Pipeline.of(parse).pipe(broken), "1", session);
  expect(outcome.kind === "bug" && [outcome.after, outcome.error.message]).toEqual(["lower", "no such local"]);
  const [diagnostic] = session.diagnostics.all();
  expect(diagnostic?.message).toBe("internal compiler error in stage lower: no such local");
  expect(diagnostic?.code).toBe("MT9000");
  expect(diagnostic?.notes).toEqual(["in pass ownership", "let x"]);
});

test("the verifier runs only when asked, and its bug names the stage", () => {
  const checked: Stage<number, number> = {
    name: "check",
    run: (n) => n,
    verify: () => {
      throw new CompilerBug("broken invariant");
    },
  };
  const run = (verify: boolean) => runPipeline(Pipeline.of(parse).pipe(checked), "1", withOptions({ verify })).outcome;
  expect(run(false).kind).toBe("complete");
  const outcome = run(true);
  expect(outcome.kind === "bug" && outcome.error.pass).toBe("check");
});

test("the dump of an output the verifier rejects is kept", () => {
  const broken: Stage<number, number> = { name: "check", run: (n) => n, verify: () => bug("broken"), dumps: { ir: (n) => `ir ${n}` } };
  const result = runPipeline(Pipeline.of(parse).pipe(broken), "1", withOptions({ verify: true, emit: ["ir"] }));
  expect([result.outcome.kind, result.dumps.get("ir")]).toEqual(["bug", "ir 1"]);
});

test("a stage without an output has reported an error", () => {
  const none = (report: boolean): Stage<number, number> => ({
    name: "none",
    run(_, session) {
      if (report) session.diagnostics.error("MT0003", NO_SPAN, "e");
      return null;
    },
  });
  const outcome = (report: boolean) => runPipeline(Pipeline.of(parse).pipe(none(report)), "1", memorySession()).outcome;
  expect(outcome(true)).toEqual({ kind: "errors", after: "none" });
  expect(outcome(false)).toMatchObject({ kind: "bug", after: "none" });
});

test("other exceptions propagate", () => {
  const session = memorySession();
  const crash: Stage<number, number> = {
    name: "crash",
    run: () => {
      throw new TypeError("disk");
    },
  };
  expect(() => runPipeline(Pipeline.of(parse).pipe(crash), "1", session)).toThrow(TypeError);
  expect(session.diagnostics.count).toBe(0);
});

test("a repeated stage name is a compiler bug", () => {
  expect(() => Pipeline.of(double).pipe(double)).toThrow(CompilerBug);
});
