// Compiles three programs of the corpus with a configuration. As a script it takes the
// configuration as JSON and prints all dumps as JSON.
import { fileURLToPath } from "node:url";
import type { AppSettings } from "../../../microts/compiler/driver/app-config.ts";
import { DUMPS } from "../../../microts/compiler/driver/compile.ts";
import { type ForceName, forceNames, forceText } from "../../../microts/compiler/driver/force.ts";
import { failureOf, HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";

/** They have modules that import each other, stored closures, and unions with classes and arrays. */
export const PROGRAMS = ["module-cycle", "fn-stored", "union-programs"] as const;
const CORPUS = fileURLToPath(new URL("../conformance/core/", import.meta.url));
const ALL: ReadonlySet<ForceName> = new Set(forceNames());
export const FORCED = forceText(ALL);

/** The text of each dump by program, forced forms and name. */
export function compileAll(app: AppSettings): ReadonlyMap<string, string> {
  const entryOf = (program: string): string => `${CORPUS}${program}/main.ts`;
  const programs = new HeadlessPrograms(CORPUS, PROGRAMS.map(entryOf));
  const texts = new Map<string, string>();
  for (const program of PROGRAMS) {
    for (const force of [new Set<ForceName>(), ALL]) {
      const compilation = programs.compile(entryOf(program), { emit: DUMPS, force }, app);
      const failure = failureOf(compilation);
      if (failure !== null) throw new Error(failure);
      for (const [dump, text] of compilation.result.dumps) texts.set(`${program}${force.size === 0 ? "" : ` --force ${forceText(force)}`} ${dump}`, text);
    }
  }
  return texts;
}

if (import.meta.main) {
  const app: AppSettings = JSON.parse(process.argv[2] ?? "{}");
  process.stdout.write(JSON.stringify([...compileAll(app)]));
}
