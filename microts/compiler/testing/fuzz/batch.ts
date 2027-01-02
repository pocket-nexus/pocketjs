// Compiles many programs as the files of one TypeScript program, which is most of the work
// of a compilation. A file with a type error is a defect of the generator, or a step of the
// shrinker that does not hold, and does not affect the other files.

import { compile } from "../../driver/compile.ts";
import type { ForceSet } from "../../driver/force.ts";
import { Session } from "../../driver/session.ts";
import { nodeSourceHost } from "../../driver/source-host-node.ts";
import { memorySourceHost, type SourceHost } from "../../driver/source-host.ts";
import type { SharedProgram } from "../../driver/stages-front.ts";
import { STAGE_OF_PHASE } from "../../driver/stages-mir.ts";
import { bug } from "../../support/assert.ts";
import type { Diagnostic } from "../../support/diag.ts";
import type { SourceMap } from "../../support/span.ts";
import { createProgram } from "../../syntax/program.ts";
import type { Built } from "./stages.ts";

/**
 * A directory of the test tree, whose tsconfig gives the programs the options of the
 * conformance corpus. Nothing is written there.
 */
const ROOT = new URL("../../../../tests/microts/fuzz/generated", import.meta.url).pathname;
const COMPONENT = `${ROOT}/App.tsx`;
/** Global JSX types of the framework, which std refers to. No import leads to this file. */
const JSX_TYPES = new URL("../../../../framework/src/jsx.d.ts", import.meta.url).pathname;

const disk = nodeSourceHost();

export type Compilation =
  | { readonly kind: "ill-typed"; readonly errors: readonly string[] }
  | { readonly kind: "rejected"; readonly diagnostics: readonly Diagnostic[] }
  /** A stage broke an invariant. */
  | { readonly kind: "crashed"; readonly error: Error }
  | { readonly kind: "accepted"; readonly built: Built };

export class Batch {
  private readonly host: SourceHost;
  private readonly shared: SharedProgram;

  constructor(texts: readonly string[]) {
    // A file without an import or export is a script, and its declarations are visible in every other file.
    const files = new Map(texts.map((source, i) => [pathOf(i), `${source}\nexport {};\n`]));
    this.host = memorySourceHost({ [COMPONENT]: "export {};", ...Object.fromEntries(files) }, { base: disk });
    const session = new Session({ app: { rootDir: ROOT, entry: COMPONENT, framework: "solid" }, host: this.host });
    // The compiler refuses a program with an error in any file. Here a file with an error is not
    // compiled, and no file imports another one.
    this.shared = { session, program: { ...createProgram(session, [...files.keys(), JSX_TYPES]), reportTsDiagnostics: () => false } };
  }

  /** Resolves the spans of the diagnostics. */
  get sources(): SourceMap {
    return this.shared.session.sources;
  }

  /** What TypeScript reports for a program. */
  errorsOf(i: number): readonly string[] {
    const shared = this.shared.program;
    const file = shared.sourceFile(pathOf(i)) ?? bug(`the batch has no program ${i}`);
    const { program } = shared;
    return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map(
      ({ start = 0, messageText }) => `line ${file.getLineAndCharacterOfPosition(start).line + 1}: ${typeof messageText === "string" ? messageText : messageText.messageText}`,
    );
  }

  /** Compiles the program to MIR of the phase "built". `force`: the forms that replace choices of the compiler. */
  compile(i: number, force: ForceSet = new Set()): Compilation {
    const errors = this.errorsOf(i);
    if (errors.length > 0) return { kind: "ill-typed", errors };
    try {
      const { session, products, result: { outcome } } = compile({
        entry: pathOf(i),
        rootDir: ROOT,
        host: this.host,
        shared: this.shared,
        options: { verify: true, force, stopAfter: STAGE_OF_PHASE.built },
      });
      if (outcome.kind === "bug") return { kind: "crashed", error: outcome.error };
      const { mir, types, omitted } = products;
      if (mir === undefined || types === undefined || omitted === undefined) return { kind: "rejected", diagnostics: session.diagnostics.all() };
      return { kind: "accepted", built: { unit: { ...products, mir, types, omitted }, session } };
    } catch (error) {
      return { kind: "crashed", error: error instanceof Error ? error : new Error(String(error)) };
    }
  }
}

const pathOf = (i: number): string => `${ROOT}/p${i}.ts`;
