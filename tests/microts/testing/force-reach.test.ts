// What a stage reads of its session holds in every runner: each stage in turn is made to fail
// with a forced form, and each runner that has the stage shows the failure for that form alone.
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { STAGES } from "../../../microts/compiler/driver/compile.ts";
import type { ForceName, ForceSet } from "../../../microts/compiler/driver/force.ts";
import type { Session } from "../../../microts/compiler/driver/session.ts";
import { aliasStage, closuresStage, frontendStage, instantiateStage, lowerStage, programStage } from "../../../microts/compiler/driver/stages-front.ts";
import { emitStage, mirStagesFrom } from "../../../microts/compiler/driver/stages-mir.ts";
import { bug } from "../../../microts/compiler/support/assert.ts";
import { main as conformance } from "../../../microts/compiler/testing/conformance-cli.ts";
import { runSuite } from "../../../microts/compiler/testing/conformance.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { main as fuzz } from "../../../microts/compiler/testing/fuzz/main.ts";
import { judgeNative } from "../../../microts/compiler/testing/fuzz/native-batch.ts";
import { judge, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { causeOf } from "../../../microts/compiler/testing/fuzz/report.ts";
import { interpRunner } from "../../../microts/compiler/testing/interp.ts";
import { nativeCorpusRunner } from "../../../microts/compiler/testing/native-corpus.ts";
import { cargoPath } from "../../../microts/compiler/testing/native.ts";
import type { CaseRunner } from "../../../microts/compiler/testing/runner.ts";
import { acceptedSeed } from "../fuzz/accepted-seed.ts";
import { temporarySuite } from "./conformance-fixtures.ts";

const TREE: ForceSet = new Set<ForceName>(["dyn.tree"]);
const OTHER: ForceSet = new Set<ForceName>(["state.scope"]);
const PASSES = mirStagesFrom("built");
const SOURCE = "export function case_a(): string { return \"a\"; }";

interface Seeded {
  readonly name: string;
  /** Makes the stage fail in a session that forces `dyn.tree`, until the function it returns is called. */
  seed(): () => void;
}

/** What the types of the stages have in common is the session. */
function seeded<I, O>(stage: { readonly name: string; run(input: I, session: Session): O }): Seeded {
  return {
    name: stage.name,
    seed() {
      const run = stage.run.bind(stage);
      const spy = spyOn(stage, "run").mockImplementation((input: I, session: Session) => (session.isForced("dyn.tree") ? bug(`seeded in ${stage.name}`) : run(input, session)));
      return () => spy.mockRestore();
    },
  };
}

const FRONT = [programStage, frontendStage, instantiateStage, closuresStage, aliasStage, lowerStage];
const SEEDED: readonly Seeded[] = [
  seeded(programStage), seeded(frontendStage), seeded(instantiateStage), seeded(closuresStage), seeded(aliasStage), seeded(lowerStage),
  ...PASSES.map((stage) => seeded(stage)),
  seeded(emitStage),
];

const suite = temporarySuite({ "one/main.ts": SOURCE });
/** Where the commands write. */
const output = temporarySuite();
afterAll(() => {
  suite.remove();
  output.remove();
});
let restore = (): void => {};
afterEach(() => restore());

test("the list has every stage of the compiler", () => {
  expect(SEEDED.map(({ name }) => name)).toEqual([...STAGES]);
});

describe("a form that a stage reads", () => {
  for (const [at, stage] of SEEDED.entries()) {
    test(stage.name, async () => {
      restore = stage.seed();
      const message = `seeded in ${stage.name}`;

      const failuresOf = async (runner: CaseRunner): Promise<readonly string[]> => (await runSuite(suite.directory, [runner])).cases.flatMap(({ failures }) => failures);
      const runners = [
        ...(at < FRONT.length ? [interpRunner({ force: TREE })] : []),
        ...(stage.name === emitStage.name ? [] : [interpRunner({ phase: "owned", force: TREE })]),
        nativeCorpusRunner({ force: TREE, suite: "force-reach" }),
      ];
      for (const runner of runners) expect(await failuresOf(runner)).toEqual([expect.stringContaining(message)]);
      expect(await failuresOf(interpRunner({ phase: "owned", force: OTHER }))).toEqual([]);

      // The fuzzer: a program without a defect is judged again with the form.
      const job = jobOfSource(SOURCE);
      const batch = new Batch([SOURCE]);
      expect(judge(batch, 0, job, "owned", OTHER).kind).toBe("equal");
      if (stage.name !== emitStage.name) expect(causeOf(judge(batch, 0, job, "owned", TREE))).toContain(message);
    }, 30_000);
  }
});

describe.skipIf(cargoPath() === undefined)("a form that the emitter reads, in the fuzzer", () => {
  test("the verdict of the forced build is the verdict", async () => {
    restore = seeded(emitStage).seed();
    const equal: Verdict = { kind: "equal", trapped: false };
    const [verdict] = await judgeNative([jobOfSource(SOURCE)], [equal], [OTHER, TREE]);
    expect(verdict).toMatchObject({ kind: "defect", class: "crash", stage: "native", force: "dyn.tree", detail: expect.stringContaining("seeded in emit") });
  }, 60_000);

  test("the command finds it, and files the program with the form", async () => {
    const seed = acceptedSeed();
    restore = seeded(emitStage).seed();
    const out = `${output.directory}/fuzz`;
    const print = spyOn(console, "log").mockImplementation(() => {});
    try {
      // Without time for a step the program is filed as it is.
      const status = await fuzz(["--seed", String(seed), "--count", "1", "--stage", "native", "--force", "dyn.tree", "--budget", "0", "--out", out]);
      const printed = print.mock.calls.flat().join("\n");
      expect(printed).toContain("crash at native --force dyn.tree: CompilerBug: seeded in emit");
      expect(status).toBe(1);
      const report = await Bun.file(`${out}/back-fuzz-crash-1.md`).text();
      expect(report).toContain("--stage native --force dyn.tree\n");
      expect(report).toContain("and not reduced.");
    } finally {
      print.mockRestore();
    }
  }, 60_000);
});

test("the command that writes the MIR of the cases takes the form", async () => {
  restore = seeded(lowerStage).seed();
  const write = spyOn(process.stdout, "write").mockImplementation(() => true);
  const dumped = async (...args: readonly string[]): Promise<boolean> => {
    const out = `${output.directory}/dump-${args.length}`;
    expect(await conformance(["dump", suite.directory, "--phase", "built", "--out", out, ...args])).toBe(0);
    return existsSync(`${out}/one.mir`);
  };
  try {
    expect([await dumped(), await dumped("--force", "dyn.tree")]).toEqual([true, false]);
  } finally {
    write.mockRestore();
  }
}, 30_000);
