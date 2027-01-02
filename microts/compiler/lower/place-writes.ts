/**
 * Which locations the evaluation of code can write.
 *
 * The lowering asks this where the cheap form of a construct is valid only while a place
 * keeps its value: a string operand that stays in its place, and a loop that goes through an
 * array without reading its length again. The answer "can write" is always safe.
 *
 * A location is a path of property names below a root. An element and a property that a
 * run-time key selects are one step that meets every other step. Two members of a union are
 * one storage, so a write in one of them counts as a write of everything in the other one. A
 * loop that writes the elements of an array through its variable holds the whole elements. A variable that names a part
 * of another object has the path of that object. The functions a call can run are part of the
 * code: what they write below a parameter counts as a write of the argument, and a variable of
 * theirs is no location of the caller. The alias analysis has shown that what is written through
 * a parameter, a captured variable or a module-level binding is no slot that is read through
 * another one. They can lead to different parts of one array (`AliasFacts.sharesArray`), which
 * matters to code that holds whole elements.
 *
 * Many loops reach the same functions, so what one function writes is found once for all
 * questions: `FunctionWrites` lists the locations outside the function that it writes, and the
 * functions it calls, and a question goes over those lists. A lambda sees the variables
 * around it, so its body is scanned with the code that runs it.
 */

import type { PlaceRoot, PlaceStep } from "../analysis/alias-facts.ts";
import { INTRINSICS } from "../hir/intrinsics.ts";
import { type HirBlock, type HirCallExpr, type HirExpr, type HirFieldExpr, type HirFnDef, type HirIntrinsicExpr, type HirStmt, isCoreExpr } from "../hir/nodes.ts";
import { changesAbsence, type HirVisitor, walkBlock, walkExpr, walkFn } from "../hir/visit.ts";
import type { PlaceBase } from "../mir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import { type Target, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { variantOfMember } from "./place.ts";

/** A property, or null for an element and for a property selected by a key. A member of a union has no name where several have the property. */
type Step = string | null | { readonly variant: string | null };

interface AccessPath {
  readonly base: PlaceBase;
  readonly steps: readonly Step[];
}

/** "own": storage that nothing outside the scanned code names. "unknown": any location. */
type Named = AccessPath | "own" | "unknown";

/** The variables of one function of the scanned code. */
interface Scope {
  readonly names: Map<LocalId, Named>;
  /** The code around a lambda. */
  readonly parent: Scope | null;
  /** Whether the variables of the function under construction are visible. */
  readonly inside: boolean;
}

/** What a function that is no lambda does to storage it does not own. */
export interface FunctionWrites {
  readonly writes: readonly (AccessPath | "unknown")[];
  readonly calls: ReadonlySet<DefId>;
}

/** What is evaluated. */
export interface Code {
  readonly exprs?: readonly HirExpr[];
  readonly block?: HirBlock;
  /** A variable of the code that the caller gives its value, such as the variable of a loop. */
  readonly own?: LocalId;
  /** The location is an array whose whole elements are held: a write of any part of one counts, whatever name leads there. */
  readonly holdsElements?: boolean;
}

/** Whether evaluating the code can write the location, a part of it or an object around it. */
export function canWrite(cx: FnCx, { exprs = [], block, own, holdsElements = false }: Code, at: Target): boolean {
  const location = pathOf(cx, at);
  const isWritten = (named: AccessPath | "unknown"): boolean => named === "unknown" || overlaps(named, location) || (holdsElements && cx.sharesArray(named.base, location.base));
  const scan = new WriteScan(cx, true, isWritten);
  if (own !== undefined) scan.declare(own);
  for (const expr of exprs) scan.expr(expr);
  if (block !== undefined) scan.block(block);
  if (scan.found) return true;
  const reached = new Set(scan.calls);
  // A set that grows while it is gone through: each function that is reached has its turn once.
  for (const def of reached) {
    const { writes, calls } = writesOf(cx, def);
    if (writes.some(isWritten)) return true;
    for (const callee of calls) reached.add(callee);
  }
  return false;
}

