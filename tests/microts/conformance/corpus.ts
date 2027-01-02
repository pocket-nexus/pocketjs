// What the tests of the core corpus share.
import { fileURLToPath } from "node:url";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { type Suite, discoverSuite, type HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import type { SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import type { Observation } from "../../../microts/compiler/testing/observation.ts";
import type { RunnerName } from "../../../microts/compiler/testing/runner.ts";

export const CORE: Suite = discoverSuite(fileURLToPath(new URL("./core", import.meta.url)));

export const headlessCases: readonly HeadlessCase[] = CORE.cases.filter((testCase): testCase is HeadlessCase => testCase.kind === "headless");

/** The first line of the report of a case that gives what the corpus expects of a runner of the compiler. */
export function expectedStatus({ name, pending }: { readonly name: string; readonly pending?: string }): string {
  return `${pending === undefined ? "passed" : "pending"} ${name}\n`;
}

/**
 * The functions with a marker that gave another value than their marker states: the comparison
 * with the guest leaves them out. A case that did not run is not in the list.
 */
export function wrongMarkedValues(report: SuiteReport, runner: RunnerName): readonly string[] {
  return headlessCases.flatMap(({ name, functions }) => {
    const outcome = report.cases.find((testCase) => testCase.name === name)?.outcomes.get(runner);
    if (outcome?.kind !== "observed") return [];
    return functions.flatMap((fn) => {
      if (fn.marker === undefined) return [];
      const stated = /(?:^|; )native (?:value (.+)|(trap))$/.exec(fn.marker.reason);
      const value = stated?.[1];
      // A text is written with escapes where the canonical form has the character.
      const expected = stated?.[2] ?? (value === undefined ? "nothing" : /^["[]/.test(value) ? canon(JSON.parse(value)) : value);
      const found = outcome.observations.filter((o) => o.fn === fn.name).flatMap(ending);
      return found.length === 1 && found[0] === expected ? [] : [`${name}/${fn.name}: ${found.join(", ")} instead of ${expected}`];
    });
  });
}

/** How a call ended. */
function ending(observation: Observation): readonly string[] {
  if (observation.kind === "trap") return ["trap"];
  return observation.kind === "result" ? [observation.text] : [];
}
