// Compiles the headless entries of a directory with the front half of the compiler. All
// entries are files of one TypeScript program, which is most of the work of a compilation.
// Each entry has a session of its own, so its output does not depend on the other entries.

import { fileURLToPath } from "node:url";
import { resolvePath, toPosix } from "../driver/paths.ts";
import { Session } from "../driver/session.ts";
import { nodeSourceHost } from "../driver/source-host-node.ts";
import { memorySourceHost, type SourceHost } from "../driver/source-host.ts";
import { compileToMir, type FrontOutput } from "../lower/front.ts";
import type { Diagnostic } from "../support/diag.ts";
import type { SourceMap } from "../support/span.ts";
import { createProgram, TS_PROGRAM, type TsProgram } from "../syntax/program.ts";

/** Global JSX types of the framework, which std refers to. No import leads to this file. */
const JSX_TYPES = toPosix(fileURLToPath(new URL("../../../framework/src/jsx.d.ts", import.meta.url)));

export interface HeadlessCompilation {
  /** Null when the program is rejected. */
  readonly output: FrontOutput | null;
  /** What was reported for this entry. An error of TypeScript in any of the files is one of every entry. */
  readonly diagnostics: readonly Diagnostic[];
}

export class HeadlessPrograms {
  /** Resolves the spans of every compilation. */
  readonly sources: SourceMap;
  private readonly root: string;
  private readonly host: SourceHost;
  private readonly shared: Session;
  private readonly program: TsProgram;

  /** `entries` are absolute paths of files below `rootDir`. */
  constructor(rootDir: string, entries: readonly string[], host: SourceHost = nodeSourceHost()) {
    this.root = resolvePath("/", toPosix(rootDir));
    this.host = memorySourceHost({ [this.component]: "export {};" }, { base: host });
    this.shared = this.openSession();
    this.sources = this.shared.sources;
    this.program = createProgram(this.shared, [...entries, JSX_TYPES]);
  }

  /** Throws CompilerBug when a stage breaks an invariant. */
  compile(entry: string): HeadlessCompilation {
    if (this.program.reportTsDiagnostics()) return { output: null, diagnostics: this.shared.diagnostics.all() };
    const session = this.openSession();
    session.provide(TS_PROGRAM, this.program);
    const output = compileToMir(session, this.program, { kind: "headless", file: entry });
    return { output, diagnostics: session.diagnostics.all() };
  }

  /** A session has a component as its entry. A headless program has none, so this file exists in memory only. */
  private get component(): string {
    return `${this.root}/App.tsx`;
  }

  private openSession(): Session {
    return new Session({ app: { rootDir: this.root, entry: this.component, framework: "solid" }, host: this.host, options: { verify: true } });
  }
}
