// Small HIR programs that together contain every node kind, each as a frontend would
// build it from the source in its comments. Every function builds a new program with its
// own types, so a test may not compare ids across two of them.

import type { Sample } from "./kit.ts";
import { asyncTasks, coreForms, rejected } from "./samples-core.ts";
import { languageForms } from "./samples-language.ts";
import { solidRegions } from "./samples-solid-regions.ts";
import { counter, solidForms, solidList } from "./samples-solid.ts";
import { vueForms } from "./samples-vue-forms.ts";
import { vueCounter, vueTasks } from "./samples-vue.ts";

export type { Sample } from "./kit.ts";
export { asyncTasks, coreForms, counter, languageForms, rejected, solidForms, solidList, solidRegions, vueCounter, vueForms, vueTasks };

/** Programs a frontend can produce without reporting an error. */
export function validSamples(): Sample[] {
  return [coreForms(), languageForms(), asyncTasks(), counter(), solidList(), solidForms(), solidRegions(), vueCounter(), vueTasks(), vueForms()];
}

/** Every sample, including the one with an `error` expression. */
export function allSamples(): Sample[] {
  return [...validSamples(), rejected()];
}
