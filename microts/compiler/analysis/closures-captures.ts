// What becomes of a variable that an escaping lambda captures; see `CaptureStorage`.

import type { HirProgram, HirStmt } from "../hir/nodes.ts";
import type { Diagnostics } from "../support/diag.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { CaptureStorage, LambdaCapture, LambdaFacts } from "./closure-facts.ts";
import type { StaticValues } from "./closures-escape.ts";
import { isLambda, namesRunning } from "./closures-names.ts";
import { Activation, collectRuns, ControlFlows, type VariableEvent } from "./closures-regions.ts";
import { isWithin, type NameSite, type ProgramUses } from "./closures-uses.ts";

export interface CaptureResult {
  readonly lambdas: readonly LambdaFacts[];
  readonly promoted: readonly LocalId[];
}

export function resolveCaptures(program: HirProgram, uses: ProgramUses, statics: StaticValues, diags: Diagnostics): CaptureResult {
  return new CaptureResolver(program, uses, statics, diags).run();
}

/** The events of one variable. */
interface VariableEvents {
  readonly uses: VariableEvent[];
  readonly assigns: VariableEvent[];
}

/** A place in the text that gives a captured variable another value. */
interface Write {
  readonly span: Span;
  /** The write is the initialiser of the declaration. */
  readonly initial: boolean;
}

class CaptureResolver {
  private readonly events = new Map<LocalId, VariableEvents>();
  /** The nodes that create a closure of each escaping lambda. */
  private readonly creations = new Map<DefId, VariableEvent[]>();
  private readonly activations = new Map<DefId, Activation>();
  private readonly flows: ControlFlows;
  private readonly runs: ReturnType<typeof collectRuns>;

  constructor(
    private readonly program: HirProgram,
    private readonly uses: ProgramUses,
    private readonly statics: StaticValues,
    private readonly diags: Diagnostics,
  ) {
    this.flows = new ControlFlows(program);
    this.runs = collectRuns(program, uses, statics);
    for (const site of uses.names) this.addName(site);
    for (const { expr, fn, local } of uses.assigns) this.eventsOf(local).assigns.push({ fn, span: expr.span, at: { kind: "expr", expr: expr.id } });
    for (const [local, { stmt, fn }] of uses.inits) this.eventsOf(local).assigns.push(initialisation(local, stmt, fn));
  }

  run(): CaptureResult {
    const storage = new Map<LocalId, CaptureStorage>();
    for (const [local, lambdas] of this.escapingCaptures()) storage.set(local, this.resolve(local, lambdas));

    const lambdas: LambdaFacts[] = [];
    for (const [def, free] of this.statics.captures) {
      const kind = this.statics.kinds.get(def) ?? "static";
      const captures = [...free].map((local): LambdaCapture => ({
        local,
        assigned: this.assignmentsIn(def, local).length > 0,
        storage: kind === "escaping" ? (storage.get(local) ?? "copy") : "variable",
      }));
      lambdas.push({ def, kind, captures });
    }
    return { lambdas, promoted: [...storage].filter(([, how]) => how === "cell").map(([local]) => local) };
  }

  /** The escaping lambdas that capture each variable, both in id order. */
  private escapingCaptures(): readonly (readonly [LocalId, readonly DefId[]])[] {
    const out = new Map<LocalId, DefId[]>();
    for (const [def, free] of this.statics.captures) {
      if (this.statics.kinds.get(def) !== "escaping") continue;
      for (const local of free) {
        const list = out.get(local);
        if (list === undefined) out.set(local, [def]);
        else list.push(def);
      }
    }
    return [...out].sort(([a], [b]) => a - b);
  }

