// The result of lowering one type with what has to be said about it, and the diagnostics
// made from that at the places where the type is used.
import type ts from "typescript";
import type { Session } from "../../driver/session.ts";
import type { TyId } from "../../support/ids.ts";
import type { DiagnosticLabel } from "../../support/diag.ts";
import type { TsProgram } from "../../syntax/program.ts";
import type { FieldForm, Problem } from "./types-form.ts";

export interface Entry {
  readonly ty: TyId;
  /** Why this type itself, apart from its parts, has no representation. */
  readonly problem: Problem | null;
  /** Whether this type is `number`. */
  readonly plainNumber: boolean;
  /** Complete once lowering has worked off the nominal declarations it met. */
  readonly parts: readonly Part[];
  /** Whether the type depends on a type parameter of the scope it was lowered in. */
  readonly usesParams: boolean;
}

export interface Part {
  readonly entry: Entry;
  /** Set when the part is the type of a property. */
  readonly field: FieldForm | null;
  /**
   * The node that declares the part. Null: the place where the whole type is used is
   * responsible for it.
   */
  readonly owner: ts.Node | null;
}

interface Finding {
  readonly problem: Problem;
  /** The innermost property whose type has the problem. */
  readonly field: FieldForm | null;
  /** The innermost node of the application that is responsible for the type. */
  readonly owner: ts.Node | null;
}

interface Findings {
  readonly problems: readonly Finding[];
  /** Nodes that declare a plain number inside the type. */
  readonly plainNodes: readonly ts.Node[];
  /** Whether the use of the type declares a plain number. */
  readonly plain: boolean;
}

export class TypeReporter {
  private readonly findings = new Map<Entry, Findings>();
  /** The places that are reported, for each type or declaration with a problem. */
  private readonly reported = new Map<ts.Type | ts.Node, Set<ts.Node>>();
  private readonly plainReported = new Set<ts.Node>();

  constructor(
    private readonly session: Session,
    private readonly program: TsProgram,
    /** Whether the parts of every entry are complete. They are not while the initialiser of a field is lowered for its type. */
    private readonly isComplete: () => boolean,
  ) {}

  /**
   * Reports what is wrong with a type used at `at`. A problem of a property the application
   * declares is reported at the first use of its type; any other problem at each use. A plain
   * `number` that a library declares is not reported: the author cannot change it.
   */
  report(entry: Entry, at: ts.Node, declared: boolean): void {
    const findings = this.findingsOf(entry);
    for (const finding of findings.problems) this.reportProblem(finding, at);
    for (const node of findings.plainNodes) this.reportPlain(node);
    if (declared && findings.plain) this.reportPlain(at);
  }

  /** Whether nothing is wrong with the type and no `number` in it is without a declaration. */
  isDecided(entry: Entry): boolean {
    const { problems, plain } = this.findingsOf(entry);
    return problems.length === 0 && !plain;
  }

  private findingsOf(entry: Entry): Findings {
    let findings = this.findings.get(entry);
    if (findings === undefined) {
      findings = { problems: problemsOf(entry, (node) => this.isInApplication(node)), plainNodes: plainNodesOf(entry), plain: hasPlainNumber(entry) };
      if (this.isComplete()) this.findings.set(entry, findings);
    }
    return findings;
  }

  private reportProblem({ problem, field, owner }: Finding, at: ts.Node): void {
    const subject = problem.declaration ?? problem.type;
    const sites = this.reported.get(subject) ?? new Set();
    this.reported.set(subject, sites);
    const site = problem.declaration ?? owner ?? at;
    if (sites.has(site)) return;
    sites.add(site);
    const labels: DiagnosticLabel[] = [];
    if (field?.declaration != null) {
      labels.push({ span: this.program.spanOf(field.declaration), message: `property \`${field.name}\` has this type` });
    }
    for (const { node, message } of problem.labels ?? []) labels.push({ span: this.program.spanOf(node), message });
    this.session.diagnostics.error(problem.code, this.program.spanOf(at), problem.message, {
      labels,
      ...(problem.help !== undefined ? { help: problem.help } : {}),
    });
  }

  private isInApplication(node: ts.Node): boolean {
    return this.program.isApplicationFile(node.getSourceFile());
  }

  private reportPlain(node: ts.Node): void {
    if (this.plainReported.has(node) || !this.isInApplication(node)) return;
    this.plainReported.add(node);
    const severity = this.session.options.strict ? "error" : "warning";
    this.session.diagnostics.report(severity, "MT1010", this.program.spanOf(node), "`number` is represented as `f64`", {
      help: "write the numeric type, such as `i32` or `f32`; `f64` keeps this representation",
    });
  }
}

/** In the order of the parts, each problem with the first path that leads to it. */
function problemsOf(root: Entry, isInApplication: (node: ts.Node) => boolean): readonly Finding[] {
  const out: Finding[] = [];
  const seen = new Set<Entry>();
  const visit = (entry: Entry, field: FieldForm | null, owner: ts.Node | null): void => {
    if (seen.has(entry)) return;
    seen.add(entry);
    if (entry.problem !== null) out.push({ problem: entry.problem, field, owner });
    for (const part of entry.parts) {
      // Inside a field that a library declares or that takes its type from an argument, the
      // outer node stays responsible.
      const nextOwner = part.owner !== null && isInApplication(part.owner) ? part.owner : owner;
      visit(part.entry, part.field === null || part.field.declaration === null ? field : part.field, nextOwner);
    }
  };
  visit(root, null, null);
  return out;
}

function plainNodesOf(root: Entry): readonly ts.Node[] {
  const out: ts.Node[] = [];
  const seen = new Set<Entry>([root]);
  for (const entry of seen) {
    for (const part of entry.parts) {
      seen.add(part.entry);
      if (part.owner !== null && hasPlainNumber(part.entry)) out.push(part.owner);
    }
  }
  return out;
}

/** Whether `number` occurs in the type outside the parts that have their own owner. */
export function hasPlainNumber(root: Entry): boolean {
  const seen = new Set<Entry>([root]);
  for (const entry of seen) {
    if (entry.plainNumber) return true;
    for (const part of entry.parts) if (part.owner === null) seen.add(part.entry);
  }
  return false;
}
