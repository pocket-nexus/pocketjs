// The printed form of the tables: two programs that differ in one field of a definition, a
// local, a module or the entry have different texts, and a table that contradicts another is
// shown.

import { expect, test } from "bun:test";
import type { HirDef, HirEntry, HirLocal, HirLocalOrigin, HirModule, HirProgram } from "../../../microts/compiler/hir/nodes.ts";
import { printProgram } from "../../../microts/compiler/hir/print.ts";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import type { DefId, LocalId, ModuleId, TyId } from "../../../microts/compiler/support/ids.ts";
import { type DefKit, tables } from "./samples-tables.ts";

/** The copies of a value that differ from it in one field; `others` gives the values of each field. */
function variants<T extends object>(value: T, others: { readonly [K in keyof T]?: readonly T[K][] }): { readonly field: string; readonly value: T }[] {
  const out: { field: string; value: T }[] = [];
  for (const field in others) for (const other of others[field] ?? []) out.push({ field, value: { ...value, [field]: other } });
  return out;
}

const ORIGINS: readonly HirLocalOrigin[] = ["param", "let", "loop", "binder", "temp"];

function otherDefs(def: HirDef, { types, ids }: DefKit): { readonly field: string; readonly value: HirDef }[] {
  const ty: readonly TyId[] = [types.str, types.array(types.i32)];
  const flag = [true, false];
  const name = ["other"];
  const module: readonly ModuleId[] = [ids.main, ids.host];
  switch (def.kind) {
    case "global":
      return variants(def, { name, module, ty, mutable: flag, exported: flag });
    case "externGlobal":
      return variants(def, { name, module, ty, mutable: flag });
    case "externFn":
      return variants(def, { name, module, ret: ty, async: flag, params: [[], [{ name: "a", ty: types.str }], [{ name: "b", ty: types.i32 }], [{ name: "a", ty: types.i32 }, { name: "b", ty: types.i32 }]] });
    case "typeParam":
      return variants(def, { name, owner: [ids.first, ids.second], constraint: [null, ...ty] });
    case "fn":
      return variants(def, {
        name,
        module,
        role: ["function", "lambda", "method", "constructor", "thunk", "module-init", "sfc-setup"],
        parent: [null, ids.first, ids.second],
        typeParams: [[], [ids.param]],
        params: [[]],
        ret: ty,
        async: flag,
        exported: flag,
      });
    default:
      return unreachable(def, "HIR definition");
  }
}

const otherLocals = (local: HirLocal, { types, ids }: DefKit): { readonly field: string; readonly value: HirLocal }[] =>
  variants(local, { name: ["other"], ty: [types.str, types.bool], mutable: [true, false], owner: [ids.first, ids.second], origin: ORIGINS });

const otherModules = (module: HirModule, { ids }: DefKit): { readonly field: string; readonly value: HirModule }[] =>
  variants(module, {
    name: ["other"],
    kind: ["source", "extern"],
    items: [[], module.items.toReversed(), [...module.items, ids.first], module.items.slice(1)],
    init: [null, ids.first],
    exports: [new Map(), new Map([["first", ids.second]]), new Map([["other", ids.first]])],
    imports: [[], [ids.host, ids.host], [ids.main]],
  });

/** The program of `tables` with one entry of a table replaced, for every other value of every field. */
function mutants(kit: DefKit): { readonly what: string; readonly same: boolean; readonly program: HirProgram }[] {
  const { program } = kit;
  const defs = [...program.defs].flatMap((def) => otherDefs(def, kit).map(({ field, value }) => ({ what: `${def.kind} ${def.name}.${field}`, same: equal(def, value), program: { ...program, defs: program.defs.map((d) => (d === def ? value : d)) } })));
  const locals = [...program.locals].flatMap((local) => otherLocals(local, kit).map(({ field, value }) => ({ what: `local ${local.name}.${field}`, same: equal(local, value), program: { ...program, locals: program.locals.map((l) => (l === local ? value : l)) } })));
  const modules = [...program.modules].flatMap((module) => otherModules(module, kit).map(({ field, value }) => ({ what: `module ${module.name}.${field}`, same: equal(module, value), program: { ...program, modules: program.modules.map((m) => (m === module ? value : m)) } })));
  const entries: readonly HirEntry[] = [
    { kind: "headless", module: kit.ids.host },
    { kind: "app", module: kit.ids.main, component: kit.ids.first },
    { kind: "app", module: kit.ids.main, component: kit.ids.second },
  ];
  return [
    ...defs,
    ...locals,
    ...modules,
    ...entries.map((entry) => ({ what: `entry ${entry.kind}`, same: false, program: { ...program, entry } })),
    { what: "dialect", same: false, program: { ...program, dialect: "vue" } },
  ];
}

const equal = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b);

test("programs that differ in one field of a table have different texts", () => {
  const kit = tables();
  const text = (program: HirProgram): string => printProgram(program, kit.types, { types: "all" });
  const before = text(kit.program);
  const changed = mutants(kit).filter(({ same }) => !same);
  expect(changed.filter(({ program }) => text(program) === before).map(({ what }) => what)).toEqual([]);
  expect(changed.length).toBeGreaterThan(150);
});

test("a table that contradicts another is printed", () => {
  const { program, types, ids } = tables();
  const line = (changed: Partial<HirProgram>, text: string): string | undefined => printProgram({ ...program, ...changed }, types).split("\n").find((l) => l.includes(text))?.trim();
  const local = (name: string, change: Partial<HirLocal>): Partial<HirProgram> => ({ locals: program.locals.map((l) => (l.name === name ? { ...l, ...change } : l)) });
  const param = (owner: DefId): Partial<HirProgram> => ({ defs: program.defs.map((d) => (d.kind === "typeParam" ? { ...d, owner } : d)) });
  const items = (change: (items: readonly DefId[]) => readonly DefId[]): Partial<HirProgram> => ({ modules: program.modules.map((m) => (m.id === ids.main ? { ...m, items: change(m.items) } : m)) });
  const xOf = (id: LocalId | undefined): string => `x#${id}`;
  const x = [...program.locals].find((l) => l.name === "x");

  expect(line({}, "x#")).toContain(`${xOf(x?.id)}: T@`);
  expect(line(local("x", { origin: "let" }), "x#")).toContain(`${xOf(x?.id)} (let): T@`);
  expect(line(local("x", { owner: ids.second }), "x#")).toContain(`${xOf(x?.id)} (of second@${ids.second}): T@`);
  expect(line(param(ids.second), "function first@")).toContain(`<T@${ids.param} (of second@${ids.second})>`);
  expect(line({}, "items")).toBeUndefined();
  expect(line(items((all) => all.slice(0, 1)), "items")).toMatch(/^items \w+@\d+$/);
});