function writesOf(cx: FnCx, id: DefId): FunctionWrites {
  const { functionWrites, program } = cx.shared;
  const known = functionWrites.get(id);
  if (known !== undefined) return known;
  const writes: (AccessPath | "unknown")[] = [];
  const scan = new WriteScan(cx, false, (named) => {
    writes.push(named);
    return named === "unknown";
  });
  const def = program.defs.get(id);
  if (def.kind === "fn") scan.fn(def);
  const found: FunctionWrites = { writes, calls: scan.calls };
  functionWrites.set(id, found);
  return found;
}

/** The path of a location, through the reference locals that name a part of it. */
function pathOf(cx: FnCx, { base, steps }: Target): AccessPath {
  const own: Step[] = [];
  for (const step of [...base.proj.map((proj) => ({ kind: "proj" as const, proj })), ...steps]) {
    if (step.kind === "noted") continue;
    if (step.kind === "key") own.push(null);
    else if (step.kind === "member") own.push({ variant: null }, step.name);
    else if (step.proj.kind === "field") own.push(step.proj.name);
    else if (step.proj.kind === "variant") own.push({ variant: step.proj.name });
    else if (step.proj.kind === "variantField") own.push({ variant: step.proj.variant }, step.proj.field);
    else if (step.proj.kind === "index" || step.proj.kind === "tupleField") own.push(null);
    // The payload of an option and of a newtype is stored in the value.
  }
  const origin = base.base.kind === "local" ? cx.aliasOf(base.base.local) : null;
  if (origin === null) return { base: base.base, steps: own };
  const named = pathOf(cx, origin);
  return { base: named.base, steps: [...named.steps, ...own] };
}

function overlaps(a: AccessPath, b: AccessPath): boolean {
  if (!sameBase(a.base, b.base)) return false;
  for (const [i, step] of a.steps.entries()) {
    const other = b.steps[i];
    if (other === undefined) return true;
    if (step === null || other === null) continue;
    if (typeof step === "string" && typeof other === "string") {
      if (step !== other) return false;
      continue;
    }
    // Two views of one storage: the steps that follow cannot be compared.
    if (typeof step === "string" || typeof other === "string" || step.variant !== other.variant) return true;
  }
  return true;
}

function sameBase(a: PlaceBase, b: PlaceBase): boolean {
  if (a.kind === "local") return b.kind === "local" && a.local === b.local;
  // Every cell of this wave belongs to a singleton.
  return a.kind === "cell" && b.kind === "cell" && a.cell === b.cell;
}

/** Goes through code, without the functions it calls that are no lambdas. */
class WriteScan {
  /** `onWrite` has given the answer, and the rest does not matter. */
  found = false;
  readonly calls = new Set<DefId>();
  private scope: Scope;
  private readonly visited = new Set<DefId>();
  private readonly visitor: HirVisitor = {
    enterExpr: (expr) => {
      if (this.found) return false;
      if (expr.kind === "optChain") this.scope.names.set(expr.binder, this.path(expr.base));
      return true;
    },
    leaveExpr: (expr) => this.leave(expr),
    enterStmt: (stmt) => {
      if (stmt.kind === "forOf") {
        this.bind(stmt.binder, () => below(this.path(stmt.iterable), null));
        const naming = this.cx.shared.alias.local(stmt.binder);
        if (naming.kind === "alias" && naming.written) this.write(below(this.path(stmt.iterable), null));
      }
      return !this.found;
    },
    leaveStmt: (stmt) => this.leaveStmt(stmt),
  };

  constructor(
    private readonly cx: FnCx,
    /** Whether the variables of the function under construction are visible. */
    inside: boolean,
    private readonly onWrite: (named: AccessPath | "unknown") => boolean,
  ) {
    this.scope = { names: new Map(), parent: null, inside };
  }

  declare(local: LocalId): void {
    this.scope.names.set(local, "own");
  }

  expr(expr: HirExpr): void {
    walkExpr(expr, this.visitor);
  }

  block(block: HirBlock): void {
    walkBlock(block, this.visitor);
  }

  fn(def: HirFnDef): void {
    for (const { local } of def.params) this.declare(local);
    walkFn(def, this.visitor);
  }

  private leaveStmt(stmt: HirStmt): void {
    if (stmt.kind !== "let") return;
    const { init } = stmt;
    this.bind(stmt.local, () => (init === null ? "own" : this.path(init)));
  }

