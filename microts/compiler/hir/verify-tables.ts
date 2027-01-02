// The tables of a program: ids, references between entries, signatures and declared types.

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId, ModuleId, TyId } from "../support/ids.ts";
import { type Graph, stronglyConnectedComponents } from "../support/graph.ts";
import type { HirDef, HirFnDef, HirFnRole, HirModule } from "./nodes.ts";
import type { VueSfcInfo } from "./ops-vue.ts";
import type { VerifyContext } from "./verify-context.ts";

/**
 * Checks the tables and returns whether the functions can be checked: with an id that is
 * not in its table, or a parent chain without an end, the scopes of a body are unknown.
 */
export function verifyTables(cx: VerifyContext): boolean {
  const before = cx.issues.length;
  checkIds(cx);
  checkReferences(cx);
  if (cx.issues.length > before) return false;

  for (const def of cx.program.defs) checkDef(cx, def);
  for (const local of cx.program.locals) {
    const owner = cx.fnAt(local.owner);
    if (owner === null) cx.report("local-table", { kind: "program" }, local.span, `local ${local.name}#${local.id}: the owner is a function`);
    else cx.usable(local.ty, cx.scopeOf(owner).enclosing, { kind: "def", def: owner.id }, local.span);
  }
  checkModules(cx);
  checkEntry(cx);
  return !cx.issues.some((issue) => issue.rule === "fn-parent" || issue.rule === "local-table");
}

function checkIds(cx: VerifyContext): void {
  const { modules, defs, locals } = cx.program;
  for (const [id, { name, id: own }] of modules.entries()) cx.whole("table-ids", own === id, `module ${name} at index ${id} has the id ${own}`);
  for (const [id, { name, id: own }] of defs.entries()) cx.whole("table-ids", own === id, `definition ${name} at index ${id} has the id ${own}`);
  for (const [id, { name, id: own }] of locals.entries()) cx.whole("table-ids", own === id, `local ${name} at index ${id} has the id ${own}`);
}

// ------------------------------------------------------------------------------------
// References between entries
// ------------------------------------------------------------------------------------

function checkReferences(cx: VerifyContext): void {
  const { modules, defs, locals, entry } = cx.program;
  const module = (id: ModuleId, where: string): void => cx.whole("dangling-id", modules.has(id), `${where} refers to module ${id}, which does not exist`);
  const def = (id: DefId, where: string): void => cx.whole("dangling-id", defs.has(id), `${where} refers to definition ${id}, which does not exist`);
  const local = (id: LocalId, where: string): void => cx.whole("dangling-id", locals.has(id), `${where} refers to local ${id}, which does not exist`);

  for (const m of modules) {
    const where = `module ${m.name}`;
    for (const id of m.items) def(id, where);
    for (const id of m.exports.values()) def(id, where);
    for (const id of m.imports) module(id, where);
    if (m.init !== null) def(m.init, where);
  }
  for (const d of defs) {
    const where = `definition ${d.name}`;
    if (d.kind === "typeParam") {
      def(d.owner, where);
      continue;
    }
    module(d.module, where);
    if (d.kind !== "fn") continue;
    if (d.parent !== null) def(d.parent, where);
    for (const id of d.typeParams) def(id, where);
    for (const param of d.params) local(param.local, where);
  }
  for (const l of locals) def(l.owner, `local ${l.name}`);
  module(entry.module, "the entry");
  if (entry.kind === "app") def(entry.component, "the entry");
}

// ------------------------------------------------------------------------------------
// Definitions
// ------------------------------------------------------------------------------------

function checkDef(cx: VerifyContext, def: HirDef): void {
  const subject = { kind: "def", def: def.id } as const;
  const noScope: ReadonlySet<DefId> = new Set();
  switch (def.kind) {
    case "fn":
      return checkFn(cx, def);
    case "global":
      checkModuleKind(cx, def, def.module, "source");
      cx.usable(def.ty, noScope, subject, def.span);
      return;
    case "typeParam": {
      const owner = cx.fnAt(def.owner);
      cx.def(def, "type-param-owner", owner?.typeParams.includes(def.id) === true, "the owner is a function that declares the type parameter");
      if (def.constraint !== null && owner !== null) cx.usable(def.constraint, cx.scopeOf(owner).enclosing, subject, def.span);
      return;
    }
    case "externFn":
      checkModuleKind(cx, def, def.module, "extern");
      for (const param of def.params) cx.usable(param.ty, noScope, subject, def.span);
      cx.usable(def.ret, noScope, subject, def.span);
      return;
    case "externGlobal":
      checkModuleKind(cx, def, def.module, "extern");
      cx.usable(def.ty, noScope, subject, def.span);
      return;
    default:
      return unreachable(def, "HIR definition");
  }
}

