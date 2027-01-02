/**
 * Module state. Each source module is one singleton unit of the kind "module". Its cells
 * are the module-level bindings and the variables of its top-level statements that several
 * closures share (the promoted variables of the closure analysis). They are plain storage,
 * accessed "raw": nothing observes a module-level binding of this kind.
 *
 * `setup` gives a default value to every cell that code can read before its initialiser
 * ran, where the type has one: JavaScript throws there, and the output continues with the
 * default. `entry.init` runs the setup of every module, then the top-level statements of
 * the modules in evaluation order.
 *
 * A binding that stands for a function (`staticGlobal`) has no cell.
 */

import type { AliasFacts, StorageName } from "../analysis/alias-facts.ts";
import type { ClosureFacts } from "../analysis/closure-facts.ts";
import type { HirExpr, HirModule, HirProgram, HirStmt } from "../hir/nodes.ts";
import { type HirVisitor, walkExpr, walkFn, walkStmt } from "../hir/visit.ts";
import { rv } from "../mir/construct.ts";
import type { MirBuilder } from "../mir/builder.ts";
import type { FnBuilder } from "../mir/fn-builder.ts";
import type { Place } from "../mir/nodes.ts";
import { bug } from "../support/assert.ts";
import { type CellId, type DefId, type FnId, IdMap, type LocalId, type ModuleId, type UnitId } from "../support/ids.ts";
import { pascalCase, UniqueNames } from "../analysis/names.ts";
import type { TypeLowering } from "./types.ts";
import { unsupported } from "./unsupported.ts";

export class ModuleState {
  private readonly units = new IdMap<ModuleId, UnitId>();
  private readonly globals = new IdMap<DefId, CellId>();
  private readonly locals = new IdMap<LocalId, CellId>();
  private readonly names = new IdMap<CellId, StorageName>();

  constructor(
    private readonly b: MirBuilder,
    private readonly program: HirProgram,
    private readonly closures: ClosureFacts,
    private readonly alias: AliasFacts,
    private readonly tys: TypeLowering,
  ) {}

  // Access from code

  /** The storage of a module-level binding. */
  global(f: FnBuilder, def: DefId): Place {
    return this.storage(f, this.cellOf(def));
  }

  /** The storage of a promoted variable. */
  promoted(f: FnBuilder, local: LocalId): Place {
    return this.storage(f, this.locals.tryGet(local) ?? bug(`the variable "${this.program.locals.get(local).name}" has no cell`));
  }

  /** The binding or variable whose storage the cell is. */
  nameOf(cell: CellId): StorageName | null {
    return this.names.tryGet(cell) ?? null;
  }

  cellOf(def: DefId): CellId {
    const cell = this.globals.tryGet(def);
    if (cell !== undefined) return cell;
    const { kind, name } = this.program.defs.get(def);
    return kind === "externGlobal" ? unsupported(`the extern variable "${name}"`) : bug(`the module-level binding "${name}" has no cell`);
  }

  private storage(f: FnBuilder, cell: CellId): Place {
    return f.cell(cell, f.singleton(this.b.cells.get(cell).unit), "raw");
  }

  // Construction

  /** Makes the units and the cells. */
  declare(): void {
    const names = new UniqueNames();
    const sources = [...this.program.modules].filter(({ kind }) => kind === "source");
    for (const module of sources) {
      const span = module.init === null ? undefined : this.program.defs.get(module.init).span;
      const unit = this.b.declareUnit({
        name: names.issue(pascalCase(module.name, "Module")),
        kind: "module",
        lexical: null,
        storage: { kind: "singleton" },
        ...(span === undefined ? {} : { origin: { def: module.init, span } }),
      });
      this.units.set(module.id, unit);
      for (const id of module.items) this.declareGlobal(unit, id);
    }
    for (const local of this.closures.promoted) this.declarePromoted(local);
  }