  private bind(local: LocalId, named: () => Named): void {
    this.scope.names.set(local, this.cx.shared.alias.local(local).kind === "alias" ? named() : "own");
  }

  private write(named: Named): void {
    if (named !== "own") this.found ||= this.onWrite(named);
  }

  private leave(expr: HirExpr): void {
    // The object leaves its place.
    if (this.cx.shared.alias.read(expr.id) !== "read") this.write(this.path(expr));
    // What an operation of a dialect runs is not known here.
    if (!isCoreExpr(expr)) return this.write("unknown");
    switch (expr.kind) {
      case "assign":
        return this.write(this.path(expr.place));
      case "call":
        return this.call(expr);
      case "intrinsic":
        return this.intrinsic(expr);
      // Other functions run until the task is done.
      case "await":
        return this.write("unknown");
      case "literal":
      case "enumLit":
      case "local":
      case "global":
      case "fnRef":
      case "lambda":
      case "unary":
      case "binary":
      case "logical":
      case "cond":
      case "field":
      case "keyedField":
      case "tupleField":
      case "index":
      case "optChain":
      case "object":
      case "array":
      case "tuple":
      case "template":
      case "coerce":
      case "narrow":
      case "seq":
      case "error":
        return;
      default:
        return unreachable(expr, "expression");
    }
  }

  private call(expr: HirCallExpr): void {
    const { alias, closures } = this.cx.shared;
    for (const [i, arg] of expr.args.entries()) {
      const bound = closures.argBinding(expr.id, i);
      if (bound === null) {
        if (alias.argMode(expr.id, i) === "mut") this.write(this.path(arg));
      } else if (bound.kind === "param") {
        for (const def of closures.staticParam(bound.param)?.bindings ?? []) this.run(def);
      } else this.run(bound.def);
    }
    const callee = closures.callee(expr.id);
    const targets = closures.targets(callee);
    if (callee.kind !== "direct" && targets.some((def) => this.writesEnvironment(def))) this.write(this.path(expr.callee));
    for (const def of targets) this.run(def);
  }

  private intrinsic(expr: HirIntrinsicExpr): void {
    const { alias, closures } = this.cx.shared;
    const { mutates, callbacks } = INTRINSICS[expr.op];
    const argument = (index: number): Named => {
      const arg = expr.args[index];
      return arg === undefined ? "own" : this.path(arg);
    };
    for (const index of mutates) this.write(argument(index));
    for (const index of callbacks) {
      if (expr.args[index] === undefined) continue;
      const callee = closures.callback(expr.id, index);
      for (const id of closures.targets(callee)) {
        const def = this.cx.shared.program.defs.get(id);
        if (def.kind !== "fn") continue;
        // An object a callback receives is the array or a part of it.
        if (callee.kind === "inline") for (const { local } of def.params) this.bind(local, () => argument(0));
        else if (def.params.some((_, i) => alias.paramMode(id, i) === "mut")) this.write(argument(0));
        if (this.writesEnvironment(id)) this.write(argument(index));
        this.run(id);
      }
    }
  }

  private writesEnvironment(id: DefId): boolean {
    const { alias, program } = this.cx.shared;
    const def = program.defs.get(id);
    return def.kind === "fn" && isLambda(def) && alias.writesEnvironment(id);
  }

  /** A function the code can run. */
  private run(id: DefId): void {
    const def = this.cx.shared.program.defs.get(id);
    if (def.kind !== "fn" || this.found) return;
    if (!isLambda(def)) return void this.calls.add(id);
    if (this.visited.has(id)) return;
    this.visited.add(id);
    const outer = this.scope;
    this.scope = { names: new Map(), parent: outer, inside: outer.inside };
    // An inline lambda has its parameters bound by the intrinsic.
    const isInline = this.cx.shared.closures.lambda(id).kind === "inline";
    for (const { local } of def.params) this.scope.names.set(local, isInline ? (outer.names.get(local) ?? "own") : "own");
    walkFn(def, this.visitor);
    this.scope = outer;
  }

