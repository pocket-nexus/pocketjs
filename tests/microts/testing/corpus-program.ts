// One TypeScript program over the files of a corpus, built as the compiler builds it.
import { resolve } from "node:path";
import { Session } from "../../../microts/compiler/driver/session.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { createProgram } from "../../../microts/compiler/syntax/program.ts";
import type { TsProgram } from "../../../microts/compiler/syntax/program.ts";
import { JSX_TYPES } from "../syntax/fixtures.ts";

export interface CorpusProgram {
  readonly program: TsProgram;
  /** What TypeScript reports for the configuration and for the files below `directory`. */
  readonly diagnostics: readonly string[];
}

/** `roots` are absolute paths of files below `directory`. */
export function corpusProgram(directory: string, roots: readonly string[]): CorpusProgram {
  const rootDir = resolve(directory);
  // A session needs a component as its entry; a corpus of headless programs has none.
  const entry = `${rootDir}/App.tsx`;
  const session = new Session({
    app: { rootDir, entry, framework: "solid" },
    host: memorySourceHost({ [entry]: "export {};" }, { base: nodeSourceHost() }),
  });
  const program = createProgram(session, [...roots, JSX_TYPES]);
  program.reportTsDiagnostics();
  const diagnostics = session.diagnostics.all().map((d) => `${session.sources.format(d.primary)} ${d.message}`);
  return { program, diagnostics };
}
