// The diagnostics of the alias analysis: MT7030, MT7031 and MT7032. The primary span is
// the write that is observable through another name, or what takes the place of a binding
// alias away; the first label is where the second name was made.

import { unreachable } from "../support/assert.ts";
import type { DiagCode } from "../support/codes.ts";
import type { DiagnosticLabel, Diagnostics } from "../support/diag.ts";
import type { Span } from "../support/span.ts";
import type { Violation } from "./alias-check.ts";
import type { Issue, Stale, WriteRecord } from "./alias-context.ts";
import { Names } from "./alias-names.ts";
import type { Path } from "./alias-paths.ts";
import type { Solution } from "./alias-solve.ts";
import type { Cause } from "./alias-pairs.ts";

interface Report {
  readonly code: DiagCode;
  readonly primary: Span;
  readonly message: string;
  readonly labels: readonly DiagnosticLabel[];
  readonly help: string;
  /** Where the second name was made: one report is enough for each. */
  readonly made: Span | null;
}

const FILL_HELP = "create one object per position: `Array.from({ length: n }, () => …)`";
const POSITION_HELP = "bind the position to a `const`, and use that to read the element and to replace it: two computed positions are not known to be one";
const COPY_HELP = "write the object before it gets its second name, or give one of the names a copy of its own (`copy` of the standard library)";

export function reportViolations(solution: Solution, diagnostics: Diagnostics): void {
  const names = new Names(solution);
  const reports = solution.functions.flatMap(({ verdict }) => verdict.violations.map((violation) => describe(solution, names, violation)));
  reports.sort((a, b) => compareSpans(a.primary, b.primary));
  const seen = new Set<string>();
  const made = new Set<string>();
  for (const report of reports) {
    const at = spanKey(report.primary);
    const origin = report.made === null ? null : spanKey(report.made);
    if (seen.has(at) || (origin !== null && made.has(origin))) continue;
    seen.add(at);
    if (origin !== null) made.add(origin);
    diagnostics.error(report.code, report.primary, report.message, { labels: report.labels, help: report.help });
  }
}

function describe(solution: Solution, names: Names, violation: Violation): Report {
  switch (violation.kind) {
    case "stale": {
      const { write, stale } = violation;
      return describeStale(solution, names, write, stale);
    }
    case "held":
      return describeHeld(names, violation.write, violation.place, violation.since);
    case "reassigned": {
      const { param, write } = violation;
      const name = names.local(param);
      return {
        code: "MT7030",
        primary: solution.assignments.get(param) ?? write.span,
        message: `\`${name}\` is assigned, and the function writes the object that the caller passed for it`,
        labels: [{ span: write.span, message: `the object \`${name}\` names is written here` }],
        help: `assign the new object to a local of its own; \`${name} ??= …\` supplies a default`,
        made: null,
      };
    }
    case "issue":
      return describeIssue(names, violation.issue);
    default:
      return unreachable(violation, "violation");
  }
}

function describeHeld(names: Names, write: WriteRecord, place: Path, since: Span): Report {
  return {
    code: "MT7030",
    primary: write.span,
    message: write.effect === "move" ? `elements of ${names.of(place)} are removed or moved while one of them, or the array, is in use` : `${names.of(place)} is replaced while it is in use`,
    labels: [{ span: since, message: "it is in use from here on" }, ...insideLabel(write)],
    help: "bind the object to a `const` of its own, or replace it after the use has ended",
    made: since,
  };
}

function describeStale(solution: Solution, names: Names, write: WriteRecord, { other: stale, cause }: Stale): Report {
  const demotion = cause.local === null ? undefined : solution.demotions.get(cause.local);
  const refused = solution.refusedNames.find(({ name }) => cause.origin === "initialised" && spanKey(name.span) === spanKey(cause.span));
  // Both paths lead to the slot that is written, which is a part of the object.
  const isPart = write.effect === "slot" && write.call?.demand == null;
  const written = names.object(isPart ? parent(write.path) : write.path);
  const other = names.object(isPart ? parent(stale) : stale);
  const code: DiagCode = cause.width ? "MT7032" : "MT7030";
  if (demotion !== undefined && cause.local !== null && solution.context.paths.isTemporary(cause.local)) return describeHeld(names, demotion.write, demotion.write.path, cause.span);
  if (demotion !== undefined && cause.local !== null && !cause.width) {
    const name = names.local(cause.local);
    return describeLostPlace(names, name, demotion.write, cause, write, cause.isComputed && demotion.write.effect === "slot" ? POSITION_HELP : `do this after the last use of \`${name}\`, or make \`${name}\` a copy`);
  }
  if (refused !== undefined && !cause.width) {
    const { name } = solution.context.program.defs.get(refused.name.def);
    return describeLostPlace(names, name, refused.write, cause, write, `name the place where it is used, or make \`${name}\` a copy`);
  }
  const labels: DiagnosticLabel[] = [{ span: cause.span, message: origin(cause, other) }];
  if (cause.inside !== null) labels.push({ span: cause.inside, message: "the callee keeps the object here" });
  if (cause.origin === "alternative" && !names.isNamed(write.path)) {
    return {
      code: "MT7031",
      primary: write.span,
      message: "the object that is written here can be one of several",
      labels: [{ span: cause.span, message: `${other} is one of them, and is in use afterwards` }, ...insideLabel(write)],
      help: "write the object in each branch of an `if`",
      made: cause.span,
    };
  }
  const message = (): string => {
    if (cause.width) return `${written} is written while the object also has a name of a type with other properties`;
    // The callee wrote through a name of its own, which the caller does not have.
    if (write.call?.demand != null && written === other) return `the callee writes an object that ${other} names too`;
    // The call that writes the object is the one that gets it under both names.
    return cause.origin === "passed" && write.call !== null && cause.span.file === write.span.file && cause.span.start >= write.span.start && cause.span.end <= write.span.end ? overlap(written, other) : `${written} is written while ${other} names the same object`;
  };
  return {
    code,
    primary: write.span,
    message: message(),
    labels: [...labels, ...insideLabel(write)],
    help: cause.width ? "make the function generic (`<T extends …>`), or use the type with all properties for both names" : cause.origin === "filled" ? FILL_HELP : defaultHelp(names, stale, cause) ?? (cause.isComputed ? POSITION_HELP : COPY_HELP),
    made: cause.span,
  };
}