function checkModuleKind(cx: VerifyContext, def: HirDef, module: ModuleId, kind: HirModule["kind"]): void {
  cx.def(def, "module-items", cx.program.modules.get(module).kind === kind, `a definition of kind "${def.kind}" is in a module of kind "${kind}"`);
}

function checkFn(cx: VerifyContext, fn: HirFnDef): void {
  checkModuleKind(cx, fn, fn.module, "source");
  checkParent(cx, fn);

  for (const id of fn.typeParams) {
    const param = cx.defAt(id);
    cx.def(fn, "type-param-owner", param?.kind === "typeParam" && param.owner === fn.id, "every type parameter names the function as its owner");
  }
  for (const { local: id } of fn.params) {
    const local = cx.localAt(id);
    const fits = local !== null && local.owner === fn.id && (local.origin === "param" || local.origin === "binder");
    cx.def(fn, "fn-params", fits, `parameter ${local?.name ?? id} is a local of the function with the origin "param"`);
  }
  const subject = { kind: "def", def: fn.id } as const;
  const { enclosing } = cx.scopeOf(fn);
  cx.usable(fn.ret, enclosing, subject, fn.span);

  if (fn.role === "module-init") checkInitSignature(cx, fn);
  checkClassRole(cx, fn);
  if (fn.role === "thunk") {
    const only = fn.body.stmts.length === 1 ? fn.body.stmts[0] : undefined;
    const plain = fn.params.length === 0 && fn.typeParams.length === 0 && !fn.async;
    cx.def(fn, "thunk-form", plain && only?.kind === "return" && only.value !== null, "a thunk takes nothing and its body is the return of one value");
  }
  checkSfc(cx, fn, enclosing);
}

function checkClassRole(cx: VerifyContext, fn: HirFnDef): void {
  const isObject = (ty: TyId): boolean => !cx.isSound(ty) || cx.q.is(ty, "object");
  if (fn.role === "method") {
    const [self] = fn.params;
    const receiver = self === undefined ? undefined : cx.localAt(self.local)?.ty;
    cx.def(fn, "fn-role", receiver !== undefined && isObject(receiver), "the first parameter of a method is its receiver, an object", receiver);
  }
  if (fn.role === "constructor") cx.def(fn, "fn-role", !fn.async && isObject(fn.ret), "a constructor yields the instance, an object", fn.ret);
}

/** Whether `lambda` creates the function. The other roles exist once, at module level. */
function isNested(role: HirFnRole): boolean {
  switch (role) {
    case "lambda":
    case "thunk":
      return true;
    case "function":
    case "method":
    case "constructor":
    case "module-init":
    case "sfc-setup":
      return false;
    default:
      return unreachable(role, "function role");
  }
}

function checkParent(cx: VerifyContext, fn: HirFnDef): void {
  const nested = isNested(fn.role);
  cx.def(fn, "fn-parent", nested === (fn.parent !== null), nested ? `a function of role "${fn.role}" has an enclosing function` : `a function of role "${fn.role}" is at module level`);
  if (fn.parent === null) return;
  const parent = cx.fnAt(fn.parent);
  cx.def(fn, "fn-parent", parent !== null && parent.module === fn.module, "the enclosing function is a function of the same module");
  const passed = new Set<DefId>();
  for (let at: DefId | null = fn.id; at !== null; at = cx.fnAt(at)?.parent ?? null) {
    if (passed.has(at)) return cx.def(fn, "fn-parent", false, "the chain of enclosing functions ends");
    passed.add(at);
  }
}

function checkSfc(cx: VerifyContext, fn: HirFnDef, scope: ReadonlySet<DefId>): void {
  const isSetup = fn.role === "sfc-setup";
  cx.def(fn, "sfc-setup", isSetup === (fn.vue !== null), 'component macros belong to a function of role "sfc-setup", which always has them');
  if (!isSetup) return;
  cx.def(fn, "dialect", cx.program.dialect === "vue", "a single-file component is in a Vue program");
  cx.def(fn, "sfc-setup", !fn.async, "the setup function is not async");
  const [props, ...more] = fn.params;
  const propsTy = props === undefined ? undefined : cx.localAt(props.local)?.ty;
  const takesProps = propsTy !== undefined && more.length === 0 && (!cx.isSound(propsTy) || cx.q.is(propsTy, "object"));
  cx.def(fn, "sfc-setup", takesProps, "the one parameter is the props object", propsTy);
  cx.def(fn, "sfc-setup", !cx.isSound(fn.ret) || fn.ret === cx.types.view, "the result is a view", fn.ret);
  if (fn.vue === null) return;
  checkMacroTypes(cx, fn, fn.vue, scope);
  checkMacroNames(cx, fn, fn.vue);
  if (propsTy !== undefined) checkPropsObject(cx, fn, fn.vue, propsTy);
}

