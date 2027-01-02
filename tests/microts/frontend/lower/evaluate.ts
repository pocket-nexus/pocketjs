// Runs the HIR of a headless program with the meaning `hir/nodes.ts` gives the nodes: the
// children of a node are evaluated in tree order, and an object is a reference. The
// conformance suite compares what it observes with the same source on a JavaScript engine,
// which shows an evaluation the lowering has moved, dropped or repeated.
//
// Every value is checked against the type of its node, so a narrowing the lowering has
// invented is found where it is made.
import type { HirBlock, HirExpr, HirFnDef, HirProgram, HirStmt } from "../../../../microts/compiler/hir/nodes.ts";
import type { DefId, LocalId, TyId } from "../../../../microts/compiler/support/ids.ts";
import { canon } from "../../../../microts/compiler/testing/canon.ts";
import type { HeadlessCase } from "../../../../microts/compiler/testing/cases.ts";
import { INIT, type Observation } from "../../../../microts/compiler/testing/observation.ts";
import type { TypeInterner } from "../../../../microts/compiler/types/interner.ts";
import { isNumeric, type Ty } from "../../../../microts/compiler/types/ty.ts";
import { arr, binary, bool, fn, isArithmetic, Malformed, num, OPERATIONS, record, str, stored, Trap } from "./evaluate-ops.ts";

interface Cell {
  value: unknown;
}

/** The locals a piece of code sees. A closure keeps the cells that exist when it is made, and finds later ones through the scope around it. */
class Scope {
  private readonly cells: Map<LocalId, Cell>;

  constructor(private readonly outer: Scope | null) {
    this.cells = new Map(outer?.cells ?? []);
  }

  declare(local: LocalId, value: unknown): void {
    this.cells.set(local, { value });
  }

  find(local: LocalId): Cell {
    const cell = this.cells.get(local) ?? this.outer?.find(local);
    // JavaScript throws here. Where the lowering has moved the declaration, the guest does not.
    if (cell === undefined) throw new Trap(`local ${local} is used before its declaration`);
    return cell;
  }
}

/** Why a statement did not complete normally. */
type Exit = { readonly kind: "break" | "continue"; readonly label: string | null } | { readonly kind: "return"; readonly value: unknown };

interface Place {
  get(): unknown;
  set(value: unknown): void;
}

const NO_VALUE: unique symbol = Symbol("no value");

class Evaluator {
  readonly logs: string[] = [];
  private readonly globals = new Map<DefId, Cell>();
  private readonly prototypes = new Map<string, object>();

  constructor(
    private readonly program: HirProgram,
    private readonly types: TypeInterner,
  ) {}

  initialise(): void {
    for (const { init } of this.program.modules.values()) if (init !== null) this.callable(init, null)();
  }

  /** The function or the value behind an export of the entry. */
  exported(name: string): unknown {
    const id = this.program.modules.get(this.program.entry.module).exports.get(name);
    if (id === undefined) throw new Malformed(`there is no export ${name}`);
    return this.program.defs.get(id).kind === "fn" ? this.callable(id, null) : this.global(id).value;
  }

  /** What makes the canonical text of an object start with the name of its class. */
  private prototypeOf(ty: TyId): object {
    const type = this.types.get(ty);
    const name = type.kind === "object" ? this.types.className(type.shape) : null;
    if (name === null) return Object.prototype;
    const known = this.prototypes.get(name);
    if (known !== undefined) return known;
    const made: unknown = new Function(`return class ${name} {}.prototype;`)();
    if (typeof made !== "object" || made === null) throw new Malformed(`${name} is not the name of a class`);
    this.prototypes.set(name, made);
    return made;
  }

  private global(id: DefId): Cell {
    const cell = this.globals.get(id);
    if (cell === undefined) throw new Trap(`${id} is used before its initialisation`);
    return cell;
  }