  private local(local: LocalId): Named {
    const { cx } = this;
    for (let scope: Scope | null = this.scope; scope !== null; scope = scope.parent) {
      const named = scope.names.get(local);
      if (named !== undefined) return named;
    }
    const binding = this.scope.inside || cx.shared.closures.isPromoted(local) ? cx.tryLookup(local) : null;
    // A variable of another function, or one that holds no object of its own.
    if (binding === null || binding.kind === "static") return "own";
    if (binding.kind === "operand") return binding.operand.kind === "const" ? "own" : pathOf(cx, target(binding.operand.place));
    return pathOf(cx, binding.kind === "optional" ? binding.payload : binding);
  }

  /** The object around a property. A union has the property in several members. */
  private member({ object }: HirFieldExpr): Named {
    const at = this.path(object);
    return this.cx.shared.types.get(this.cx.ty(object)).kind === "union" ? below(at, { variant: null }) : at;
  }

  /** The object a place that a function returns starts at. */
  private root(root: PlaceRoot, { args }: HirCallExpr): Named {
    if (root.kind === "global") return pathOf(this.cx, target(this.cx.shared.state.global(this.cx.f, root.def)));
    const arg = args[root.index];
    return arg === undefined ? "unknown" : this.path(arg);
  }

  /** The location an expression names. A new object is storage of its own. */
  private path(expr: HirExpr): Named {
    const { cx } = this;
    if (!isCoreExpr(expr)) return "unknown";
    switch (expr.kind) {
      case "local":
        return this.local(expr.local);
      case "global": {
        const place = cx.shared.alias.modulePlace(expr.def);
        if (place !== null) return this.path(place);
        return cx.shared.closures.staticGlobal(expr.def) === null ? pathOf(cx, target(cx.shared.state.global(cx.f, expr.def))) : "own";
      }
      case "field":
        return below(this.member(expr), expr.name);
      case "index":
      case "tupleField":
      case "keyedField":
        return below(this.path(expr.object), null);
      case "narrow":
        if (expr.how === "variant") return below(this.path(expr.value), { variant: variantOfMember(cx, cx.ty(expr.value), cx.ty(expr)) });
        return expr.how === "some" || expr.how === "subunion" ? this.path(expr.value) : "own";
      case "coerce":
        return expr.how === "some" || expr.how === "newtype-unwrap" ? this.path(expr.value) : "own";
      case "assign":
        return this.path(expr.place);
      case "seq":
        return this.path(expr.value);
      case "optChain":
        return this.path(expr.body);
      case "logical":
        return changesAbsence(cx.shared.types, expr) ? this.path(expr.left) : "own";
      case "call": {
        const result = cx.shared.alias.callResult(expr.id);
        if (result.kind === "value") return "own";
        return result.steps.reduce(belowResult, this.root(result.root, expr));
      }
      case "intrinsic": {
        const shared = INTRINSICS[expr.op].resultAliases.find(({ via }) => via !== "elements");
        const arg = shared === undefined ? undefined : expr.args[shared.arg];
        if (shared === undefined || arg === undefined) return "own";
        return shared.via === "element" ? below(this.path(arg), null) : this.path(arg);
      }
      // No write goes through a choice of two objects: the alias analysis rejects it.
      case "cond":
      case "literal":
      case "enumLit":
      case "fnRef":
      case "lambda":
      case "unary":
      case "binary":
      case "object":
      case "array":
      case "tuple":
      case "template":
      case "await":
      case "error":
        return "own";
      default:
        return unreachable(expr, "expression");
    }
  }
}

function below(named: Named, step: Step): Named {
  return named === "own" || named === "unknown" ? named : { base: named.base, steps: [...named.steps, step] };
}

/** One step of the place a function returns. */
function belowResult(named: Named, step: PlaceStep): Named {
  switch (step.kind) {
    case "field":
      return below(named, step.name);
    case "elem":
    case "keyed":
    case "tupleField":
      return below(named, null);
    // The member is known by its discriminant only, so it is taken for another one than that of the location.
    case "variant":
      return below(named, { variant: null });
    // The payload is stored in the option.
    case "some":
      return named;
    default:
      return unreachable(step);
  }
}

function isLambda({ role }: HirFnDef): boolean {
  return role === "lambda" || role === "thunk";
}
