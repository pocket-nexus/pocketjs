// A suite of headless programs in the conformance format, lowered and run. What the HIR
// does is compared with what the source does on a JavaScript engine.
import { monomorphise } from "../../../../microts/compiler/analysis/instantiate.ts";
import { verifyHir } from "../../../../microts/compiler/hir/verify.ts";
import { renderDiagnostic } from "../../../../microts/compiler/support/diag.ts";
import { discoverSuite, type HeadlessCase } from "../../../../microts/compiler/testing/cases.ts";
import { guestRunner } from "../../../../microts/compiler/testing/guest.ts";
import { comparableText, type Observation } from "../../../../microts/compiler/testing/observation.ts";
import type { CaseOutcome } from "../../../../microts/compiler/testing/runner.ts";
import { observe } from "./evaluate.ts";
import { codes, type Corpus, type Lowered, openCorpus } from "./kit.ts";

export interface LoweredSuite {
  /** Each case with what the frontend made of it, in order of the names. */
  readonly cases: readonly { readonly test: HeadlessCase; readonly lowered: Lowered }[];
  /** Case directories that are no case, and programs that crash the lowering or fail the verifier. */
  readonly problems: readonly string[];
}

export function lowerSuite(directory: string): LoweredSuite {
  const suite = discoverSuite(directory);
  const corpus: Corpus = openCorpus(directory);
  const problems = suite.problems.map(({ name, message }) => `${name}: ${message}`);
  const cases = suite.cases.flatMap((test) => {
    if (test.kind !== "headless") return [];
    try {
      return [{ test, lowered: corpus.lower(test.entry) }];
    } catch (error) {
      problems.push(`${test.name}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  });
  return { cases, problems };
}

/** Every error of the frontend, as `name: code line: text`. */
export function errorsOf({ cases }: LoweredSuite): readonly string[] {
  return cases.flatMap(({ test, lowered }) => codes({ ...lowered, diagnostics: lowered.diagnostics.filter(({ severity }) => severity === "error") }).map((text) => `${test.name}: ${text}`));
}

/** What the analysis that makes the instances of generic functions says of a program without errors. */
export function instantiate({ program, types, session }: Lowered): { readonly program: Lowered["program"]; readonly problems: readonly string[] } {
  const before = session.diagnostics.count;
  const made = monomorphise(program, types, session.diagnostics).program;
  const reported = session.diagnostics.all().slice(before).map((diagnostic) => renderDiagnostic(diagnostic, session.sources));
  const issues = reported.length > 0 ? [] : verifyHir(made, types).map(({ rule, message, span }) => `${session.sources.format(span)} [${rule}] ${message}`);
  return { program: made, problems: [...reported, ...issues] };
}

/** The differences between the HIR of each accepted case and its source. */
export async function compareWithGuest({ cases }: LoweredSuite): Promise<readonly string[]> {
  const accepted = cases.filter(({ lowered }) => lowered.diagnostics.every(({ severity }) => severity !== "error"));
  const outcomes = await guestRunner().run(accepted.map(({ test }) => test));
  return accepted.flatMap(({ test, lowered }) => {
    const { program, problems } = instantiate(lowered);
    const different = problems.length > 0 ? problems.slice(0, 1) : difference(test, { ...lowered, program }, outcomes.get(test.name));
    return different.map((text) => `${test.name}: ${text}`);
  });
}

function difference(test: HeadlessCase, { program, types }: Lowered, guest: CaseOutcome | undefined): readonly string[] {
  if (guest?.kind !== "observed") return [`the guest did not run: ${guest?.kind === "failed" ? guest.message : "no result"}`];
  const exempt = new Set(test.functions.flatMap(({ name, marker }) => (marker === undefined ? [] : [name])));
  const names = test.functions.flatMap(({ name, marker }) => (marker?.kind === "native-only" ? [] : [name]));
  const lines = (all: readonly Observation[]): readonly string[] => all.filter(({ fn }) => !exempt.has(fn)).map(comparableText);
  const expected = lines(guest.observations);
  try {
    const seen = lines(observe(program, types, test, names));
    const at = Array.from({ length: Math.max(seen.length, expected.length) }, (_, i) => i).find((i) => seen[i] !== expected[i]);
    return at === undefined ? [] : [`the HIR gives \`${seen[at]}\` and the source \`${expected[at]}\``];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}
