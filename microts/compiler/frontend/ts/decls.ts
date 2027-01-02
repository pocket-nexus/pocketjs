// Declarations: what the names of a scope stand for, and the statements that declare
// variables.
//
// Entering a scope gives every name in it an entity and lowers nothing. A variable gets its
// local or global, and a function its body, when the statement is reached or when something
// before it has to know the type. Both make the same HIR, which is placed at the statement.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { bug, unreachable } from "../../support/assert.ts";
import type { LocalId, TyId } from "../../support/ids.ts";
import { canBe } from "./absence.ts";
import { classProblem, declareClass } from "./classes.ts";
import type { FnContext, LocalInfo, ProgramContext } from "./context.ts";
import type { Binding, DeclarationUnit, Entity, VariableEntity, VariableForm } from "./entities.ts";
import { isOption } from "./exprs-kit.ts";
import { symbolAt } from "./resolve.ts";
import { declareFunction, defineFunction } from "./signatures.ts";
import { lowerDeclarator } from "./stmts.ts";

// ------------------------------------------------------------------------------------
// Entering a scope
// ------------------------------------------------------------------------------------

/** Gives the declarations directly in `statements` their entities. "module": the statements are a module's top level. */
export function hoist(cx: FnContext, statements: readonly ts.Statement[], scope: "module" | "local"): void {
  for (const node of statements) {
    if (ts.isFunctionDeclaration(node)) hoistFunction(cx, node, scope);
    else if (ts.isClassDeclaration(node)) hoistClass(cx, node, scope);
    else if (ts.isVariableStatement(node)) hoistVariables(cx, node.declarationList, { scope, origin: "let" }, isAmbient(node));
    else if (ts.isExportAssignment(node)) hoistDefaultExport(cx, node);
  }
}

function hoistFunction(cx: FnContext, node: ts.FunctionDeclaration, scope: "module" | "local"): void {
  const { module, program } = cx;
  const symbol = symbolOf(cx, node);
  // The implementation of an overloaded function comes after its overloads.
  if (program.entities.get(symbol)?.kind === "rejected") return;
  const reject = (what: string, help: string): void => {
    cx.unsupported(node.name ?? node, what, help);
    program.entities.set(symbol, { kind: "rejected" });
  };
  if (isAmbient(node)) return reject("`declare function` in a source module", "declare the function in a `.d.ts` file and import it");
  if (node.body === undefined) return reject("a function with overloads", "write one signature, or one function per signature");
  if (node.asteriskToken !== undefined) return reject("a generator function", INSTEAD_OF_GENERATOR);
  const name = node.name?.text ?? "default";
  const fn =
    scope === "module"
      ? declareFunction(module, { name, node, at: node, role: program.hooks?.role(node) ?? "function", parent: null, exported: module.exported.has(symbol) })
      : declareFunction(module, { name, node, at: node, role: "lambda", parent: cx });
  if (scope === "module") module.items.push(() => [fn.def]);
  program.entities.set(symbol, fn);
}

export const INSTEAD_OF_GENERATOR = "return an array of the values, or call a function for each of them";

