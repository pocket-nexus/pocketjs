// The diagnostics of the alias analysis: MT7030, MT7031 and MT7032. The primary span is
// the write that is observable through another name, or what takes the place of a binding
// alias away; the first label is where the second name was made.

import { unreachable } from "../support/assert.ts";
import type { DiagCode } from "../support/codes.ts";
import type { DiagnosticLabel, Diagnostics } from "../support/diag.ts";
import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { Violation } from "./alias-check.ts";
import type { Issue, WriteRecord } from "./alias-context.ts";
import { END, type Index, isExact, ORIGIN } from "./alias-index.ts";
import type { Path, Root } from "./alias-paths.ts";
import type { Solution } from "./alias-solve.ts";
import type { Cause } from "./alias-state.ts";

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
      return describeStale(solution, names, write, stale.other, stale.cause);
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

function describeStale(solution: Solution, names: Names, write: WriteRecord, stale: Path, cause: Cause): Report {
  const demotion = cause.local === null ? undefined : solution.demotions.get(cause.local);
  const written = names.of(write.effect === "slot" && write.call?.demand == null ? parent(write.path) : write.path);
  const other = names.of(stale);
  const code: DiagCode = cause.width ? "MT7032" : "MT7030";
  if (demotion !== undefined && cause.local !== null && solution.context.paths.isTemporary(cause.local)) return describeHeld(names, demotion.write, demotion.write.path, cause.span);
  if (demotion !== undefined && cause.local !== null && !cause.width) {
    const name = names.local(cause.local);
    return {
      code,
      primary: demotion.write.span,
      message: `\`${name}\` names part of ${names.of(demotion.write.path)}, which is removed, moved or replaced while \`${name}\` is in use`,
      labels: [{ span: cause.span, message: `\`${name}\` gets its place here` }, ...insideLabel(demotion.write), { span: write.span, message: "the object is written here" }],
      help: `do this after the last use of \`${name}\`, or make \`${name}\` a copy`,
      made: cause.span,
    };
  }
  const labels: DiagnosticLabel[] = [{ span: cause.span, message: origin(cause, other) }];
  if (cause.inside !== null) labels.push({ span: cause.inside, message: "the callee keeps the object here" });
  // The names of a module are not visible at the later call, so the report is at the call that made them.
  const root = write.path.root.kind;
  if (write.call !== null && cause.inside !== null && (root === "global" || root === "cell")) {
    return {
      code,
      primary: cause.span,
      message: `the object that this call keeps is written later, while ${other} is in use`,
      labels: [{ span: cause.inside, message: "the callee keeps the object here" }, { span: write.span, message: "this call writes it" }, ...insideLabel(write)],
      help: COPY_HELP,
      made: cause.span,
    };
  }
  return {
    code,
    primary: write.span,
    message: cause.width ? `${written} is written while the object also has a name of a type with other properties` : `${written} is written while ${other} names the same object`,
    labels: [...labels, ...insideLabel(write)],
    help: cause.width ? "make the function generic (`<T extends …>`), or use the type with all properties for both names" : cause.origin === "filled" ? FILL_HELP : COPY_HELP,
    made: cause.span,
  };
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
        message: `the call writes ${names.of(issue.written)} while the callee also uses ${names.of(issue.other)}, which overlaps it`,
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

function parent({ root, steps, deep }: Path): Path {
  return { root, steps: deep ? steps : steps.slice(0, -1), deep };
}

/** Paths in the notation of the source. */
class Names {
  constructor(private readonly solution: Solution) {}

  local(id: LocalId): string {
    return this.solution.context.program.locals.get(id).name;
  }

  of(path: Path): string {
    const root = this.root(path.root);
    if (root === null) return path.steps.length === 0 ? "a value" : `\`…${this.steps(path)}\``;
    return `\`${root}${this.steps(path)}\``;
  }

  private root(root: Root): string | null {
    const { program, paths } = this.solution.context;
    switch (root.kind) {
      case "local":
      case "cell":
      case "foreign":
        return paths.isTemporary(root.local) || program.locals.get(root.local).origin === "temp" ? null : program.locals.get(root.local).name;
      case "global":
        return program.defs.get(root.def).name;
      case "old":
        return this.root(root.of);
      case "ret":
      case "opaque":
        return null;
      default:
        return unreachable(root, "root");
    }
  }

  private steps({ steps }: Path): string {
    return steps
      .map((step) => {
        switch (step.kind) {
          case "field":
            return `.${step.name}`;
          case "elem":
            return `[${this.index(step.index)}]`;
          case "keyed":
            return `[${this.index(step.key)}]`;
          case "capture":
            return `.${this.solution.context.program.locals.get(step.local).name}`;
          case "length":
            return ".length";
          default:
            return unreachable(step, "step");
        }
      })
      .join("");
  }

  private index(index: Index): string {
    for (const t of index) {
      if (!isExact(t)) continue;
      if (t.base === ORIGIN) return String(t.lo);
      if (t.base === END) continue;
      // Every base but the two constants is the id of an integer variable.
      const local = t.base as LocalId;
      if (this.solution.context.paths.isTemporary(local)) continue;
      const offset = t.lo === 0 ? "" : t.lo > 0 ? ` + ${t.lo}` : ` - ${-t.lo}`;
      return `${this.local(local)}${offset}`;
    }
    return "…";
  }
}

function spanKey({ file, start, end }: Span): string {
  return `${file}:${start}:${end}`;
}

function compareSpans(a: Span, b: Span): number {
  return a.file - b.file || a.start - b.start || a.end - b.end;
}
