// Suites written to a temporary directory. It lies inside the repository, where the
// framework's package name resolves.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../.pocket-build/microts-conformance-tests/", import.meta.url));

export const CORE_SUITE = fileURLToPath(new URL("../conformance/core", import.meta.url));

export interface TemporarySuite {
  readonly directory: string;
  /** Writes `<case>/<file>` with the given text. */
  write(path: string, text: string): void;
  remove(): void;
}

export function temporarySuite(files: Readonly<Record<string, string>> = {}): TemporarySuite {
  mkdirSync(ROOT, { recursive: true });
  const directory = mkdtempSync(join(ROOT, "suite-"));
  const suite: TemporarySuite = {
    directory,
    write(path, text) {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), text);
    },
    remove: () => rmSync(directory, { recursive: true, force: true }),
  };
  for (const [path, text] of Object.entries(files)) suite.write(path, text);
  return suite;
}
