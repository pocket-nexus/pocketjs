// The modules of a program: which files take part, in which order they are evaluated, and
// what they export.
import ts from "typescript";
import { parentDirectory } from "../../driver/paths.ts";
import type { HirFnBody } from "../../hir/builder.ts";
import type { HirModule } from "../../hir/nodes.ts";
import { assert, bug, unreachable } from "../../support/assert.ts";
import type { DefId } from "../../support/ids.ts";
import { Span } from "../../support/span.ts";
import { moduleSymbolOfFile } from "../../syntax/ts-util.ts";
import { FnContext, type ModuleContext, type ProgramContext } from "./context.ts";
import { hoist } from "./decls.ts";
import { lowerStmt } from "./dispatch.ts";
import type { Entity } from "./entities.ts";
import { externStatements } from "./externs.ts";
import { type ModuleEdge, moduleEdges } from "./imports.ts";

/** A source file, or one `declare module "name"` of a declaration file. */
export interface ModuleUnit {
  readonly container: ts.SourceFile | ts.ModuleDeclaration;
  readonly file: ts.SourceFile;
  /** Null for a file without imports and exports. */
  readonly symbol: ts.Symbol | null;
  readonly kind: HirModule["kind"];
  /** In the order of the first import. */
  readonly imports: ModuleUnit[];
}

/**
 * The modules reachable from the entry in ECMAScript evaluation order: a module after the
 * modules it imports, where an import that closes a cycle is passed over. Declaration files
 * of the application with global values come first, because nothing imports them.
 */
export function collectModules(program: ProgramContext, entry: ts.SourceFile): readonly ModuleUnit[] {
  const units = new Map<ts.Node, ModuleUnit>();
  const order: ModuleUnit[] = [];
  const visit = (container: ModuleUnit["container"]): ModuleUnit => {
    const known = units.get(container);
    if (known !== undefined) return known;
    const unit = unitOf(program, container);
    units.set(container, unit);
    for (const target of importsOf(program, unit)) {
      const imported = visit(target);
      if (!unit.imports.includes(imported)) unit.imports.push(imported);
    }
    order.push(unit);
    return unit;
  };
  for (const file of program.program.program.getSourceFiles()) {
    const isGlobal = file.isDeclarationFile && !ts.isExternalModule(file) && program.program.isApplicationFile(file);
    if (isGlobal && externStatements(file).length > 0) visit(file);
  }
  visit(entry);
  return order;
}

/** Makes the HIR modules, their init functions and the entities of their top-level names. */
export function declareModules(program: ProgramContext, units: readonly ModuleUnit[]): readonly ModuleContext[] {
  const names = moduleNames(program, units);
  const modules = units.map((unit, i) => declareModule(program, unit, names[i] ?? bug("a module has no name")));
  for (const { init, unit } of modules) if (init !== null) hoist(init, statementsOf(unit), "module");
  return modules;
}

/** Lowers the top-level statements into the init function. */
export function defineModule({ init, unit }: ModuleContext): void {
  if (init === null) return;
  const body = init.block(wholeFile(init.program, unit), () => {
    for (const statement of statementsOf(unit)) lowerStmt(init, statement);
  });
  const contents: HirFnBody = { params: [], body, vue: null };
  init.hir.defineFn(init.def, contents);
}

/** Once every module is lowered, so that each export has its definition. */
export function finishModule(module: ModuleContext): void {
  const { program, unit, id, init, items } = module;
  const imports = unit.imports.map((imported) => program.modules.get(imported)?.id ?? bug("an imported module was not declared"));
  program.hir.finishModule(id, {
    items: items.flatMap((item) => item()),
    init: init?.def ?? null,
    exports: exportsOf(program, unit),
    imports,
  });
}

/**
 * The definition behind each exported name, through re-exports and `export *`. A class is
 * represented by its constructor. Types, enums and APIs of the framework have none.
 */
function exportsOf({ checker, entities }: ProgramContext, { symbol }: ModuleUnit): ReadonlyMap<string, DefId> {
  const out = new Map<string, DefId>();
  if (symbol === null) return out;
  for (const exported of checker.getExportsOfModule(symbol)) {
    const entity = entities.get(exported);
    const def = entity === undefined ? null : definitionOf(entity);
    if (def !== null) out.set(exported.name, def);
  }
  return out;
}

function definitionOf(entity: Entity): DefId | null {
  switch (entity.kind) {
    case "function":
    case "externFn":
    case "externGlobal":
      return entity.def;
    case "variable":
      return entity.binding?.kind === "global" ? entity.binding.def : null;
    case "class":
      return entity.ctor?.def ?? null;
    case "accessor":
    case "rejected":
      return null;
    default:
      return unreachable(entity, "entity");
  }
}

// ------------------------------------------------------------------------------------
// The graph
// ------------------------------------------------------------------------------------

function unitOf({ checker }: ProgramContext, container: ModuleUnit["container"]): ModuleUnit {
  if (!ts.isSourceFile(container)) {
    return { container, file: container.getSourceFile(), symbol: checker.getSymbolAtLocation(container.name) ?? null, kind: "extern", imports: [] };
  }
  const symbol = moduleSymbolOfFile(container, checker) ?? null;
  return { container, file: container, symbol, kind: container.isDeclarationFile ? "extern" : "source", imports: [] };
}

