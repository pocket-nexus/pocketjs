// Every verifier case. The valid program of a case is also an input of the other tests over HIR.

import { flowCases } from "./verify-cases-flow.ts";
import { moduleCases } from "./verify-cases-modules.ts";
import { scopeCases } from "./verify-cases-scope.ts";
import { solidCases } from "./verify-cases-solid.ts";
import { solidViewCases } from "./verify-cases-solid-views.ts";
import { tableCases } from "./verify-cases-tables.ts";
import { typingCases } from "./verify-cases-typing.ts";
import { viewCases } from "./verify-cases-view.ts";
import { vueCases } from "./verify-cases-vue.ts";
import { vueComponentCases } from "./verify-cases-vue-components.ts";
import type { RuleCase } from "./verify-kit.ts";

export const ruleCases: readonly RuleCase[] = [...tableCases, ...moduleCases, ...scopeCases, ...flowCases, ...typingCases, ...viewCases, ...solidCases, ...solidViewCases, ...vueCases, ...vueComponentCases];