  private resolve(local: LocalId, lambdas: readonly DefId[]): CaptureStorage {
    const { owner } = this.program.locals.get(local);
    const activation = this.activationOf(owner);
    const creations = lambdas.flatMap((lambda) => this.creations.get(lambda) ?? []).filter((event) => activation.contains(event));
    const outside: Write[] = [];
    for (const event of this.eventsOf(local).assigns) {
      if (!activation.contains(event)) continue;
      for (const creation of creations) for (const span of activation.sitesAfter(event, creation, local)) outside.push({ span, initial: event.at.kind === "init" });
    }
    const inside = lambdas.flatMap((lambda) => this.assignmentsIn(lambda, local));
    if (outside.length === 0 && inside.length === 0) return "copy";
    if (outside.length === 0 && this.isOwnState(local, lambdas, activation)) return "own";
    if (this.isSetup(owner) && !this.flows.of(owner).isRecreated(local)) return "cell";
    this.report(local, lambdas, outside.length > 0 ? outside : inside.map(({ span }) => ({ span, initial: false })));
    return "rejected";
  }

  /** One closure is ever created for an instance of the variable, and after that only its own code uses the variable. */
  private isOwnState(local: LocalId, lambdas: readonly DefId[], activation: Activation): boolean {
    const [lambda, ...others] = lambdas;
    if (lambda === undefined || others.length > 0) return false;
    const [creation, ...again] = this.creations.get(lambda) ?? [];
    if (creation === undefined || again.length > 0 || activation.canFollow(creation, creation, local)) return false;
    return !this.eventsOf(local).uses.some((use) => activation.contains(use) && activation.canFollow(use, creation, local));
  }

  /** The assignments a lambda makes when it runs, also in the static and inline lambdas it runs. */
  private assignmentsIn(lambda: DefId, local: LocalId): readonly VariableEvent[] {
    const bodies = this.activationOf(this.program.locals.get(local).owner).bodiesOf(lambda);
    return this.eventsOf(local).assigns.filter((event) => bodies.has(event.fn));
  }

  /** A scope that runs once per unit, whose variables can therefore be cells of the unit. */
  private isSetup(owner: DefId): boolean {
    const def = this.program.defs.get(owner);
    return def.kind === "fn" && (def.role === "module-init" || def.role === "sfc-setup" || this.uses.components.has(owner));
  }

  /**
   * One report per variable, at the first write in the source that other code makes after the
   * capture, or at the first one of the closures when only they assign the variable.
   */
  private report(local: LocalId, lambdas: readonly DefId[], writes: readonly Write[]): void {
    const { name } = this.program.locals.get(local);
    const [first] = [...writes].sort((a, b) => a.span.file - b.span.file || a.span.start - b.span.start || a.span.end - b.span.end);
    if (first === undefined) return;
    // A lambda nested in another one that captures the variable takes it from there.
    const outer = lambdas.filter((lambda) => !lambdas.some((other) => other !== lambda && isWithin(this.program, lambda, other)));
    const labels = outer.map((lambda) => ({ span: this.program.defs.get(lambda).span, message: `this function captures \`${name}\` and can be called later` }));
    const how = first.initial ? "initialised" : "assigned";
    this.diags.error("MT7010", first.span, `\`${name}\` is ${how} after a stored function has captured it`, {
      labels,
      notes: ["a stored function keeps the value a variable has when the function is created"],
      help: `capture a \`const\` that holds the final value, or keep \`${name}\` in a module-level variable`,
    });
  }

  private activationOf(owner: DefId): Activation {
    let activation = this.activations.get(owner);
    if (activation === undefined) {
      activation = new Activation(owner, this.runs, this.flows);
      this.activations.set(owner, activation);
    }
    return activation;
  }

  private addName(site: NameSite): void {
    const { expr, fn } = site;
    const event: VariableEvent = { fn, span: expr.span, at: { kind: "expr", expr: expr.id } };
    if (expr.kind === "local") return void this.eventsOf(expr.local).uses.push(event);
    if (expr.kind !== "lambda" || this.statics.kinds.get(expr.def) !== "escaping" || namesRunning(this.program, site)) return;
    const list = this.creations.get(expr.def);
    if (list === undefined) this.creations.set(expr.def, [event]);
    else list.push(event);
  }

  private eventsOf(local: LocalId): VariableEvents {
    let events = this.events.get(local);
    if (events === undefined) {
      events = { uses: [], assigns: [] };
      this.events.set(local, events);
    }
    return events;
  }
}

function initialisation(local: LocalId, stmt: HirStmt, fn: DefId): VariableEvent {
  return { fn, span: stmt.span, at: { kind: "init", local } };
}