function hoistClass(cx: FnContext, node: ts.ClassDeclaration, scope: "module" | "local"): void {
  const symbol = symbolOf(cx, node);
  const reject = (what: string, help: string): void => {
    cx.unsupported(node.name ?? node, what, help);
    cx.program.entities.set(symbol, { kind: "rejected" });
  };
  if (isAmbient(node)) return reject("`declare class`", "write the class in the application");
  // A class is one shape with one set of functions. Inside a function each run would make another class.
  if (scope === "local") return reject("a class inside a function or a block", "move the class to the top level of the module");
  const base = node.heritageClauses?.some((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
  if (base === true) {
    // The type lowering says why the class has no type.
    const { lowering } = cx.program;
    lowering.within(null, () => lowering.lowerDeclaredTypeOf(node));
    return cx.program.entities.set(symbol, { kind: "rejected" });
  }
  const problem = classProblem(node);
  if (problem !== null) {
    cx.unsupported(problem.at, problem.what, problem.help);
    return cx.program.entities.set(symbol, { kind: "rejected" });
  }
  cx.program.entities.set(symbol, declareClass(cx, node, symbol));
}

function hoistVariables(cx: FnContext, list: ts.VariableDeclarationList, { scope, origin }: Omit<VariableForm, "mutable">, ambient = false): void {
  const mutable = (list.flags & ts.NodeFlags.Const) === 0;
  for (const node of list.declarations) {
    if (ambient || !isLexical(list)) {
      // Reported at the statement.
      for (const name of namesOf(node.name)) cx.program.entities.set(symbolOf(cx, { name }), { kind: "rejected" });
      continue;
    }
    const fn = mutable ? null : constFunction(cx.program, node);
    if (fn !== null && ts.isIdentifier(node.name)) hoistConstFunction(cx, node.name, fn, node.type ?? null, scope);
    else hoistUnit(cx, node, { scope, mutable, origin }, namesOf(node.name));
  }
}

/**
 * A `const` bound to a function expression has no variable. At module level the function
 * captures nothing, since the bindings there are globals, so it is the same as a function
 * declaration; anywhere else it is a lambda of the function around it.
 */
function hoistConstFunction(cx: FnContext, name: ts.Identifier, node: ts.ArrowFunction | ts.FunctionExpression, annotation: ts.TypeNode | null, scope: "module" | "local"): void {
  const { module, program } = cx;
  const symbol = symbolOf(cx, { name });
  const fn =
    scope === "module"
      ? declareFunction(module, { name: name.text, node, at: node, role: program.hooks?.role(node) ?? "function", parent: null, annotation, exported: module.exported.has(symbol) })
      : declareFunction(module, { name: name.text, node, at: node, role: "lambda", parent: cx, annotation });
  if (scope === "module") module.items.push(() => [fn.def]);
  program.entities.set(symbol, fn);
}

/** `export default value`. `export default name` is an alias of the name, and a class or function declaration is a declaration. */
function hoistDefaultExport(cx: FnContext, node: ts.ExportAssignment): void {
  const { module, program } = cx;
  const symbol = defaultExport(cx);
  if (symbol === undefined || (symbol.flags & ts.SymbolFlags.Alias) !== 0) return;
  const value = withoutParentheses(node.expression);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
    const fn = declareFunction(module, { name: "default", node: value, at: value, role: program.hooks?.role(value) ?? "function", parent: null, exported: true });
    module.items.push(() => [fn.def]);
    return program.entities.set(symbol, fn);
  }
  hoistEntity(cx, node, { scope: "module", mutable: false, origin: "let" }, [["default", symbol]]);
}

function hoistUnit(cx: FnContext, node: DeclarationUnit["node"], form: VariableForm, names: readonly ts.Identifier[]): void {
  hoistEntity(cx, node, form, names.map((name) => [name.text, symbolOf(cx, { name })]));
}

/** A declaration that is lowered as one unit and binds the given names. Static fields of a class use it too. */
export function hoistEntity(cx: FnContext, node: DeclarationUnit["node"], form: VariableForm, names: readonly (readonly [name: string, symbol: ts.Symbol])[]): void {
  const { module, program } = cx;
  const unit: DeclarationUnit = { node, cx, form, state: "waiting", stmts: [] };
  program.units.set(node, unit);
  const entities = names.map(([name, symbol]): VariableEntity => {
    const entity: VariableEntity = { kind: "variable", name, binding: null, unit, cyclic: false };
    program.entities.set(symbol, entity);
    return entity;
  });
  if (form.scope === "module") {
    module.items.push(() => entities.flatMap(({ binding }) => (binding?.kind === "global" ? [binding.def] : [])));
  }
}

/** The function expression a `const` stands for, when the declaration follows the const-function rule. */
export function constFunction({ checker }: ProgramContext, node: ts.VariableDeclaration): ts.ArrowFunction | ts.FunctionExpression | null {
  if (!ts.isIdentifier(node.name) || node.initializer === undefined) return null;
  const value = withoutParentheses(node.initializer);
  if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return null;
  // Rejected where the value is lowered.
  if (value.asteriskToken !== undefined) return null;
  // With the annotation `(() => void) | undefined` the value of the constant is an option.
  if (node.type !== undefined && !isPlainFunction(checker.getTypeFromTypeNode(node.type), checker)) return null;
  return value;
}

function isPlainFunction(type: ts.Type, checker: ts.TypeChecker): boolean {
  const [signature, overload] = type.getCallSignatures();
  if (signature === undefined || overload !== undefined || type.isUnion()) return false;
  return (signature.getTypeParameters()?.length ?? 0) === 0 && type.getConstructSignatures().length === 0 && checker.getPropertiesOfType(type).length === 0;
}

// ------------------------------------------------------------------------------------
// Statements that declare
// ------------------------------------------------------------------------------------

/** The statements of a declaration, at the place where it is written. */
export function placeDeclaration(cx: FnContext, node: DeclarationUnit["node"]): void {
  const { program } = cx;
  const unit = program.units.get(node);
  if (unit !== undefined) {
    runUnit(unit);
    for (const stmt of unit.stmts) cx.emit(stmt);
    return;
  }
  const value = ts.isVariableDeclaration(node) ? node.initializer : ts.isExportAssignment(node) ? node.expression : undefined;
  const fn = value === undefined ? undefined : program.functions.get(withoutParentheses(value));
  defineFunction(fn ?? bug("a declaration is reached that its scope did not hoist"));
}

/** The variables in the header of a `for` statement: nothing before them can refer to their names. */
export function declareInPlace(cx: FnContext, list: ts.VariableDeclarationList, origin: VariableForm["origin"]): void {
  hoistVariables(cx, list, { scope: "local", origin });
  if (!isLexical(list)) return void rejectVar(cx, list);
  for (const node of list.declarations) placeDeclaration(cx, node);
}

/** Reports a declaration list that is not `let` or `const`. Its names are rejected when they are hoisted. */
export function rejectVar(cx: FnContext, list: ts.VariableDeclarationList): HirExpr {
  return cx.unsupported(list, "a declaration with `var` or `using`", "use `let` or `const`");
}

function runUnit(unit: DeclarationUnit): void {
  if (unit.state !== "waiting") return;
  unit.state = "running";
  unit.stmts = unit.cx.collect(() => lowerDeclarator(unit.cx, unit.node, unit.form)).stmts;
  unit.state = "done";
}

/**
 * What a reference to the variable names. Lowers the declaration when that has not
 * happened. Null for a variable whose declaration was rejected, and for one whose type is
 * asked for while its own initialiser is being lowered; the second is reported.
 */
export function bindingOf(program: ProgramContext, entity: VariableEntity, at: ts.Node): Binding | null {
  const { unit } = entity;
  if (entity.binding !== null || unit === null) return entity.binding;
  if (unit.state === "waiting") runUnit(unit);
  else if (unit.state === "running" && !entity.cyclic) {
    const binding = bindAtCheckedType(unit);
    if (binding !== null) return binding;
    entity.cyclic = true;
    program.error("MT2009", at, `the type of ${entity.name} depends on its own initialiser`, {
      labels: [{ span: program.span(unit.node), message: `${entity.name} has no type annotation` }],
      help: `annotate the declaration of ${entity.name}`,
    });
  }
  return entity.binding;
}

/**
 * `const stop = onTick(() => { stop(); })`: the initialiser refers to the variable, and its type
 * does not depend on that function. The checker has found the type; it decides the one of the
 * variable when it has no number in it, whose kind only the initialiser says. Null otherwise.
 */
function bindAtCheckedType({ cx, node, form }: DeclarationUnit): Binding | null {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return null;
  const type = cx.checker.getTypeAtLocation(node.name);
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return null;
  const decided = cx.inScope((lowering) => lowering.lowerDecided(type));
  return decided === null || decided === cx.types.error ? null : bindVariable(cx, node.name, decided, form);
}

/** The binding a declaration has before its value is lowered, and its type. Null for one that gets its type from the value. */
export function earlyBinding(cx: FnContext, name: ts.Identifier | ts.ExportAssignment | ts.PropertyDeclaration): { readonly binding: Binding; readonly ty: TyId } | null {
  const { binding } = variableAt(cx, name);
  if (binding === null) return null;
  const { hir } = cx;
  return { binding, ty: binding.kind === "local" ? hir.localInfo(binding.local).ty : hir.globalRef(binding.def, cx.span(name)).ty };
}

/** Makes the local or the global of a name a declaration binds. Its value follows with `initialise`. */
export function bindVariable(cx: FnContext, name: ts.Identifier | ts.ExportAssignment | ts.PropertyDeclaration, ty: TyId, form: VariableForm): Binding {
  const { module, program } = cx;
  const entity = variableAt(cx, name);
  if (entity.binding !== null) return bug(`${entity.name} is bound twice`);
  const span = cx.span(name);
  switch (form.scope) {
    case "local":
      entity.binding = { kind: "local", local: cx.local({ name: entity.name, ty, mutable: form.mutable, origin: form.origin, span }) };
      break;
    case "module": {
      const exported = ts.isIdentifier(name) ? module.exported.has(symbolOf(cx, { name })) : ts.isExportAssignment(name);
      entity.binding = { kind: "global", def: program.hir.global({ name: entity.name, module: module.id, span, ty, mutable: form.mutable, exported }) };
      break;
    }
    default:
      return unreachable(form.scope, "scope");
  }
  return entity.binding;
}

/** Emits the statement that gives a new binding its value. Null: the local is declared without one. */
export function initialise(cx: FnContext, binding: Binding, value: HirExpr | null, at: ts.Node): void {
  const span = cx.span(at);
  switch (binding.kind) {
    case "local":
      return cx.emit(cx.hir.let(binding.local, value, span));
    case "global":
      return cx.emit(cx.hir.globalInit(binding.def, value ?? bug("a module-level binding has a value"), span));
    default:
      return unreachable(binding, "binding");
  }
}

/** What a module-level variable of type `ty` holds before its first assignment. Nothing proves that the functions that read it run later. */
export function absentGlobal(cx: FnContext, ty: TyId, at: ts.Node): HirExpr {
  if (isOption(cx, ty) && canBe(cx, ty, "undefined")) return cx.hir.none(ty, cx.span(at));
  if (ty === cx.types.error) return cx.poisoned(at);
  return cx.unsupported(at, `${ts.isPropertyDeclaration(at) ? "a static field" : "a module-level variable"} without an initial value`, "give it a value, or declare its type with `| undefined`");
}

/**
 * The expression a constant name stands for: the initialiser of a `const` or of a
 * `static readonly` field. Null for any other expression.
 */
export function constantInitialiser({ checker, program }: FnContext, node: ts.Expression): HirExpr | null {
  const symbol = symbolAt(checker, withoutParentheses(node));
  const entity = symbol === undefined ? undefined : program.entities.get(symbol);
  if (entity?.kind !== "variable" || entity.unit === null || entity.unit.form.mutable || entity.binding === null) return null;
  const { binding, unit } = entity;
  for (const stmt of unit.stmts) {
    if (stmt.kind === "let" && binding.kind === "local" && stmt.local === binding.local) return stmt.init;
    if (stmt.kind === "globalInit" && binding.kind === "global" && stmt.def === binding.def) return stmt.value;
  }
  return null;
}

/** A name that gets its value from the construct around it: a parameter or the variable of a `for…of`. Emits nothing. */
export function bindLocal(cx: FnContext, name: ts.Identifier, info: Omit<LocalInfo, "name" | "span">): LocalId {
  const local = cx.local({ ...info, name: name.text, span: cx.span(name) });
  nameLocal(cx, name, local);
  return local;
}

/** Makes `name` stand for a local that exists. */
export function nameLocal(cx: FnContext, name: ts.Identifier, local: LocalId): void {
  const entity: Entity = { kind: "variable", name: name.text, binding: { kind: "local", local }, unit: null, cyclic: false };
  cx.program.entities.set(symbolOf(cx, { name }), entity);
}

function variableAt(cx: FnContext, node: ts.Identifier | ts.ExportAssignment | ts.PropertyDeclaration): VariableEntity {
  const symbol = ts.isExportAssignment(node) ? defaultExport(cx) : cx.checker.getSymbolAtLocation(ts.isIdentifier(node) ? node : node.name);
  const entity = symbol === undefined ? undefined : cx.program.entities.get(symbol);
  return entity?.kind === "variable" ? entity : bug("a name is bound that its scope did not hoist");
}

// ------------------------------------------------------------------------------------
// Syntax
// ------------------------------------------------------------------------------------

/**
 * The canonical symbol of a declaration. One without a name is the default export. A
 * parameter property declares two symbols, and this is that of the variable.
 */
export function symbolOf(cx: FnContext, { name }: { readonly name?: ts.Node | undefined }): ts.Symbol {
  const property = name !== undefined && ts.isIdentifier(name) && ts.isParameter(name.parent) && ts.isParameterPropertyDeclaration(name.parent, name.parent.parent) ? name.parent : null;
  const variable = property !== null && name !== undefined && ts.isIdentifier(name) ? cx.checker.getSymbolsOfParameterPropertyDeclaration(property, name.text)[0] : undefined;
  const symbol = variable ?? (name === undefined ? defaultExport(cx) : cx.checker.getSymbolAtLocation(name));
  return cx.program.entities.canonical(symbol ?? bug("a declaration has no symbol"));
}

function defaultExport({ module, checker }: FnContext): ts.Symbol | undefined {
  const { symbol } = module.unit;
  return symbol === null ? undefined : checker.tryGetMemberInModuleExports(ts.InternalSymbolName.Default, symbol);
}

/** The identifiers a binding pattern declares, in source order. */
export function namesOf(name: ts.BindingName): readonly ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : namesOf(element.name)));
}

/** `let` and `const`, not `var` and `using`. */
export function isLexical(list: ts.VariableDeclarationList): boolean {
  const kind = list.flags & ts.NodeFlags.BlockScoped;
  return kind === ts.NodeFlags.Let || kind === ts.NodeFlags.Const;
}

export function isAmbient(node: ts.Statement): boolean {
  return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) === true;
}

export function withoutParentheses(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}