  /** Defines the functions of the units and the entry function. */
  define(moduleInit: (def: DefId) => FnId): FnId {
    const { b, program } = this;
    const early = readEarly(program, this.closures);
    const setups: FnId[] = [];
    for (const module of program.modules) {
      const unit = this.units.tryGet(module.id);
      if (unit === undefined) continue;
      const { name } = b.units.get(unit);
      const ty = b.interner.unitref(unit);
      const setup = b.addFn({ name: `${name}.setup`, role: "unit-setup", ret: ty }, (f) => {
        for (const cell of this.withDefault(module, early)) {
          const place = this.storage(f, cell);
          f.assign(place, rv.rt("val.default", [], place.ty));
        }
        f.ret(f.singleton(unit));
      });
      const dispose = b.addFn({ name: `${name}.dispose`, role: "unit-dispose", params: [{ name: "self", ty }], ret: b.interner.unit }, (f) => f.ret());
      b.defineUnit(unit, { setup, dispose });
      setups.push(setup);
    }
    const inits = [...program.modules].flatMap(({ kind, init }) => (kind === "source" && init !== null ? [moduleInit(init)] : []));
    return b.addFn({ name: "init", role: "entry", ret: b.interner.unit }, (f) => {
      for (const fn of [...setups, ...inits]) f.eval(rv.call(fn));
      f.ret();
    });
  }

  private declareGlobal(unit: UnitId, id: DefId): void {
    const def = this.program.defs.get(id);
    if (def.kind !== "global" || this.closures.staticGlobal(id) !== null || this.alias.modulePlace(id) !== null) return;
    const cell = this.b.addCell({ name: def.name, unit, ty: this.tys.global(id), kind: { kind: "plain" }, span: def.span });
    this.globals.set(id, cell);
    this.names.set(cell, { kind: "global", def: id });
  }

  private declarePromoted(id: LocalId): void {
    const { name, owner, span } = this.program.locals.get(id);
    const def = this.program.defs.get(owner);
    if (def.kind !== "fn" || def.role !== "module-init") return unsupported(`the shared variable "${name}" of a component`, span);
    const unit = this.units.get(def.module);
    const cell = this.b.addCell({ name, unit, ty: this.tys.local(id), kind: { kind: "plain" }, span });
    this.locals.set(id, cell);
    this.names.set(cell, { kind: "local", local: id });
  }

  /** The cells of a module that `setup` fills. A promoted variable can be read above its declaration by a hoisted function. */
  private withDefault(module: HirModule, early: ReadonlySet<DefId>): readonly CellId[] {
    const globals = module.items.flatMap((id) => (early.has(id) ? [this.globals.tryGet(id)] : []));
    const promoted = this.closures.promoted.flatMap((id) => (this.program.locals.get(id).owner === module.init ? [this.locals.tryGet(id)] : []));
    return [...globals, ...promoted].flatMap((cell) => (cell !== undefined && this.tys.facts.defaultable(this.b.cells.get(cell).ty) ? [cell] : []));
  }
}

/**
 * The module-level bindings some code can read before their initialiser ran. A top-level
 * statement reads what it mentions, and what the functions it mentions read, directly or
 * through others: a function that is stored and called by a later statement counts where
 * it is mentioned first.
 */
function readEarly(program: HirProgram, closures: ClosureFacts): ReadonlySet<DefId> {
  const early = new Set<DefId>();
  const initialised = new Set<DefId>();
  const visited = new Set<DefId>();
  const fn = (id: DefId): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const def = program.defs.get(id);
    if (def.kind === "fn") walkFn(def, visitor);
  };
  const mention = (expr: HirExpr): void => {
    if (expr.kind === "fnRef" || expr.kind === "lambda") return fn(expr.def);
    if (expr.kind !== "global") return;
    const bound = closures.staticGlobal(expr.def);
    if (bound !== null && bound.kind !== "param") return fn(bound.def);
    if (!initialised.has(expr.def)) early.add(expr.def);
  };
  const visitor: HirVisitor = { enterExpr: mention };
  const statement = (stmt: HirStmt): void => {
    if (stmt.kind !== "globalInit") return walkStmt(stmt, visitor);
    walkExpr(stmt.value, visitor);
    initialised.add(stmt.def);
  };
  for (const { init } of program.modules) {
    const def = init === null ? null : program.defs.get(init);
    if (def?.kind === "fn") for (const stmt of def.body.stmts) statement(stmt);
  }
  for (const [id, def] of program.defs.entries()) if (def.kind === "global" && !initialised.has(id)) early.add(id);
  return early;
}