  private callable(id: DefId, outer: Scope | null): (...args: readonly unknown[]) => unknown {
    const def = this.program.defs.get(id);
    if (def.kind !== "fn") throw new Malformed(`definition ${id} is no function`);
    return (...args) => this.run(def, outer, args);
  }

  private run(def: HirFnDef, outer: Scope | null, args: readonly unknown[]): unknown {
    const scope = new Scope(outer);
    def.params.forEach(({ local }, i) => scope.declare(local, this.checked(args[i], this.program.locals.get(local).ty, def.name)));
    const exit = this.block(def.body, scope);
    if (exit !== null && exit.kind !== "return") throw new Malformed(`a ${exit.kind} leaves ${def.name}`);
    return this.checked(exit?.value, def.ret, def.name);
  }

  // Statements

  private block({ stmts }: HirBlock, scope: Scope): Exit | null {
    return this.all(stmts, scope);
  }

  private all(stmts: readonly HirStmt[], scope: Scope): Exit | null {
    for (const stmt of stmts) {
      const exit = this.stmt(stmt, scope, null);
      if (exit !== null) return exit;
    }
    return null;
  }

  /** `label` is the label of the statement, which names a loop. */
  private stmt(stmt: HirStmt, scope: Scope, label: string | null): Exit | null {
    switch (stmt.kind) {
      case "let": {
        const isOption = this.types.get(this.program.locals.get(stmt.local).ty).kind === "option";
        scope.declare(stmt.local, stmt.init === null ? (isOption ? undefined : NO_VALUE) : this.eval(stmt.init, scope));
        return null;
      }
      case "globalInit":
        this.globals.set(stmt.def, { value: this.eval(stmt.value, scope) });
        return null;
      case "expr":
        this.eval(stmt.expr, scope);
        return null;
      case "if":
        if (bool(this.eval(stmt.cond, scope))) return this.block(stmt.then, scope);
        return stmt.else === null ? null : this.block(stmt.else, scope);
      case "while":
        return this.loop(label, () => bool(this.eval(stmt.cond, scope)), () => this.block(stmt.body, scope), () => {});
      case "doWhile": {
        let isFirst = true;
        const next = (): boolean => {
          const runs = isFirst || bool(this.eval(stmt.cond, scope));
          isFirst = false;
          return runs;
        };
        return this.loop(label, next, () => this.block(stmt.body, scope), () => {});
      }
      case "for": {
        this.all(stmt.init, scope);
        const own = stmt.init.flatMap((init) => (init.kind === "let" ? [init.local] : []));
        // Each iteration has its own copy of the variables of the header.
        const step = (): void => {
          for (const local of own) scope.declare(local, scope.find(local).value);
          if (stmt.step !== null) this.eval(stmt.step, scope);
        };
        return this.loop(label, () => stmt.cond === null || bool(this.eval(stmt.cond, scope)), () => this.block(stmt.body, scope), step);
      }
      case "forOf": {
        const items = arr(this.eval(stmt.iterable, scope));
        let at = 0;
        const body = (): Exit | null => {
          scope.declare(stmt.binder, this.checked(items[at++], this.program.locals.get(stmt.binder).ty, "a for-of variable"));
          return this.block(stmt.body, scope);
        };
        return this.loop(label, () => at < items.length, body, () => {});
      }
      case "switch": {
        const value = this.eval(stmt.scrutinee, scope);
        const clauses = stmt.clauses;
        const found = clauses.findIndex(({ tests }) => tests.some((test) => this.eval(test, scope) === value));
        const from = found >= 0 ? found : clauses.findIndex(({ isDefault }) => isDefault);
        if (from < 0) return null;
        for (const clause of clauses.slice(from)) {
          const exit = this.block(clause.body, scope);
          if (exit?.kind === "break" && exit.label === null) return null;
          if (exit !== null) return exit;
          if (!clause.fallsThrough && clause !== clauses.at(-1)) throw new Malformed("a switch clause enters the next one against its mark");
        }
        return null;
      }
      case "break":
      case "continue":
        return { kind: stmt.kind, label: stmt.label };
      case "return":
        return { kind: "return", value: stmt.value === null ? undefined : this.eval(stmt.value, scope) };
      case "throw":
        throw new Trap(String(this.eval(stmt.value, scope)));
      case "block":
        return this.block(stmt.block, scope);
      case "labeled": {
        const exit = this.stmt(stmt.body, scope, stmt.label);
        return exit?.kind === "break" && exit.label === stmt.label ? null : exit;
      }
    }
  }

