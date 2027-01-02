// Helpers of the tests that compare printed HIR with the text in the test.

import { type HirPrintOptions, printDef } from "../../../microts/compiler/hir/print.ts";
import type { Sample } from "./kit.ts";

export function defNamed({ program, types }: Sample, name: string, options?: HirPrintOptions): string {
  const def = [...program.defs].find((d) => d.name === name);
  if (def === undefined) throw new Error(`no definition ${name}`);
  return printDef(program, types, def.id, options);
}

/** The lines between the backticks without the indentation of the test. */
export function text(strings: TemplateStringsArray): string {
  return strings.join("").split("\n").slice(1, -1).map((line) => line.slice(4)).join("\n");
}
