// Which function values are static: the greatest fixpoint described in closure-facts.ts.
//
// The fixpoint is computed from below on its complement. `escapes` starts with the subjects
// that have a use outside the admitted list, and grows along implications: an argument at a
// parameter escapes when the parameter does, a captured parameter when the lambda does, and
// a binding and what it stands for together.

import type { HirExpr, HirProgram } from "../hir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import { BitSet } from "../support/bitset.ts";
import { type Graph, reachable, stronglyConnectedComponents } from "../support/graph.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { LambdaKind, StaticTarget } from "./closure-facts.ts";
import { isLambda, type StaticNames, type Subject } from "./closures-names.ts";
import type { NameExpr, NameSite, ProgramUses } from "./closures-uses.ts";

/** The final answer: which names denote a function without a run-time value. */
export interface StaticValues {
  /** The static function an expression names, or null for an expression that yields a value. */
  target(expr: NameExpr): StaticTarget | null;
  /** The same for a callee or a callback, where a lambda node names its definition also when the lambda escapes. */
  callee(expr: HirExpr): StaticTarget | null;
  /** The parameter that takes the name at an argument position without a value, or null. */
  boundParam(site: NameSite): LocalId | null;
  binding(subject: Subject): StaticTarget | null;
  /** The non-escaping parameters in id order, each with the functions bound to it in id order. */
  readonly params: ReadonlyMap<LocalId, readonly DefId[]>;
  readonly kinds: ReadonlyMap<DefId, LambdaKind>;
  readonly captures: ReadonlyMap<DefId, ReadonlySet<LocalId>>;
}

type IsStatic = (subject: Subject) => boolean;

export function findStaticValues(program: HirProgram, uses: ProgramUses, names: StaticNames): StaticValues {
  /** Arguments that would be specialised without end. */
  const endless = new Set<NameSite>();
  for (;;) {
    const escapes = solve(program, uses, names, endless);
    const isStatic: IsStatic = (subject) => !escapes.has(subject);
    const found = endlessArguments(program, uses, names, isStatic);
    if (found.length > 0) {
      for (const site of found) endless.add(site);
      continue;
    }
    return finish(program, uses, names, isStatic);
  }
}

// ------------------------------------------------------------------------------------
// The fixpoint
// ------------------------------------------------------------------------------------

function solve(program: HirProgram, uses: ProgramUses, names: StaticNames, endless: ReadonlySet<NameSite>): BitSet<Subject> {
  const all: IsStatic = () => true;
  const implied = Array.from({ length: names.subjectCount }, (): Subject[] => []);
  const roots = new Set<Subject>();
  const implies = (cause: Subject, effect: Subject): void => void implied[cause]?.push(effect);

  /** Whether the use keeps the subject static, and under which conditions. */
  const addUse = (site: NameSite, subject: Subject): void => {
    const { use } = site;
    switch (use.kind) {
      case "callee":
      case "callback":
        return;
      case "arg": {
        const callee = names.callee(use.call.callee, all);
        const param = callee === null || endless.has(site) ? null : names.paramOf(callee, use.index);
        if (param === null) return void roots.add(subject);
        implies(names.ofLocal(param), subject);
        // The callee may be named by a binding; when that holds a value, this is a call through a class.
        const { callee: name } = use.call;
        const through = name.kind === "local" || name.kind === "global" ? names.subject(name) : null;
        if (through !== null) implies(through, subject);
        return;
      }
      case "bindLocal":
      case "bindGlobal": {
        const binding = use.kind === "bindLocal" ? names.ofLocal(use.local) : names.ofDef(use.def);
        if (names.binding(binding) === null) return void roots.add(subject);
        implies(binding, subject);
        return implies(subject, binding);
      }
      case "dialect":
      case "value":
        return void roots.add(subject);
      default:
        return unreachable(use, "use of a name");
    }
  };

  for (const site of uses.names) {
    const subject = names.subject(site.expr);
    if (subject !== null) addUse(site, subject);
  }
  for (const [lambda, free] of names.freeVariables(all)) {
    const def = program.defs.get(lambda);
    if (def.kind === "fn" && def.async) roots.add(names.ofDef(lambda));
    for (const local of free) if (names.params.has(local)) implies(names.ofDef(lambda), names.ofLocal(local));
  }
  return reachable({ size: implied.length, successors: (subject) => implied[subject] ?? [] }, roots);
}

// ------------------------------------------------------------------------------------
// The result
// ------------------------------------------------------------------------------------

/** The static parameter a name is bound to at an argument position of a known definition. */
function boundParam(names: StaticNames, isStatic: IsStatic, { expr, use }: NameSite): LocalId | null {
  if (use.kind !== "arg" || names.target(expr, isStatic) === null) return null;
  const callee = names.callee(use.call.callee, isStatic);
  const param = callee === null ? null : names.paramOf(callee, use.index);
  return param !== null && isStatic(names.ofLocal(param)) ? param : null;
}