  private loop(label: string | null, next: () => boolean, body: () => Exit | null, step: () => void): Exit | null {
    for (let count = 0; next(); step()) {
      if (++count > 1_000_000) throw new Malformed("a loop does not end");
      const exit = body();
      if (exit === null) continue;
      const isOwn = exit.kind !== "return" && (exit.label === null || exit.label === label);
      if (!isOwn) return exit;
      if (exit.kind === "break") return null;
    }
    return null;
  }

  // Expressions

  eval(expr: HirExpr, scope: Scope): unknown {
    return this.checked(this.value(expr, scope), expr.ty, expr.kind);
  }

  private value(expr: HirExpr, scope: Scope): unknown {
    const { types } = this;
    switch (expr.kind) {
      case "literal":
        if (expr.value.kind === "null") return null;
        // The literal of an f32 has the digits of the source.
        if (expr.value.kind === "float") return stored(expr.value.value, types.get(expr.ty));
        return expr.value.kind === "unit" || expr.value.kind === "none" ? undefined : expr.value.kind === "int" ? Number(expr.value.value) : expr.value.value;
      case "enumLit":
        return types.enumDef(expr.def).variants[expr.variant];
      case "fnRef":
        return this.callable(expr.def, null);
      case "lambda": {
        // A reference to the function inside its own body finds the scope the function was made in.
        return this.callable(expr.def, new Scope(scope));
      }
      case "unary": {
        const operand = this.eval(expr.operand, scope);
        if (expr.op === "isSome") return operand !== undefined && operand !== null;
        if (expr.op === "isNull") return operand === null;
        if (expr.op === "isUndefined") return operand === undefined;
        if (expr.op === "not") return !bool(operand);
        return stored(expr.op === "neg" ? -num(operand) : ~num(operand), types.get(expr.ty));
      }
      case "binary":
        return binary(expr.op, this.eval(expr.left, scope), this.eval(expr.right, scope), types.get(expr.left.ty));
      case "logical": {
        const left = this.eval(expr.left, scope);
        if (expr.op === "coalesce") return left ?? this.eval(expr.right, scope);
        return bool(left) === (expr.op === "and") ? this.eval(expr.right, scope) : left;
      }
      case "cond":
        return bool(this.eval(expr.cond, scope)) ? this.eval(expr.then, scope) : this.eval(expr.else, scope);
      case "call": {
        const callee = fn(this.eval(expr.callee, scope));
        return callee(...expr.args.map((arg) => this.eval(arg, scope)));
      }
      case "intrinsic": {
        const args = expr.args.map((arg) => this.eval(arg, scope));
        if (expr.op === "host.log") return void this.logs.push(args.map(String).join(" "));
        const run = OPERATIONS[expr.op];
        if (run === undefined) throw new Malformed(`the evaluator has no ${expr.op}`);
        const result = run(args, types.get(expr.ty), expr.args.map(({ ty }) => types.get(ty)));
        // `push` used as a statement has no result.
        return types.get(expr.ty).kind === "unit" ? undefined : result;
      }
      case "local":
      case "global":
      case "field":
      case "keyedField":
      case "tupleField":
        return this.place(expr, scope).get();
      case "index": {
        const items = arr(this.eval(expr.object, scope));
        return items[num(this.eval(expr.index, scope))];
      }
      case "optChain": {
        const base = this.eval(expr.base, scope);
        if (base === undefined || base === null) return undefined;
        scope.declare(expr.binder, this.checked(base, this.program.locals.get(expr.binder).ty, "the binder of a chain"));
        return this.eval(expr.body, scope);
      }
      case "object": {
        const made: Record<string, unknown> = Object.create(this.prototypeOf(expr.ty));
        for (const part of expr.parts) {
          const value = this.eval(part.value, scope);
          // A private name is no property, so the canonical text does not have it.
          if (part.kind === "field") Object.defineProperty(made, part.name, { value, writable: true, configurable: true, enumerable: !types.isPrivate(expr.shape, part.name) });
          else Object.assign(made, this.present(record(value), part.value.ty));
        }
        return made;
      }
      case "array":
        return expr.parts.flatMap((part) => (part.kind === "item" ? [this.eval(part.value, scope)] : arr(this.eval(part.value, scope))));
      case "tuple":
        return expr.elems.map((elem) => this.eval(elem, scope));
      case "template":
        return expr.parts.map((part) => (part.kind === "text" ? part.value : String(this.eval(part.value, scope)))).join("");
      case "assign":
        return this.assign(expr, scope);
      case "coerce":
        return this.eval(expr.value, scope);
      case "narrow": {
        const value = this.eval(expr.value, scope);
        // The author of an assertion or of a type predicate can be wrong, and control flow cannot.
        if (expr.proof !== "flow" && !this.holds(value, types.get(expr.ty), expr.how === "map-array")) throw new Trap("a value is not what the program asserts");
        return value;
      }
      case "seq": {
        const exit = this.all(expr.stmts, scope);
        if (exit !== null) throw new Malformed(`a ${exit.kind} leaves an expression`);
        return this.eval(expr.value, scope);
      }
      default:
        throw new Malformed(`the evaluator has no ${expr.kind}`);
    }
  }

