// Small HIR programs that together contain every node kind. Each function builds a new
// program with its own types, so a test may not compare ids across two of them.

import type { Sample } from "./kit.ts";
import { asyncTasks, coreForms, rejected } from "./samples-core.ts";
import { counter, solidForms, solidList } from "./samples-solid.ts";
import { vueCounter, vueForms } from "./samples-vue.ts";

export type { Sample } from "./kit.ts";
export { asyncTasks, coreForms, counter, rejected, solidForms, solidList, vueCounter, vueForms };

/** Programs a frontend can produce without reporting an error. */
export function validSamples(): Sample[] {
  return [coreForms(), asyncTasks(), counter(), solidList(), solidForms(), vueCounter(), vueForms()];
}

/** Every sample, including the one with an `error` expression. */
export function allSamples(): Sample[] {
  return [...validSamples(), rejected()];
}