/**
 * The lambdas whose specialisation has no end. In the graph of non-escaping parameters, `q`
 * has an edge to `p` when a binding of `p` contains the binding of `q`: because `q` is the
 * argument at `p`, or because a lambda that captures `q` is. Each of the latter adds a level
 * of nesting, so the bindings are infinite exactly when one is on a cycle.
 */
function endlessArguments(program: HirProgram, uses: ProgramUses, names: StaticNames, isStatic: IsStatic): readonly NameSite[] {
  const captures = names.freeVariables(isStatic);
  const edges = Array.from({ length: program.locals.length }, (): LocalId[] => []);
  const nested: { readonly site: NameSite; readonly from: LocalId; readonly to: LocalId }[] = [];
  for (const site of uses.names) {
    const to = boundParam(names, isStatic, site);
    const target = names.target(site.expr, isStatic);
    if (to === null || target === null) continue;
    if (target.kind === "param") edges[target.param]?.push(to);
    if (target.kind !== "lambda") continue;
    for (const from of captures.get(target.def) ?? []) {
      if (!names.params.has(from) || !isStatic(names.ofLocal(from))) continue;
      edges[from]?.push(to);
      nested.push({ site, from, to });
    }
  }
  const graph: Graph<LocalId> = { size: edges.length, successors: (local) => edges[local] ?? [] };
  const component = new Map<LocalId, number>();
  stronglyConnectedComponents(graph).forEach(({ nodes }, i) => nodes.forEach((node) => component.set(node, i)));
  return nested.filter(({ from, to }) => component.get(from) === component.get(to)).map(({ site }) => site);
}

function finish(program: HirProgram, uses: ProgramUses, names: StaticNames, isNonEscaping: IsStatic): StaticValues {
  const params = bindingsOfParams(uses, names, isNonEscaping);
  /** A parameter without a static binding holds a value, and so does a binding of it. */
  const isStatic: IsStatic = (subject) => {
    const local = names.localOf(subject);
    if (!isNonEscaping(subject)) return false;
    if (local !== null && names.params.has(local)) return params.has(local);
    const target = names.binding(subject);
    return target === null || target.kind !== "param" || params.has(target.param);
  };

  const sites = new Map<DefId, NameSite[]>();
  for (const site of uses.names) {
    if (site.expr.kind !== "lambda") continue;
    const list = sites.get(site.expr.def);
    if (list === undefined) sites.set(site.expr.def, [site]);
    else list.push(site);
  }
  const kinds = new Map<DefId, LambdaKind>();
  for (const def of program.defs) {
    if (!isLambda(def)) continue;
    const [first, ...others] = sites.get(def.id) ?? [];
    const inline = first?.use.kind === "callback" && others.length === 0;
    kinds.set(def.id, !isStatic(names.ofDef(def.id)) ? "escaping" : inline ? "inline" : "static");
  }

  return {
    target: (expr) => names.target(expr, isStatic),
    callee: (expr) => names.callee(expr, isStatic),
    boundParam: (site) => boundParam(names, isStatic, site),
    binding: (subject) => (isStatic(subject) ? names.binding(subject) : null),
    params,
    kinds,
    captures: names.freeVariables(isStatic),
  };
}

/** What calls bind to each non-escaping parameter, also through parameters that are passed on. */
function bindingsOfParams(uses: ProgramUses, names: StaticNames, isStatic: IsStatic): ReadonlyMap<LocalId, readonly DefId[]> {
  const bindings = new Map<LocalId, Set<DefId>>();
  /** The parameters each parameter is passed on to. */
  const passedTo = new Map<LocalId, Set<LocalId>>();
  const added: { readonly param: LocalId; readonly def: DefId }[] = [];
  const add = (param: LocalId, def: DefId): void => {
    const known = bindings.get(param) ?? new Set();
    bindings.set(param, known);
    if (known.has(def)) return;
    known.add(def);
    added.push({ param, def });
  };
  for (const site of uses.names) {
    const to = boundParam(names, isStatic, site);
    const target = names.target(site.expr, isStatic);
    if (to === null || target === null) continue;
    if (target.kind === "param") passedTo.set(target.param, (passedTo.get(target.param) ?? new Set()).add(to));
    else add(to, target.def);
  }
  // The loop visits what it adds: each binding of each parameter is passed on once.
  for (const { param, def } of added) for (const to of passedTo.get(param) ?? []) add(to, def);
  return new Map([...bindings].sort(([a], [b]) => a - b).map(([param, defs]) => [param, [...defs].sort((a, b) => a - b)]));
}
