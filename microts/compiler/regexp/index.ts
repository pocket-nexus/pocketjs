// Regular expressions at compile time. A frontend calls `admitPattern`; the analyses and both
// generators read the matcher, its facts and the form.

export { type AdmittedPattern, type Admission, admitPattern, cutIssue, halfIssues, type MatchPiece, type PatternPiece } from "./admit.ts";
export { type Ambiguity, findAmbiguity } from "./ambiguity.ts";
export {
  type BlockReason, type Decision, type DirectCost, type DirectPlan, type FlatItem, flatItems, optionalArms, planDirect,
} from "./direct.ts";
export { type Edge, startSet } from "./edges.ts";
export { factsOf, type GroupFact, halfClasses, isAnchored, type NameFact, type PatternFacts } from "./facts.ts";
export { type PatternFlags, parseFlags } from "./flags.ts";
export { ambiguityIssue, chooseForm, DEFAULT_MAX_RETRIES, type DirectForm, type FormOptions, type FormResult, type TableForm } from "./form.ts";
export { type PatternIssue, reportIssues } from "./issues.ts";
export type { Matcher, RepeatMatcher, ResolvedPattern, SetMatcher } from "./matcher.ts";
export { type OwnedMatch, type PatternEntry, type PatternReport, printRegExpReport, type RegExpReport, type ReportOptions, reportRegExps } from "./report.ts";
export { type Feature, FEATURES, type PatternTable } from "./table.ts";
export { UnicodeTables } from "./unicode.ts";
export { type ByteTest, byteTest, byteWidth, charAfter, charBefore, pointStart } from "./utf8.ts";
export { type MatchReads, missingGlobal, needsOf, type RegExpNeeds, type RegExpUse } from "./uses.ts";