/** A model is a prop and an event, so it has a name among both. */
function checkMacroNames(cx: VerifyContext, fn: HirFnDef, info: VueSfcInfo): void {
  const once = (what: string, names: readonly string[]): void => cx.def(fn, "sfc-names", new Set(names).size === names.length, `every ${what} is declared once`);
  once("prop", [...info.props, ...info.models].map((p) => p.name));
  once("event", [...info.emits.map((e) => e.event), ...info.models.map((m) => `update:${m.name}`)]);
  once("slot", info.slots.map((s) => s.name));
  once("exposed value", info.expose.map((e) => e.name));
}

/** The props object has the declared props; a model is no property of it. */
function checkPropsObject(cx: VerifyContext, fn: HirFnDef, { props }: VueSfcInfo, ty: TyId): void {
  const fields = cx.isSound(ty) ? cx.q.objectFields(ty) : null;
  if (fields === null) return;
  cx.def(fn, "sfc-props", fields.length === props.length, `the props object has ${props.length} properties, one per declared prop, not ${fields.length}`);
  for (const prop of props) {
    if (!cx.isSound(prop.ty)) continue;
    const field = fields.find((f) => f.name === prop.name);
    const same = field !== undefined && cx.q.withoutOption(field.ty) === cx.q.withoutOption(prop.ty);
    cx.def(fn, "sfc-props", same, `the props object has the prop ${prop.name} of the type ${cx.tyText(prop.ty)}`, ty);
    if (!same || prop.required || prop.absent !== "none") continue;
    cx.def(fn, "sfc-props", field.optional || cx.q.optionInner(field.ty) !== null, `the property ${prop.name} can be absent, as the prop can`, field.ty);
  }
}

function checkMacroTypes(cx: VerifyContext, fn: HirFnDef, info: VueSfcInfo, scope: ReadonlySet<DefId>): void {
  const subject = { kind: "def", def: fn.id } as const;
  for (const { name, ty, required, absent, default: value, span } of info.props) {
    if (!cx.usable(ty, scope, subject, span)) continue;
    const law = (ok: boolean, text: string): void => {
      if (!ok) cx.report("sfc-absent", subject, span, `${fn.name}: ${text}`);
    };
    law((absent === "default") === (value !== null), `the prop ${name} has a default exactly when an absent value is the default`);
    law(!required || absent === "none", `a value of the required prop ${name} is never absent`);
    law(required || absent !== "none" || ty !== cx.types.bool, `the prop ${name} is a bool, and false without a value`);
    law(absent !== "false" || ty === cx.types.bool, `an absent value of the prop ${name} is false, so the prop is a bool`);
  }
  for (const emit of info.emits) for (const ty of emit.params) cx.usable(ty, scope, subject, emit.span);
  for (const model of info.models) cx.usable(model.ty, scope, subject, model.span);
  for (const { name, props, span } of info.slots) {
    if (props === null) continue;
    if (!cx.q.isShape(props)) cx.report("type-undefined", subject, span, `${fn.name}: the shape of the props of the slot ${name} is defined`);
    else for (const field of cx.q.fields(props)) cx.usable(field.ty, scope, subject, span);
  }
}

// ------------------------------------------------------------------------------------
// Modules and the entry
// ------------------------------------------------------------------------------------

function checkInitSignature(cx: VerifyContext, fn: HirFnDef): void {
  const bare = fn.params.length === 0 && fn.typeParams.length === 0 && !fn.async && fn.ret === cx.types.unit;
  cx.def(fn, "module-init", bare, "an init function takes nothing, returns nothing and is not async");
  const users = [...cx.program.modules].filter((m) => m.init === fn.id);
  cx.def(fn, "module-init", users.length === 1 && users[0]?.id === fn.module, "an init function is the init of its own module and of no other");
}

