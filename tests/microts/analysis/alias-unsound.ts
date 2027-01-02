// The alias analysis with one of its rules changed.
//
// The changed analysis is a copy of its files with a piece of one of them replaced. The
// analysis has no switch for its rules: a switch would be a branch in each rule of the
// compiler that only a test takes, and the rule it guards could not be a condition inside
// an expression or the order of two statements. The copy takes everything that is not part
// of the analysis from the compiler itself, so the programs are lowered once and every
// version analyses the same HIR.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { analyzeAliases } from "../../../microts/compiler/analysis/alias.ts";

export type Analyze = typeof analyzeAliases;

/** Replaces the only occurrence of `from` in a file of the analysis. */
export interface Edit {
  readonly file: string;
  readonly from: string;
  readonly to: string;
}

const SOURCES = join(import.meta.dir, "../../../microts/compiler/analysis");
const IMPORT = 'from "./alias';

/** The files of the analysis as a copy in another directory has to have them. */
export function analysisFiles(): ReadonlyMap<string, string> {
  const names = readdirSync(SOURCES).filter((name) => name === "alias.ts" || name.startsWith("alias-"));
  return new Map(
    names.map((name) => {
      const lines = readFileSync(join(SOURCES, name), "utf8").split("\n");
      const moved = lines.map((line) => (line.includes(' from "..') || (line.includes(' from "./') && !line.includes(IMPORT)) ? line.replace(' from "', ` from "${SOURCES}/`) : line));
      return [name, moved.join("\n")];
    }),
  );
}

/** Writes the analysis with the edits to a new directory and loads it. */
export async function loadAnalysis(directory: string, files: ReadonlyMap<string, string>, edits: readonly Edit[]): Promise<Analyze> {
  const changed = new Map(files);
  for (const { file, from, to } of edits) {
    const text = changed.get(file) ?? "";
    const places = text.split(from).length - 1;
    if (places !== 1) throw new Error(`${file} has ${places} places with the text\n${from}`);
    changed.set(file, text.replace(from, () => to));
  }
  for (const [name, text] of changed) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const loaded: { readonly analyzeAliases: Analyze } = await import(join(directory, "alias.ts"));
  return loaded.analyzeAliases;
}