/** The name could stand for its place but for a write that gives the place another object. */
function describeLostPlace(names: Names, name: string, lost: WriteRecord, cause: Cause, write: WriteRecord, help: string): Report {
  return {
    code: "MT7030",
    primary: lost.span,
    message: `\`${name}\` names part of ${names.of(lost.path)}, which is removed, moved or replaced while \`${name}\` is in use`,
    labels: [{ span: cause.span, message: `\`${name}\` gets its place here` }, ...insideLabel(lost), { span: write.span, message: "the object is written here" }],
    help,
    made: cause.span,
  };
}

/** `const out = into ?? []`: with the default in the parameter itself there is one name. */
function defaultHelp(names: Names, { root, steps }: Path, cause: Cause): string | null {
  if (root.kind !== "local" || cause.origin !== "chosen" || !names.hasDefault(root.local, cause.span)) return null;
  const name = names.local(root.local);
  return `give \`${name}\` its default in place and write through that name: \`${name} ??= …\``;
}

function insideLabel(write: WriteRecord): readonly DiagnosticLabel[] {
  return write.call === null ? [] : [{ span: write.call.inside, message: "the callee writes here" }];
}

function origin({ origin: how, width }: Cause, other: string): string {
  if (width) return "the object gets a name of a type with fewer properties here";
  switch (how) {
    case "initialised":
    case "assigned":
      return "the variable becomes a second name here";
    case "stored":
      return "the object is stored here";
    case "filled":
      return "every position gets this one object here";
    case "captured":
      return "a stored function captures the object here";
    case "passed":
      return "the object is passed here";
    case "copied":
      return `${other} shares its objects from here on`;
    case "returned":
      return "the object is returned here";
    case "alternative":
      return "the object that is returned here can be this one";
    case "chosen":
      return "one of several objects is chosen here";
    default:
      return unreachable(how, "origin");
  }
}

function describeIssue(names: Names, issue: Issue): Report {
  switch (issue.kind) {
    case "chosen":
      return {
        code: "MT7031",
        primary: issue.span,
        message: "the function writes this argument, which can be one of several objects",
        labels: issue.places.slice(0, 1).map(({ other, cause }) => ({ span: cause.span, message: `${names.of(other)} is one of them` })),
        help: "call the function in each branch of an `if`",
        made: null,
      };
    case "overlap":
      return {
        code: "MT7030",
        primary: issue.span,
        message: overlap(names.object(issue.written), names.object(issue.other)),
        labels: [{ span: issue.otherSpan, message: "the second name is passed here" }, { span: issue.inside, message: "the callee writes here" }],
        help: "pass the object once, or pass a copy",
        made: null,
      };
    case "sorting":
      return {
        code: "MT7030",
        primary: issue.span,
        message: `${names.of(issue.array)} is used while it is being sorted`,
        labels: [{ span: issue.sort, message: "the array is sorted here" }],
        help: "use only the two parameters in the comparison, or sort a copy with `toSorted`",
        made: null,
      };
    default:
      return unreachable(issue, "issue");
  }
}

function overlap(written: string, used: string): string {
  return written === used ? `the callee writes ${written} and uses it under another name as well` : `the callee writes ${written} and also uses ${used}, which overlaps it`;
}

function parent({ root, steps, deep }: Path): Path {
  return { root, steps: deep ? steps : steps.slice(0, -1), deep };
}

function spanKey({ file, start, end }: Span): string {
  return `${file}:${start}:${end}`;
}

function compareSpans(a: Span, b: Span): number {
  return a.file - b.file || a.start - b.start || a.end - b.end;
}
