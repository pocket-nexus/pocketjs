// Compiles the headless entries of a directory. All entries are files of one TypeScript
// program, which is most of the work of a compilation. Each entry has a session of its own,
// so its output does not depend on which entries were compiled before it.

import type { AppSettings } from "../driver/app-config.ts";
import { type Compilation, compile } from "../driver/compile.ts";
import type { CompileOptions } from "../driver/options.ts";
import { resolvePath, toPosix } from "../driver/paths.ts";
import { Session } from "../driver/session.ts";
import { nodeSourceHost } from "../driver/source-host-node.ts";
import type { SourceHost } from "../driver/source-host.ts";
import type { SharedProgram } from "../driver/stages-front.ts";
import { bug } from "../support/assert.ts";
import { renderDiagnostic } from "../support/diag.ts";
import type { SourceMap } from "../support/span.ts";
import { createProgram } from "../syntax/program.ts";

export class HeadlessPrograms {
  private readonly host: SourceHost;
  private readonly shared: SharedProgram;

  /** `entries` are absolute paths of files below `rootDir`; there is at least one. */
  constructor(rootDir: string, entries: readonly string[], host: SourceHost = nodeSourceHost()) {
    const [first = bug("a program has an entry")] = entries;
    const session = new Session({ app: { rootDir: resolvePath("/", toPosix(rootDir)), entry: first, entryKind: "headless", framework: "solid" }, host });
    this.host = host;
    this.shared = { session, program: createProgram(session, entries) };
  }

  /** Resolves the spans of every compilation. */
  get sources(): SourceMap {
    return this.shared.session.sources;
  }

  /**
   * Compiles one entry, with the verifiers on. An error of TypeScript in any of the files is
   * one of every entry. Files the program embeds are relative to the directory of the entry.
   */
  compile(entry: string, options: Partial<CompileOptions> = {}, app: AppSettings = {}): Compilation {
    return compile({ entry, host: this.host, app, options: { verify: true, ...options }, shared: this.shared });
  }
}

/** Why a compilation has no result: the stage that stopped it and what was reported. Null when it did not stop early. */
export function failureOf({ session, result: { outcome } }: Compilation): string | null {
  if (outcome.kind === "complete" || outcome.kind === "stopAfter") return null;
  const reported = session.diagnostics.sorted().map((diagnostic) => renderDiagnostic(diagnostic, session.sources));
  return [`the compiler stops in the stage "${outcome.after ?? "configuration"}":`, ...reported].join("\n");
}
