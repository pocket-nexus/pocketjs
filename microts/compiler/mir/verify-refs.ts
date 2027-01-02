// Ids: every entry sits at the position its id names, and every reference leads to an
// entry. The other rules look entries up without a test of their own, so the verifier
// stops after this stage when a reference is dangling.

import { unreachable } from "../support/assert.ts";
import type { AnyId, FnId, IdMap, IndexVec, LabelId } from "../support/ids.ts";
import type { CellEquals, CellKind, DepKey, MirFn, MirProgram, MirStmt, MirWait, Place, RetRef, RtStatic, Rvalue } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachDeclaredLocal, forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

export function checkIds(cx: VerifyContext): void {
  const { program } = cx;
  const { types } = program;
  checkPositions(cx, "capability", program.caps);
  checkPositions(cx, "unit", program.units);
  checkPositions(cx, "cell", program.cells);
  checkPositions(cx, "reaction", program.reactions);
  checkPositions(cx, "task", program.tasks);
  checkPositions(cx, "handler", program.handlers);
  checkPositions(cx, "function", program.fns);
  checkPositions(cx, "static", program.statics);
  checkPositions(cx, "sum", types.sums);
  checkKeys(cx, "struct", types.structs, (def) => def.shape);
  checkKeys(cx, "enum", types.enums, (def) => def.def);
  checkKeys(cx, "union", types.unions, (def) => def.def);
  checkKeys(cx, "newtype", types.newtypes, (def) => def.def);
}

function checkPositions<I extends AnyId>(cx: VerifyContext, what: string, table: IndexVec<I, { readonly id: I; readonly name: string }>): void {
  for (const [position, { id, name }] of table.entries()) {
    if (id !== position) cx.report("table-id", `the ${what} "${name}" has the id ${id} at the position ${position}`);
  }
}

function checkKeys<I extends AnyId, T extends { readonly name: string }>(cx: VerifyContext, what: string, table: IdMap<I, T>, idIn: (def: T) => I): void {
  for (const [key, def] of table) {
    if (idIn(def) !== key) cx.report("table-id", `the ${what} "${def.name}" has the id ${idIn(def)} under the key ${key}`);
  }
}

/** References of the tables and of every function body. Those inside types are the concern of verify-types.ts. */
export function checkReferences(cx: VerifyContext): void {
  checkTableReferences(new References(cx, null));
  for (const fn of cx.program.fns) checkFnReferences(new References(cx, fn), fn);
}

interface Table<I extends AnyId> {
  has(id: I): boolean;
}

class References {
  stmt: MirStmt | null = null;
  readonly program: MirProgram;

  constructor(
    private readonly cx: VerifyContext,
    private readonly fn: MirFn | null,
  ) {
    this.program = cx.program;
  }

  /** `from` says what holds the reference. */
  need<I extends AnyId>(table: Table<I>, id: I | null, what: string, from: string): void {
    if (id !== null && !table.has(id)) this.cx.report("dangling-id", `${from} refers to the ${what} ${id}, which does not exist`, this.fn, this.stmt);
  }

  fnRef(id: FnId | null, from: string): void {
    this.need(this.program.fns, id, "function", from);
  }

  label(id: LabelId, count: number): void {
    const issued = Number.isInteger(id) && id >= 0 && id < count;
    if (!issued) this.cx.report("dangling-id", `the label ${id} is not one of the ${count} labels of the function`, this.fn, this.stmt);
  }
}

function checkTableReferences(refs: References): void {
  const { program } = refs;
  const { caps, units, cells, reactions, tasks, handlers } = program;
  for (const { name, kind } of caps) if (kind.kind === "unit") refs.need(units, kind.unit, "unit", `the capability "${name}"`);
  for (const unit of units) {
    const from = `the unit "${unit.name}"`;
    refs.need(units, unit.lexical, "unit", from);
    refs.need(cells, unit.link, "cell", from);
    refs.need(caps, unit.cap, "capability", from);
    for (const cell of unit.cells) refs.need(cells, cell, "cell", from);
    for (const reaction of unit.reactions) refs.need(reactions, reaction, "reaction", from);
    for (const task of unit.tasks) refs.need(tasks, task, "task", from);
    for (const site of unit.children) {
      refs.need(units, site.unit, "unit", from);
      refs.need(reactions, site.controller, "reaction", from);
    }
    refs.fnRef(unit.setup, from);
    refs.fnRef(unit.dispose, from);
  }
  for (const cell of cells) {
    const from = `the cell "${cell.name}"`;
    refs.need(units, cell.unit, "unit", from);
    checkCellKind(refs, cell.kind, from);
  }
  for (const reaction of reactions) {
    const from = `the reaction "${reaction.name}"`;
    const keys: readonly DepKey[] = [...reaction.mayRead, ...reaction.mayWrite];
    refs.need(units, reaction.unit, "unit", from);
    refs.fnRef(reaction.body, from);
    refs.fnRef(reaction.refresh, from);
    for (const key of keys) refs.need(cells, key.cell, "cell", from);
  }
  for (const task of tasks) {
    const from = `the task "${task.name}"`;
    refs.need(units, task.unit, "unit", from);
    refs.fnRef(task.fn, from);
    refs.need(program.types.sums, task.state, "sum", from);
    refs.need(cells, task.cell, "cell", from);
    refs.fnRef(task.resume, from);
  }
  for (const handler of handlers) {
    refs.need(units, handler.unit, "unit", `the handler "${handler.name}"`);
    refs.fnRef(handler.fn, `the handler "${handler.name}"`);
  }
  for (const extern of program.externs) {
    refs.need(caps, extern.cap, "capability", `the extern module "${extern.name}"`);
    for (const fn of extern.fns) refs.fnRef(fn, `the extern module "${extern.name}"`);
  }
  for (const entry of program.exports) {
    if (entry.kind === "state") refs.need(cells, entry.cell, "cell", `the export "${entry.name}"`);
    else refs.fnRef(entry.fn, `the export "${entry.name}"`);
  }
  const { init, unmount, runReaction, runHandler, resumeTask } = program.entry;
  for (const fn of [init, unmount, runReaction, runHandler, resumeTask]) refs.fnRef(fn, "the entry table");
}