function checkModules(cx: VerifyContext): void {
  const { modules, defs } = cx.program;
  const cycle = cycleNumbers(cx);
  const items = new Set([...modules].flatMap((m) => m.items));
  const inits = new Set([...modules].map((m) => m.init));
  for (const def of defs) cx.def(def, "module-items", !isItem(def) || items.has(def.id) || inits.has(def.id), "a definition at module level is an item of its module");
  for (const m of modules) {
    if (m.kind === "extern") cx.module(m, "module-init", m.init === null, "an extern module has no init function");
    else cx.module(m, "module-init", m.init !== null && cx.fnAt(m.init)?.role === "module-init", 'a source module has an init function of role "module-init"');
    for (const id of m.items) {
      const def = cx.defAt(id);
      cx.module(m, "module-items", def !== null && isItem(def) && def.module === m.id, `item ${def?.name ?? id} is a definition of the module, at module level`);
    }
    cx.module(m, "module-items", new Set(m.items).size === m.items.length, "every item is listed once");
    checkExports(cx, m);
    cx.module(m, "module-order", new Set(m.imports).size === m.imports.length, "every import is listed once");
    for (const id of m.imports) {
      const ordered = id < m.id || cycle.get(id) === cycle.get(m.id);
      cx.module(m, "module-order", ordered, `the imported module ${modules.get(id).name} is initialised first`);
    }
  }
}

/** Whether a module lists the definition: not a nested function, an init function or a type parameter. */
function isItem(def: HirDef): def is Exclude<HirDef, { readonly kind: "typeParam" }> {
  if (def.kind === "typeParam") return false;
  return def.kind !== "fn" || (!isNested(def.role) && def.role !== "module-init");
}

/** An extern definition has no flag: what a declaration file declares is there to be imported. */
function checkExports(cx: VerifyContext, m: HirModule): void {
  for (const [name, id] of m.exports) {
    const def = cx.defAt(id);
    cx.module(m, "module-exports", def !== null && isItem(def), `export ${name} is a definition at module level`);
  }
  const exported = new Set(m.exports.values());
  for (const id of new Set(m.items)) {
    const def = cx.defAt(id);
    if (def?.kind !== "fn" && def?.kind !== "global") continue;
    cx.def(def, "module-exports", def.exported === exported.has(id), def.exported ? "a definition marked as exported is an export of its module" : "an export of a module is marked as exported");
  }
}

/** The number of the import cycle each module is on. A module on none has a number of its own. */
function cycleNumbers(cx: VerifyContext): ReadonlyMap<ModuleId, number> {
  const { modules } = cx.program;
  const graph: Graph<ModuleId> = { size: modules.length, successors: (id) => modules.get(id).imports };
  const numbers = new Map<ModuleId, number>();
  stronglyConnectedComponents(graph).forEach((component, i) => component.nodes.forEach((id) => numbers.set(id, i)));
  return numbers;
}

function checkEntry(cx: VerifyContext): void {
  const { entry, modules, dialect } = cx.program;
  const module = modules.get(entry.module);
  cx.whole("entry", module.kind === "source" && entry.module === modules.length - 1, "the entry module is a source module and the last one");
  switch (entry.kind) {
    case "headless":
      return;
    case "app": {
      const component = cx.defAt(entry.component);
      switch (dialect) {
        case "vue":
          return cx.whole("entry", component?.kind === "fn" && component.role === "sfc-setup" && component.typeParams.length === 0, 'the root component is a function of role "sfc-setup" without type parameters');
        case "solid":
          return cx.whole("entry", component !== null && isSolidComponent(cx, component), "the root component is a module-level function or a binding that holds one, of the type fn() → view or fn(props) → view");
        default:
          return unreachable(dialect, "dialect");
      }
    }
    default:
      return unreachable(entry, "program entry");
  }
}

/** `function App() {…}`, or `const App = () => …`, which is a binding initialised with a lambda. */
function isSolidComponent(cx: VerifyContext, def: HirDef): boolean {
  switch (def.kind) {
    case "fn":
      return def.role === "function" && def.typeParams.length === 0 && !def.async && def.params.length <= 1 && (!cx.isSound(def.ret) || def.ret === cx.types.view);
    case "global": {
      if (!cx.isSound(def.ty)) return true;
      const fn = cx.q.as(def.ty, "fn");
      return fn !== null && !fn.async && fn.params.length <= 1 && fn.ret === cx.types.view;
    }
    case "typeParam":
    case "externFn":
    case "externGlobal":
      return false;
    default:
      return unreachable(def, "HIR definition");
  }
}