  /** Whether a narrowed value has the type; `each`: the narrowing is one of the elements. */
  private holds(value: unknown, ty: Ty, each: boolean): boolean {
    return this.conforms(value, ty) && (!each || ty.kind !== "array" || arr(value).every((item) => this.conforms(item, this.types.get(ty.elem))));
  }

  /** The properties a spread copies: an optional one without a value is not there. */
  private present(value: Record<string, unknown>, id: TyId): Record<string, unknown> {
    const ty = this.types.get(id);
    if (ty.kind !== "object") return value;
    const absent = this.types.shape(ty.shape).fields.filter(({ name, optional }) => optional && value[name] === undefined);
    if (absent.length === 0) return value;
    const out = { ...value };
    for (const { name } of absent) delete out[name];
    return out;
  }

  private place(expr: HirExpr, scope: Scope): Place {
    switch (expr.kind) {
      case "local":
        return cellPlace(scope.find(expr.local));
      case "global":
        return cellPlace(this.global(expr.def));
      case "narrow":
        return this.place(expr.value, scope);
      case "field":
        return propertyPlace(record(this.eval(expr.object, scope)), expr.name);
      case "keyedField": {
        const object = record(this.eval(expr.object, scope));
        return propertyPlace(object, String(this.eval(expr.key, scope)));
      }
      case "tupleField":
        return elementPlace(arr(this.eval(expr.object, scope)), expr.index);
      case "index": {
        const items = arr(this.eval(expr.object, scope));
        return elementPlace(items, num(this.eval(expr.index, scope)));
      }
      default:
        throw new Malformed(`${expr.kind} is no place`);
    }
  }

  private assign({ place: target, op, value, ty }: Extract<HirExpr, { readonly kind: "assign" }>, scope: Scope): unknown {
    const place = this.place(target, scope);
    const right = (): unknown => this.eval(value, scope);
    const store = (next: unknown): unknown => {
      place.set(this.checked(next, target.ty, "a target"));
      return next;
    };
    if (op === "set") return store(right());
    const before = this.checked(place.get(), target.ty, "a target");
    if (isArithmetic(op)) return store(binary(op, before, right(), this.types.get(ty)));
    if (op === "concat") return store(str(before) + String(right()));
    const isStored = op === "coalesce" ? before === undefined || before === null : bool(before) === (op === "and");
    return isStored ? store(right()) : before;
  }

