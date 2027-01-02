// Runs the alias analysis on TypeScript sources: frontend, monomorphisation, closure
// analysis, alias analysis.
//
//   const a = analyse(`export function f(): i32 { … }`);
//   expect(a.local("first")).toBe("alias mut");

import { analyzeAliases } from "../../../microts/compiler/analysis/alias.ts";
import type { AliasFacts } from "../../../microts/compiler/analysis/alias-facts.ts";
import type { ClosureFacts } from "../../../microts/compiler/analysis/closure-facts.ts";
import { analyzeClosures } from "../../../microts/compiler/analysis/closures.ts";
import { monomorphise } from "../../../microts/compiler/analysis/instantiate.ts";
import type { HirExpr, HirFnDef, HirProgram } from "../../../microts/compiler/hir/nodes.ts";
import { walkProgram } from "../../../microts/compiler/hir/visit.ts";
import { type Diagnostic, Diagnostics } from "../../../microts/compiler/support/diag.ts";
import type { Span } from "../../../microts/compiler/support/span.ts";
import { type Lowered, lowerSource } from "../frontend/lower/kit.ts";

export interface Aliases {
  readonly program: HirProgram;
  readonly closures: ClosureFacts;
  readonly facts: AliasFacts;
  /** What the alias analysis reported. */
  readonly diagnostics: readonly Diagnostic[];
  readonly lowered: Lowered;
}

/** Null when an earlier stage reports an error. */
export function analyseLowered(lowered: Lowered): Aliases | null {
  if (lowered.diagnostics.some(({ severity }) => severity === "error")) return null;
  const before = new Diagnostics();
  const { program } = monomorphise(lowered.program, lowered.types, before);
  if (before.hasErrors) return null;
  const closures = analyzeClosures(program, lowered.types, before);
  if (before.hasErrors) return null;
  const diagnostics = new Diagnostics();
  const facts = analyzeAliases(program, lowered.types, closures, diagnostics);
  return { program, closures, facts, diagnostics: diagnostics.all(), lowered };
}

/** One module. Names of functions and variables are unique within a source. */
export class Analysis {
  constructor(readonly aliases: Aliases) {}

  /** "owned", "alias", "alias mut", "alias optional" or "alias mut optional". */
  local(name: string): string {
    const found = [...this.aliases.program.locals].filter((local) => local.name === name);
    const texts = new Set(
      found.map(({ id }) => {
        const facts = this.aliases.facts.local(id);
        return facts.kind === "owned" ? "owned" : `alias${facts.written ? " mut" : ""}${facts.optional ? " optional" : ""}`;
      }),
    );
    const [text, ...others] = texts;
    if (text === undefined || others.length > 0) throw new Error(`${found.length} locals with the name ${name}: ${[...texts].join(", ")}`);
    return text;
  }

  /** The modes of the parameters. */
  params(name: string): readonly string[] {
    const fn = this.fn(name);
    return fn.params.map((_, i) => this.aliases.facts.paramMode(fn.id, i));
  }

  /** The modes of the arguments of the calls with exactly this source text. */
  args(text: string): readonly string[] {
    return this.exprs(text).flatMap((expr) => (expr.kind === "call" ? [expr.args.map((_, i) => this.aliases.facts.argMode(expr.id, i)).join(" ")] : []));
  }

  /** `value`, or the place: `param 0.list[].at?`. */
  result(name: string): string {
    const result = this.aliases.facts.result(this.fn(name).id);
    if (result.kind === "value") return "value";
    const root = result.root.kind === "param" ? `param ${result.root.index}` : this.aliases.program.defs.get(result.root.def).name;
    const steps = result.steps.map((step) => (step.kind === "field" ? `.${step.name}` : step.kind === "tupleField" ? `.${step.index}` : step.kind === "elem" ? "[]" : step.kind === "keyed" ? "[key]" : step.kind === "some" ? "!" : `<${step.name}>`));
    return `${root}${steps.join("")}${result.optional ? "?" : ""}`;
  }

  /** Whether a read of an expression with exactly this source text takes the value out of its place. */
  isTaken(text: string): boolean {
    return this.exprs(text).some(({ id }) => this.aliases.facts.read(id) === "take");
  }

  /** How each expression with exactly this source text obtains its value. */
  reads(text: string): readonly string[] {
    return [...new Set(this.exprs(text).map(({ id }) => this.aliases.facts.read(id)))].sort();
  }

  /** How the object of each expression with exactly this source text is held while other code runs. */
  holds(text: string): readonly string[] {
    return [...new Set(this.exprs(text).map(({ id }) => this.aliases.facts.hold(id)))].sort();
  }

  capture(lambda: string, variable: string): string {
    const local = [...this.aliases.program.locals].find(({ name }) => name === variable);
    if (local === undefined) throw new Error(`no variable with the name ${variable}`);
    return this.aliases.facts.captureMode(this.fn(lambda).id, local.id);
  }

  writesEnvironment(lambda: string): boolean {
    return this.aliases.facts.writesEnvironment(this.fn(lambda).id);
  }

  /** `MT7030 4: text at the primary span | 3: text at the first label`. */
  get errors(): readonly string[] {
    return this.aliases.diagnostics.map(({ code, primary, labels }) => [`${code} ${this.at(primary)}`, ...labels.slice(0, 1).map(({ span }) => this.at(span))].join(" | "));
  }

  get messages(): readonly string[] {
    return this.aliases.diagnostics.map(({ message }) => message);
  }

  get helps(): readonly (string | null)[] {
    return this.aliases.diagnostics.map(({ help }) => help ?? null);
  }

  private at(span: Span): string {
    const { sources } = this.aliases.lowered.session;
    return `${sources.lineColumn(span).line}: ${this.text(span)}`;
  }

  private text({ file, start, end }: Span): string {
    return this.aliases.lowered.session.sources.file(file).text.slice(start, end);
  }

  private fn(name: string): HirFnDef {
    const [found, ...others] = [...this.aliases.program.defs].filter((def) => def.kind === "fn" && def.name === name);
    if (found?.kind !== "fn" || others.length > 0) throw new Error(`${others.length} functions with the name ${name}`);
    return found;
  }

  private exprs(text: string): readonly HirExpr[] {
    const out: HirExpr[] = [];
    walkProgram(this.aliases.program, { enterExpr: (expr) => void (this.text(expr.span) === text && out.push(expr)) });
    if (out.length === 0) throw new Error(`no expression with the text ${text}`);
    return out;
  }
}

export function analyse(source: string): Analysis {
  const lowered = lowerSource(source);
  const aliases = analyseLowered(lowered);
  if (aliases === null) throw new Error("the program is rejected before the alias analysis");
  return new Analysis(aliases);
}
