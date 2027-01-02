// Programs for the ownership pass. Each is checked three ways: the text after the pass
// against the expected functions, the exact list of its copies, and what it does before and
// after. native.test.ts compiles the same programs.

import { builtCases } from "./cases-built.ts";
import { callCases } from "./cases-calls.ts";
import { partCases } from "./cases-parts.ts";
import { pathCases } from "./cases-paths.ts";
import { referenceCases } from "./cases-references.ts";
import { sharedCases } from "./cases-shared.ts";
import { valueCases } from "./cases-values.ts";

export interface OwnershipCase {
  readonly name: string;
  /** A program in the phase "repr-selected" whose exported functions take nothing. */
  readonly source: string;
  /** The functions after the pass, without the indentation. */
  readonly after: string;
  /** Every copy after the pass, as "function reason". */
  readonly clones: readonly string[];
}

export const CASES: readonly OwnershipCase[] = [...valueCases, ...callCases, ...sharedCases, ...referenceCases, ...partCases, ...pathCases, ...builtCases];