/** The application modules a module imports. An import of anything else is checked here. */
function importsOf(program: ProgramContext, unit: ModuleUnit): readonly ModuleUnit["container"][] {
  return moduleEdges(program, statementsOf(unit)).flatMap((edge) => {
    const target = targetOf(program, unit, edge);
    return target === null ? [] : [target];
  });
}

function targetOf(program: ProgramContext, { file }: ModuleUnit, { specifier, names }: ModuleEdge): ModuleUnit["container"] | null {
  const path = program.program.resolveModule(specifier.text, file.fileName);
  const target = path === undefined ? undefined : program.program.sourceFile(path);
  if (target === undefined) {
    const ambient = program.checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isModuleDeclaration);
    if (ambient !== undefined && program.program.isApplicationFile(ambient.getSourceFile())) return ambient;
  } else if (program.program.isApplicationFile(target) && isScript(target)) {
    return target;
  }
  // The framework's modules are not part of the program: their symbols are well known.
  const whole = names === null ? program.checker.getSymbolAtLocation(specifier) : undefined;
  const isKnown =
    names === null
      ? whole !== undefined && exportsKnown(program, whole)
      : names.every((symbol) => program.known.classifySymbol(symbol) !== undefined || exportsKnown(program, symbol));
  if (!isKnown) {
    program.error("MT2010", specifier, `the module "${specifier.text}" is not part of the application and not a module the compiler knows`, {
      help: "import a `.ts` or `.tsx` file of the application, or declare what the host provides in a `.d.ts` file",
    });
  }
  return null;
}

/** `import * as std` or `export *` from a module with a meaning to the compiler. */
function exportsKnown({ checker, entities, known }: ProgramContext, symbol: ts.Symbol): boolean {
  const target = entities.canonical(symbol);
  if ((target.flags & ts.SymbolFlags.ValueModule) === 0) return false;
  return checker.getExportsOfModule(target).some((exported) => known.classifySymbol(exported) !== undefined);
}

/** A file the frontend can lower: not JSON and not JavaScript. */
function isScript(file: ts.SourceFile): boolean {
  return [ts.Extension.Ts, ts.Extension.Tsx, ts.Extension.Mts, ts.Extension.Dts, ts.Extension.Dmts].some((extension) => file.fileName.endsWith(extension));
}

// ------------------------------------------------------------------------------------
// One module
// ------------------------------------------------------------------------------------

function declareModule(program: ProgramContext, unit: ModuleUnit, name: string): ModuleContext {
  const { checker, entities, hir, types } = program;
  const id = hir.declareModule({ file: program.program.fileId(unit.file), name, kind: unit.kind });
  const exported = new Set(unit.symbol === null ? [] : checker.getExportsOfModule(unit.symbol).map((symbol) => entities.canonical(symbol)));
  const module: ModuleContext & { init: FnContext | null } = { program, unit, id, name, kind: unit.kind, init: null, exported, items: [] };
  if (unit.kind === "source") {
    const signature = { typeParams: [], params: [], ret: types.unit };
    const def = hir.declareFn({ name: "init", module: id, span: wholeFile(program, unit), role: "module-init", parent: null, async: false, exported: false, signature });
    module.init = new FnContext(module, { def, role: "module-init", parent: null, inheritsThis: false });
    module.init.result.ty = types.unit;
  }
  program.modules.set(unit, module);
  return module;
}

function statementsOf({ container }: ModuleUnit): readonly ts.Statement[] {
  if (ts.isSourceFile(container)) return container.statements;
  return container.body !== undefined && ts.isModuleBlock(container.body) ? container.body.statements : [];
}

function wholeFile({ program }: ProgramContext, { file }: ModuleUnit): Span {
  return Span.of(program.fileId(file), 0, file.text.length);
}

/**
 * The path relative to the application root without its extension. Two files that differ
 * in the extension keep it. An ambient module has the name it is imported by.
 */
function moduleNames(program: ProgramContext, units: readonly ModuleUnit[]): readonly string[] {
  const { rootDir } = program.session.app;
  const full = units.map(({ container, file }) => (ts.isSourceFile(container) ? relativePath(rootDir, file.fileName) : container.name.text));
  const short = full.map((name, i) => (ts.isSourceFile(units[i]?.container ?? bug("a module has no unit")) ? withoutExtension(name) : name));
  const names = short.map((name, i) => (short.indexOf(name) === short.lastIndexOf(name) ? name : (full[i] ?? name)));
  assert(new Set(names).size === names.length, "two modules have one name");
  return names;
}

function withoutExtension(path: string): string {
  const extension = [ts.Extension.Dts, ts.Extension.Dmts, ts.Extension.Ts, ts.Extension.Tsx, ts.Extension.Mts].find((ending) => path.endsWith(ending));
  return extension === undefined ? path : path.slice(0, -extension.length);
}

/** `path` seen from `directory`, with `..` for a file outside it. */
function relativePath(directory: string, path: string): string {
  let prefix = "";
  let base = directory;
  const below = (): string => (base.endsWith("/") ? base : `${base}/`);
  while (!path.startsWith(below())) {
    const parent = parentDirectory(base);
    if (parent === base) return path;
    base = parent;
    prefix += "../";
  }
  return prefix + path.slice(below().length);
}
