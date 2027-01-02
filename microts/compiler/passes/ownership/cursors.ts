/**
 * Locals and parameters that get one value after another and are only looked at: the best
 * element so far, the node a walk has reached, an argument with another value in its place.
 *
 *   let at = state.top                        let at: &T; at = ref state.top
 *   loop { … &at.value …; at = at.next }      loop { … &at.value …; at = ref at.next }
 *
 * The local becomes a reference, and each assignment from a place binds it to the place. A
 * value an expression makes, and one whose place goes out of scope before the local, has a
 * local of its own that the reference names:
 *
 *   values = []                               made = []; values = ref made
 *
 * No read can see a difference. The local is never written through, so what a read of it finds
 * is what the place held when it was bound, as long as nothing writes the place while this
 * binding is in use. `conflicting` asks that of every binding with the rules of Rust for
 * references: a write, a move, a mutable borrow or a call that receives the storage for
 * writing, at a statement after which the local or a reference derived from it is used, is a
 * conflict, and with a conflict the local stays a value. A binding ends where the next one is
 * made, and the local that holds the made values is written only right before a new binding.
 *
 * A reference costs a copy where the body gives the value on, and a value costs one where it
 * is read from a place that keeps it. The local has the cheaper form: see copy-cost.ts.
 */

import type { FnId, MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { Binding, MirBlock, MirStmt, Place, Rvalue } from "../../mir/nodes.ts";
import { forEachStmt, rvalueOf } from "../../mir/visit.ts";
import { isNonData } from "../../types/ty.ts";
import { PlaceLiveness } from "../../mir/dataflow-live.ts";
import { accessesOf, storageModel } from "./access.ts";
import { readAhead } from "./ahead.ts";
import { Aliases } from "./alias.ts";
import { type Body, localPlace, newLocal, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import { copiesBecauseOf, isCheaper } from "./copy-cost.ts";
import { Edits, letValue, rebase, statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import type { Flow } from "./flow.ts";
import { Flows } from "./flows.ts";
import { Layout, type Position } from "./layout.ts";
import { takeOwnership } from "./own.ts";
import { readsHanded } from "./returns.ts";

type Assign = Extract<MirStmt, { readonly kind: "assign" }>;

/** The locals of a body in the phase "repr-selected" that are assigned as a whole, one time at least from a place, and otherwise only read. */
export function cursorsIn(cx: OwnershipContext, body: Body, effects: CallEffects): ReadonlySet<MirLocalId> {
  const { fn, block } = body;
  const assigned = new Set<MirLocalId>();
  const fromPlace = new Set<MirLocalId>(fn.params);
  const values = new Set<MirLocalId>(fn.params);
  const visited = statements(block);
  for (const stmt of visited) {
    const local = storedLocal(stmt);
    if (local === null) continue;
    if (stmt.kind === "let") values.add(local);
    else assigned.add(local);
    if (sourceOf(stmt) !== null || rvalueOf(stmt)?.kind === "take") fromPlace.add(local);
  }
  const holdsValue = (local: MirLocalId) => {
    const { binding, ty } = fn.locals.get(local);
    return values.has(local) && fromPlace.has(local) && binding === "value" && !cx.copyable(ty) && !isNonData(cx.types.get(ty));
  };
  const cursors = new Set([...assigned].filter(holdsValue));
  if (cursors.size === 0) return cursors;
  const aliases = new Aliases(cx, body);
  const taken: { readonly stmt: MirStmt; readonly place: Place; readonly root: MirLocalId }[] = [];
  for (const stmt of visited) {
    cx.work.count(1);
    for (const { storage: { place }, effect, exclusive } of accessesOf(cx, body, aliases, stmt)) {
      const root = exclusive ? rootLocal(place) : null;
      if (root === null || !cursors.has(root)) continue;
      if (rvalueOf(stmt)?.kind === "take") taken.push({ stmt, place, root });
      else if (!(effect === "write" && storedLocal(stmt) === root)) cursors.delete(root);
    }
  }
  const open = taken.filter(({ root }) => cursors.has(root));
  if (open.length === 0) return cursors;
  // A read gives the same value as a `take`. What it leaves behind is different, which shows where the place is read before the local has another value.
  const model = storageModel(body, effects, (stmt) => accessesOf(cx, body, aliases, stmt));
  const liveness = new PlaceLiveness(fn, block, model, open.map(({ place }) => place), [], cx.work);
  for (const { stmt, place, root } of open) if (liveness.afterValue(stmt, place)) cursors.delete(root);
  return cursors;
}

/** The local the statement gives a value as a whole, by a declaration without a value too. */
function storedLocal(stmt: MirStmt): MirLocalId | null {
  if (stmt.kind === "let") return stmt.local;
  return stmt.kind === "assign" && stmt.place.proj.length === 0 ? rootLocal(stmt.place) : null;
}

/** The place the value is read from. */
function sourceOf(stmt: MirStmt): Place | null {
  const value = rvalueOf(stmt);
  return value?.kind === "use" && value.value.kind !== "const" ? value.value.place : null;
}

/** Makes references of the locals, and returns the one that stands for each: a parameter keeps the value it is passed. */
export function followPlaces(cx: OwnershipContext, body: Body, cursors: ReadonlySet<MirLocalId>): ReadonlyMap<MirLocalId, MirLocalId> {
  const { fn, block } = body;
  const names = new Map<MirLocalId, MirLocalId>();
  if (cursors.size === 0) return names;
  const starts: MirStmt[] = [];
  for (const cursor of cursors) {
    const { name, ty, span } = fn.locals.get(cursor);
    if (!fn.params.includes(cursor)) names.set(cursor, cursor);
    else {
      const start = letValue(fn, name, ty, rv.use(op.read(localPlace(fn, cursor))), span);
      rebase(fn, block, localPlace(fn, cursor), start.local);
      starts.push(start);
      names.set(cursor, start.local);
    }
  }
  block.stmts.unshift(...starts);
  const locals = new Set(names.values());
  const aliases = new Aliases(cx, body);
  for (const stmt of statements(block)) {
    const value = rvalueOf(stmt);
    const root = value?.kind === "take" ? rootLocal(aliases.resolve(value.place).place) : null;
    if (value?.kind !== "take" || root === null || !locals.has(root)) continue;
    if (stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval") stmt.value = rv.use(op.read(value.place));
  }
  bindEach(cx, body, locals);
  return names;
}

function bindEach(cx: OwnershipContext, body: Body, locals: ReadonlySet<MirLocalId>): void {
  const { fn, block } = body;
  const aliases = new Aliases(cx, body);
  const layout = new Layout(fn, block);
  const edits = new Edits();
  const made = new Map<MirLocalId, MirLocalId>();
  const stores = new Map<MirLocalId, MirStmt[]>();
  for (const stmt of layout.statements) {
    const local = storedLocal(stmt);
    if (local === null || !locals.has(local) || rvalueOf(stmt) === null) continue;
    const known = stores.get(local);
    if (known === undefined) stores.set(local, [stmt]);
    else known.push(stmt);
  }
  /** What the place is in is in scope wherever the declaration is. A reference can name what another one of `locals` names, and not what that one has made. */
  const outlives = (place: Place, stmt: MirStmt, declaration: Position, open: readonly MirLocalId[]): boolean =>
    aliases.at(place, stmt).every(({ place: { base } }) => {
      if (base.kind !== "local" || open.includes(base.local)) return true;
      if (!locals.has(base.local)) return layout.isAround(base.local, declaration);
      return (stores.get(base.local) ?? []).every((store) => {
        const source = sourceOf(store);
        return source !== null && outlives(source, store, declaration, [...open, base.local]);
      });
    });
  /** The statements that bind the local to the value, which the statement has read or made. */
  const binding = (local: MirLocalId, stmt: MirStmt, value: Rvalue): readonly MirStmt[] => {
    const { span } = stmt;
    const declaration = layout.declarationOf(local);
    const target = localPlace(fn, local);
    const source = value.kind === "use" && value.value.kind !== "const" ? value.value.place : null;
    if (source !== null && declaration !== undefined && outlives(source, stmt, declaration, [local])) return [{ kind: "assign", place: target, value: rv.ref(source), span }];
    let holder = made.get(local);
    if (holder === undefined) made.set(local, (holder = newLocal(fn, { name: "made", ty: target.ty, span })));
    const held = localPlace(fn, holder);
    const store: Assign = { kind: "assign", place: held, value, span };
    return [store, { kind: "assign", place: target, value: rv.ref(held), span }];
  };
  const declarations: Extract<MirStmt, { readonly kind: "let" }>[] = [];
  for (const stmt of layout.statements) {
    const local = storedLocal(stmt);
    if (local === null || !locals.has(local)) continue;
    if (stmt.kind === "let") declarations.push(stmt);
    if (stmt.kind === "assign") edits.replace(stmt, binding(local, stmt, stmt.value));
  }
  for (const stmt of declarations) {
    const { local, value, span } = stmt;
    const first = value === null ? [] : binding(local, stmt, value);
    const holder = made.get(local);
    edits.replace(stmt, [...(holder === undefined ? [] : [declare(holder, span)]), declare(local, span), ...first]);
  }
  edits.apply(block);
  for (const local of locals) {
    setBinding(fn, local, "ref");
    fn.locals.get(local).mutable = false;
  }
}

function declare(local: MirLocalId, span: MirStmt["span"]): MirStmt {
  return { kind: "let", local, value: null, span };
}

/** A body in one of the two forms, and the local that stands for each cursor in it. */
interface Form {
  readonly body: Body;
  readonly names: ReadonlyMap<MirLocalId, MirLocalId>;
}

/**
 * Takes the references from the cursors of the function that have to hold values after all,
 * and returns these. The function then has the form without them. `original` gives a new copy
 * of its body before `normalise`, which brings a body into the form with the given cursors.
 * What the calls of the body do with their arguments is known, as the bindings of the
 * parameters are.
 */
export function settleCursors(cx: OwnershipContext, effects: CallEffects, id: FnId, original: () => Body, normalise: Normalise): ReadonlySet<MirLocalId> {
  const all = new Set<MirLocalId>();
  for (;;) {
    const cursors = cx.cursorsOf(id);
    if (cursors.size === 0) break;
    const refused = refusedCursors(cx, effects, cursors, (kept) => formOf(cx, effects, original(), kept, normalise));
    if (refused.size === 0) break;
    cx.setCursors(id, new Set([...cursors].filter((cursor) => !refused.has(cursor))));
    for (const cursor of refused) {
      all.add(cursor);
      if (cx.program.fns.get(id).params.includes(cursor)) setBinding(cx.program.fns.get(id), cursor, "value");
    }
  }
  if (all.size > 0) {
    const body = original();
    const { params, locals } = cx.program.fns.get(id);
    normalise(cx, body, effects, cx.cursorsOf(id));
    for (const param of params) setBinding(body.fn, param, locals.get(param).binding);
    cx.program.fns.set(id, body.fn);
  }
  return all;
}

type Normalise = (cx: OwnershipContext, body: Body, effects: CallEffects, cursors: ReadonlySet<MirLocalId>) => ReadonlyMap<MirLocalId, MirLocalId>;

/**
 * The form with the cursors of `kept` as references, where the parameters are passed as they
 * are at the moment. Without any, every parameter that holds a value is passed by value: what
 * the body gives on of it can leave it then, and params.ts passes it so where that saves a
 * copy. A reference in the way of that has to be better than the best the values can do.
 */
function formOf(cx: OwnershipContext, effects: CallEffects, body: Body, kept: ReadonlySet<MirLocalId>, normalise: Normalise): Form {
  const { id, params, locals } = cx.program.fns.get(body.fn.id);
  const passed = new Map<MirLocalId, Binding>(params.map((param) => [param, kept.size === 0 && body.fn.locals.get(param).binding === "value" ? "value" : locals.get(param).binding]));
  const names = normalise(cx, body, effects, kept);
  for (const [param, binding] of passed) setBinding(body.fn, param, binding);
  return { body, names: kept.size > 0 ? names : new Map([...cx.cursorsOf(id)].map((cursor) => [cursor, cursor])) };
}

/**
 * The cursors that are refused in the form that has all of them. The copy a caller would have
 * to make for a parameter that is passed by value is not in sight here, so a lent one stays
 * a reference when no copy is made through it.
 */
function refusedCursors(cx: OwnershipContext, effects: CallEffects, cursors: ReadonlySet<MirLocalId>, form: (kept: ReadonlySet<MirLocalId>) => Form): ReadonlySet<MirLocalId> {
  const lent = form(cursors);
  const flow = settledFlow(cx, effects, lent.body);
  const refused = conflicting(cx, lent, flow);
  if (refused.size > 0) return refused;
  const { params, locals } = lent.body.fn;
  const localsOf = ({ names }: Form, group: readonly MirLocalId[]) => new Set(group.flatMap((cursor) => names.get(cursor) ?? []));
  const isPassed = (cursor: MirLocalId) => params.includes(cursor) && locals.get(cursor).binding === "ref";
  const open = related(lent, flow).map((group) => ({ group, cost: copiesBecauseOf(cx, lent.body, flow, localsOf(lent, group)) })).filter(({ group, cost }) => cost.most > 0 || !group.some(isPassed));
  if (open.length === 0) return refused;
  const owned = form(new Set());
  const values = settledFlow(cx, effects, owned.body);
  for (const { group, cost } of open) {
    if (!isCheaper(cost, copiesBecauseOf(cx, owned.body, values, localsOf(owned, group)))) for (const cursor of group) refused.add(cursor);
  }
  return refused;
}

/** The cursors in groups: one that is bound to what another one names saves its copy only together with that one. */
function related({ body, names }: Form, flow: Flow): readonly (readonly MirLocalId[])[] {
  let groups: (readonly MirLocalId[])[] = [];
  const cursors = new Map([...names].map(([cursor, local]) => [local, cursor]));
  for (const [cursor, local] of names) {
    const sources = flow.aliases.all(localPlace(body.fn, local)).flatMap(({ via }) => via.flatMap((other) => cursors.get(other) ?? []));
    const members = new Set([cursor, ...sources]);
    const joined = groups.filter((group) => group.some((other) => members.has(other)));
    groups = [...groups.filter((group) => !joined.includes(group)), [...new Set([...joined.flat(), ...members])]];
  }
  return groups;
}

/** The body after the steps that decide which reference owns its value. */
function settledFlow(cx: OwnershipContext, effects: CallEffects, body: Body): Flow {
  const flows = new Flows(cx, body, effects);
  takeOwnership(cx, body, flows);
  readAhead(cx, body, flows);
  return flows.now;
}

/** The cursors with a binding the borrow rules refuse. Where the one to blame is not known, all of them are. */
function conflicting(cx: OwnershipContext, { body, names }: Form, flow: Flow): Set<MirLocalId> {
  const { fn } = body;
  const refused = new Set<MirLocalId>();
  const through = [...names].map(([cursor, local]) => ({ cursor, local, via: new Set(flow.aliases.all(localPlace(fn, local)).flatMap(({ via }) => via)) }));
  for (const { stmt, loan, against } of flow.conflicts()) {
    const named = new Set([loan.storage, ...against.map(({ storage }) => storage)].flatMap(({ via }) => via));
    for (const { cursor, local, via } of through) {
      if (named.has(local) || loan.local === local || (via.has(loan.local) && flow.isInUse(local, stmt))) refused.add(cursor);
    }
  }
  for (const { via } of readsHanded(cx, body, flow)) for (const { cursor, local } of through) if (via.includes(local)) refused.add(cursor);
  return refused;
}

/** The body binds the local somewhere. */
export function isBoundIn(block: MirBlock, local: MirLocalId): boolean {
  let found = false;
  forEachStmt(block, (stmt) => void (found ||= stmt.kind === "assign" && stmt.value.kind === "ref" && storedLocal(stmt) === local));
  return found;
}