function checkCellKind(refs: References, kind: CellKind, from: string): void {
  const equals = (how: CellEquals) => refs.fnRef(how.kind === "fn" ? how.fn : null, from);
  switch (kind.kind) {
    case "signal":
      return equals(kind.equals);
    case "memo":
      equals(kind.equals);
      return refs.need(refs.program.reactions, kind.reaction, "reaction", from);
    case "computed":
    case "reactionState":
      return refs.need(refs.program.reactions, kind.reaction, "reaction", from);
    case "ref":
    case "reactive":
    case "plain":
    case "prop":
    case "node":
    case "link":
    case "rowItem":
      return;
    default:
      return unreachable(kind, "cell kind");
  }
}

function checkFnReferences(refs: References, fn: MirFn): void {
  for (const param of fn.params) refs.need(fn.locals, param, "local", "the parameter list");
  for (const use of fn.caps) refs.need(refs.program.caps, use.cap, "capability", "the capability list");
  if (fn.retRef !== null) checkRetRef(refs, fn, fn.retRef);
  if (fn.body === null) return;
  forEachStmt(fn.body, (stmt) => {
    refs.stmt = stmt;
    // The walk over places looks up the bindings of the locals a match or an unwrap binds.
    let declared = true;
    forEachDeclaredLocal(stmt, (local) => {
      refs.need(fn.locals, local, "local", "a declaration");
      declared &&= fn.locals.has(local);
    });
    const label = labelOf(stmt);
    if (label !== null) refs.label(label, fn.labelCount);
    if (declared) forEachPlace(stmt, fn, (place) => checkPlace(refs, fn, place));
    const value = rvalueOf(stmt);
    if (value !== null) checkRvalue(refs, value);
  });
}

function checkRetRef(refs: References, { locals }: MirFn, retRef: RetRef): void {
  const from = "the returned reference";
  switch (retRef.kind) {
    case "param":
      return refs.need(locals, retRef.local, "local", from);
    case "cap":
      return refs.need(refs.program.caps, retRef.cap, "capability", from);
    default:
      return unreachable(retRef, "reference result");
  }
}

/** The label a statement declares or jumps to. */
function labelOf(stmt: MirStmt): LabelId | null {
  switch (stmt.kind) {
    case "loop":
    case "forRange":
    case "forEach":
    case "block":
    case "break":
    case "continue":
      return stmt.label;
    case "let":
    case "assign":
    case "eval":
    case "if":
    case "match":
    case "unwrap":
    case "sortBy":
    case "return":
    case "trap":
    case "note":
      return null;
    default:
      return unreachable(stmt, "statement");
  }
}

/** The operands nested in the place have places of their own, which the caller's walk visits. */
function checkPlace(refs: References, fn: MirFn, { base, proj }: Place): void {
  const { cells, caps, statics } = refs.program;
  switch (base.kind) {
    case "local":
      refs.need(fn.locals, base.local, "local", "a place");
      break;
    case "cell":
      refs.need(cells, base.cell, "cell", "a place");
      break;
    case "cap":
      refs.need(caps, base.cap, "capability", "a place");
      break;
    case "static":
      refs.need(statics, base.static, "static", "a place");
      break;
    default:
      return unreachable(base, "place base");
  }
  for (const step of proj) if (step.kind === "cell") refs.need(cells, step.cell, "cell", "a projection");
}

function checkRvalue(refs: References, value: Rvalue): void {
  for (const fn of calleesOf(value)) refs.fnRef(fn, "a call");
  if (value.kind === "rt") for (const arg of value.statics) checkStatic(refs, arg);
}

function checkStatic(refs: References, arg: RtStatic): void {
  const from = "a static argument";
  const { program } = refs;
  switch (arg.kind) {
    case "cell":
      return refs.need(program.cells, arg.cell, "cell", from);
    case "reaction":
      return refs.need(program.reactions, arg.reaction, "reaction", from);
    case "unit":
      return refs.need(program.units, arg.unit, "unit", from);
    case "task":
      return refs.need(program.tasks, arg.task, "task", from);
    case "handler":
      return refs.need(program.handlers, arg.handler, "handler", from);
    case "static":
      return refs.need(program.statics, arg.static, "static", from);
    // `calleesOf` gives the functions.
    case "fn":
    case "name":
    case "int":
      return;
    default:
      return unreachable(arg, "static argument");
  }
}

/** The functions one rvalue names: a callee, `until` predicates, function arguments of a runtime operation. */
export function calleesOf(value: Rvalue): readonly FnId[] {
  switch (value.kind) {
    case "call":
      return [value.fn];
    case "await":
      return predicatesOf(value.wait);
    case "rt":
      return value.statics.flatMap((arg) => (arg.kind === "fn" ? [arg.fn] : []));
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return [];
    default:
      return unreachable(value, "rvalue");
  }
}

function predicatesOf(wait: MirWait): readonly FnId[] {
  switch (wait.kind) {
    case "until":
      return [wait.fn];
    case "all":
    case "any":
      return wait.members.flatMap(predicatesOf);
    case "frames":
    case "after":
    case "task":
    case "join":
    case "flush":
    case "animation":
    case "request":
      return [];
    default:
      return unreachable(wait, "wait");
  }
}
