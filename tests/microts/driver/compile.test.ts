import { describe, expect, test } from "bun:test";
import { type Compilation, compile, compileMir, DUMPS, STAGES } from "../../../microts/compiler/driver/compile.ts";
import type { CompileOptions } from "../../../microts/compiler/driver/options.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { VIRTUAL } from "../syntax/fixtures.ts";
import { reported } from "./fixtures.ts";

const base = nodeSourceHost();

/** Compiles `main.ts` of a directory that exists in memory only. */
function compileText(text: string, options: Partial<CompileOptions> = {}): Compilation {
  const entry = `${VIRTUAL}/main.ts`;
  return compile({ entry, host: memorySourceHost({ [entry]: text }, { base }), options: { verify: true, ...options } });
}

const COUNTER = `import type { i32 } from "@pocketjs/framework/solid/std";
export let count: i32 = 0;
export function add(n: i32): i32 {
  count += n;
  return count;
}
`;

test("the stages and the dumps of a headless entry, in order", () => {
  expect(STAGES).toEqual([
    "program", "frontend", "instantiate", "closures", "alias", "lower",
    "lower-tasks", "lower-view", "lower-reactive", "repr", "simplify", "ownership", "simplify-owned", "emit",
  ]);
  expect(DUMPS).toEqual(["config", "hir", "hir-mono", "mir-built", "mir-repr", "mir-owned", "clones", "rust"]);
});

test("a complete run has the products of every stage", () => {
  const { products, result, session } = compileText(COUNTER, { emit: [...DUMPS].reverse() });
  expect(reported(session)).toEqual([]);
  expect(result.outcome.kind).toBe("complete");
  expect(result.timings.map(({ stage }) => stage)).toEqual([...STAGES]);
  expect([...result.dumps.keys()]).toEqual([...DUMPS]);
  expect(Object.keys(products).sort()).toEqual(["alias", "closures", "hir", "mir", "module", "mono", "omitted", "program", "rust", "types"]);
  expect(products.mir?.phase).toBe("owned");
  expect(products.rust).toBe(result.dumps.get("rust"));
});

test("a run stops after any stage and gives what it has", () => {
  const added: Readonly<Record<string, readonly string[]>> = {
    program: ["program"], frontend: ["hir", "types"], instantiate: ["mono"], closures: ["closures"], alias: ["alias"], lower: ["mir", "omitted"], emit: ["module", "rust"],
  };
  const expected: string[] = [];
  for (const stage of STAGES) {
    const { products, result } = compileText(COUNTER, { stopAfter: stage });
    expected.push(...(added[stage] ?? []));
    expect(result.outcome.kind).toBe(stage === "emit" ? "complete" : "stopAfter");
    expect(result.timings.at(-1)?.stage).toBe(stage);
    expect(Object.keys(products).sort()).toEqual([...expected].sort());
  }
}, 60_000);

test("an error of a stage is the end of the run", () => {
  const { products, result, session } = compileText("export const same = (a: string[], b: string[]): boolean => a === b;", { emit: ["hir", "rust"] });
  expect(result.outcome).toEqual({ kind: "errors", after: "frontend" });
  expect(reported(session)).toEqual([expect.stringMatching(/^MT2040 /)]);
  expect([products, result.dumps.size]).toEqual([{}, 0]);
});

test("an entry that is not a module of TypeScript", () => {
  const host = memorySourceHost({ "/app/App.tsx": "export {};" });
  const outcome = (entry: string) => {
    const { session, result } = compile({ entry, host });
    return [result.outcome.kind, ...session.diagnostics.all().map(({ code }) => code)];
  };
  expect(outcome("/app/App.tsx")).toEqual(["errors", "MT0021"]);
  expect(outcome("/app/main.ts")).toEqual(["errors", "MT0002"]);
});

describe("MIR as the input", () => {
  const dumpOf = (dump: string): string => compileText(COUNTER, { emit: [dump] }).result.dumps.get(dump) ?? "";

  test("the run starts behind the phase of the text", () => {
    const stagesOf = (text: string) => compileMir({ text, options: { verify: true } }).result.timings.map(({ stage }) => stage);
    expect(stagesOf(dumpOf("mir-built"))).toEqual(["parse", ...STAGES.slice(STAGES.indexOf("lower-tasks"))]);
    expect(stagesOf(dumpOf("mir-repr"))).toEqual(["parse", "simplify", "ownership", "simplify-owned", "emit"]);
    expect(stagesOf(dumpOf("mir-owned"))).toEqual(["parse", "simplify-owned", "emit"]);
  });

  test("the dump of the phase the text has", () => {
    for (const dump of ["mir-built", "mir-repr", "mir-owned"]) {
      const text = dumpOf(dump);
      expect(compileMir({ text, options: { emit: [dump] } }).result.dumps.get(dump)).toBe(text);
    }
    const { session, result } = compileMir({ text: dumpOf("mir-owned"), options: { emit: ["mir-built"] } });
    expect([result.outcome.kind, ...reported(session)]).toEqual(["errors", 'MT0004 emit names an unknown dump "mir-built"']);
  });

  test("a handwritten program leaves out what is computed", () => {
    const text = `mir phase=repr-selected dialect=solid
cap %host host
export fn greet = @greet
entry init=@init
fn @init() -> unit role=entry {}
fn @greet(_0:name: str) -> unit role=function {
  eval rt host.log(read _0) : unit
}
`;
    const { products, session } = compileMir({ text, options: { verify: true, stopAfter: "ownership" } });
    expect(reported(session)).toEqual([]);
    expect([...(products.mir?.fns ?? [])].map(({ name, caps }) => `${name} ${caps.length}`)).toEqual(["init 0", "greet 1"]);
  });

  test("what is wrong with a text is an error at its position", () => {
    const errorsOf = (text: string) => {
      const { session, result } = compileMir({ text, path: "/work/program.mir" });
      expect(result.outcome).toEqual({ kind: "errors", after: "parse" });
      return session.diagnostics.all().map(({ code, primary, message }) => `${session.sources.format(primary)} ${code} ${message}`);
    };
    const header = "mir phase=owned dialect=solid\nentry init=@init\n";
    expect(errorsOf("fn @f() -> unit role=entry {}\n")).toEqual([expect.stringMatching(/^program\.mir:1:1 MT0005 expected "mir"/)]);
    expect(errorsOf(`${header}fn @init() -> unit role=entry {\n  return _4\n}\n`)).toEqual([expect.stringMatching(/^program\.mir:4:10 MT0005 /)]);
    // The text is readable, and the verifier of MIR or that of the phase "owned" rejects the program.
    expect(errorsOf(`${header}fn @init() -> unit role=entry {\n  return true\n}\n`)[0]).toMatch(/^program\.mir:3:1 MT0005 .+ \[[a-z-]+\]$/);
    const moved = `fn @init() -> unit role=entry {\n  let _0: str = "a"\n  let _1: str = move _0\n  let _2: str = move _0\n}\n`;
    expect(errorsOf(header + moved)).toContainEqual(expect.stringMatching(/^program\.mir:3:1 MT0005 .+ \[owned-/));
  });
});