  // Types

  private checked(value: unknown, id: TyId, what: string): unknown {
    const ty = this.types.get(id);
    if (!this.conforms(value, ty)) throw new Malformed(`${what} has the type ${ty.kind} and the value ${typeof value === "object" ? JSON.stringify(value) : String(value)}`);
    return value;
  }

  /** Whether the outermost part of the value is one of the type. */
  private conforms(value: unknown, ty: Ty): boolean {
    const { types } = this;
    switch (ty.kind) {
      case "unit":
        return value === undefined;
      case "null":
        return value === null;
      case "bool":
        return typeof value === "boolean";
      case "str":
        return typeof value === "string";
      case "enum":
        return types.enumDef(ty.def).variants.some((variant) => variant === value);
      case "newtype":
        return this.conforms(value, types.get(types.newtype(ty.def).base)) || typeof value === "string";
      case "cap":
        return this.conforms(value, types.get(ty.inner));
      case "option":
        return value === (ty.absent === "null" ? null : undefined) || this.conforms(value, types.get(ty.inner));
      case "array":
        return Array.isArray(value);
      case "fixed":
        return Array.isArray(value) && value.length === ty.len;
      case "tuple":
        return Array.isArray(value) && value.length === ty.elems.length;
      case "object":
        return typeof value === "object" && types.shape(ty.shape).fields.every(({ name, optional, ty: field }) => record(value)[name] !== undefined || optional || ["option", "unit", "param"].includes(types.get(field).kind));
      case "union": {
        const { discriminant, variants } = types.unionDef(ty.def);
        return typeof value === "object" && variants.some(({ tag }) => record(value)[discriminant] === tag);
      }
      case "fn":
        return typeof value === "function";
      case "never":
      case "error":
        return false;
      default:
        return isNumeric(ty) ? typeof value === "number" && (ty.kind === "float" || Number.isInteger(value)) : true;
    }
  }
}

function cellPlace(cell: Cell): Place {
  return {
    get: () => {
      if (cell.value === NO_VALUE) throw new Malformed("a local is read before it has a value");
      return cell.value;
    },
    set: (value) => {
      cell.value = value;
    },
  };
}

function propertyPlace(object: Record<string, unknown>, name: string): Place {
  return {
    get: () => object[name],
    set: (value) => {
      object[name] = value;
    },
  };
}

function elementPlace(items: unknown[], at: number): Place {
  return {
    get: () => items[at],
    set: (value) => {
      if (at < 0 || at > items.length) throw new Trap("an index outside of the array");
      items[at] = value;
    },
  };
}

/** What the guest runner observes, for the functions `names`. A fault of the HIR is thrown. */
export function observe(program: HirProgram, types: TypeInterner, { probes }: HeadlessCase, names: readonly string[]): readonly Observation[] {
  const evaluator = new Evaluator(program, types);
  const seen: Observation[] = [];
  const during = (name: string, run: () => void): boolean => {
    const flush = (): void => void seen.push(...evaluator.logs.splice(0).map((text) => ({ kind: "log" as const, fn: name, text })));
    try {
      run();
      return true;
    } catch (error) {
      flush();
      if (error instanceof Malformed) throw new Error(`${name}: ${error.message}`);
      seen.push({ kind: "trap", fn: name, message: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      flush();
    }
  };
  if (!during(INIT, () => evaluator.initialise())) return seen;
  for (const name of names) {
    let result: unknown;
    if (!during(name, () => void (result = fn(evaluator.exported(name))()))) continue;
    seen.push({ kind: "result", fn: name, text: canon(result) });
    for (const probe of probes) seen.push({ kind: "probe", fn: name, name: probe, text: canon(evaluator.exported(probe)) });
  }
  return seen;
}
