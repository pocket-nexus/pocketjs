// Classes: what their members are.
//
// A class has no object at run time. Its methods and accessors are functions with the
// instance as parameter 0, its static methods are functions, its static fields are
// module-level bindings, and `construct.ts` makes the constructor.
import ts from "typescript";
import { bug } from "../../support/assert.ts";
import type { FnContext } from "./context.ts";
import { hoistEntity, INSTEAD_OF_GENERATOR, placeDeclaration } from "./decls.ts";
import { lowerStatements } from "./dispatch.ts";
import type { AccessorEntity, ClassEntity } from "./entities.ts";
import { declareFunction, defineFunction, hasModifier } from "./signatures.ts";

export { type Construction, constructionField, fieldInit, inferFieldType, lowerThis } from "./construct.ts";

/** What the language does not have in a class, and the alternative. */
interface Problem {
  readonly at: ts.Node;
  readonly what: string;
  readonly help: string;
}

/** Why the class as a whole is rejected, or null. */
export function classProblem(node: ts.ClassDeclaration): Problem | null {
  const at = node.name ?? node;
  if (hasModifier(node, ts.SyntaxKind.AbstractKeyword)) return { at, what: "an abstract class", help: "without inheritance nothing implements it; declare an interface, or write the methods" };
  return decoratorProblem(node);
}

function decoratorProblem(node: ts.Node): Problem | null {
  const [decorator] = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
  return decorator === undefined ? null : { at: decorator, what: "a decorator", help: "call the function where the value is made" };
}

/** Makes the entities of the class and its members. Nothing is lowered. */
export function declareClass(cx: FnContext, node: ts.ClassDeclaration, symbol: ts.Symbol): ClassEntity {
  const { module, program } = cx;
  const name = node.name?.text ?? "default";
  const cls: ClassEntity = { kind: "class", name, node, module, ctor: null, functions: [], fieldInits: new Map() };
  program.classes.set(node, cls);
  const constructors = node.members.filter(ts.isConstructorDeclaration);
  const written = constructors.find((member) => member.body !== undefined) ?? null;
  if (constructors.length > 1) cx.unsupported(constructors[0] ?? node, "a constructor with overloads", "write one signature");
  cls.ctor = declareFunction(module, {
    name,
    node: written,
    at: written ?? node,
    role: "constructor",
    parent: null,
    owner: cls,
    typeParams: node.typeParameters ?? [],
    exported: module.exported.has(symbol),
  });
  const ctor = cls.ctor.def;
  module.items.push(() => [ctor]);
  for (const member of node.members) declareMember(cx, cls, member);
  return cls;
}

function declareMember(cx: FnContext, cls: ClassEntity, member: ts.ClassElement): void {
  if (member.name === undefined) return;
  const { module, program } = cx;
  const symbol = cx.checker.getSymbolAtLocation(member.name);
  // The implementation of an overloaded method comes after its overloads.
  if (symbol !== undefined && program.entities.get(symbol)?.kind === "rejected") return;
  const problem = memberProblem(member, member.name);
  if (problem !== null || symbol === undefined) {
    if (problem !== null) cx.unsupported(problem.at, problem.what, problem.help);
    else cx.error("MT2002", member.name, "the name of a class member is computed", { help: "write the name as an identifier or a string" });
    if (symbol !== undefined) program.entities.set(symbol, { kind: "rejected" });
    return;
  }

  const isStatic = hasModifier(member, ts.SyntaxKind.StaticKeyword);
  if (ts.isMethodDeclaration(member) || ts.isAccessor(member)) {
    const fn = declareFunction(module, {
      name: `${cls.name}.${symbol.name}`,
      node: member,
      at: member,
      role: isStatic ? "function" : "method",
      parent: null,
      owner: cls,
      // A static member cannot refer to the type parameters of the class.
      typeParams: [...(isStatic ? [] : (cls.node.typeParameters ?? [])), ...(member.typeParameters ?? [])],
    });
    cls.functions.push(fn);
    module.items.push(() => [fn.def]);
    if (ts.isMethodDeclaration(member)) return program.entities.set(symbol, fn);
    const known = program.entities.get(symbol);
    const accessor: AccessorEntity = known?.kind === "accessor" ? known : { kind: "accessor", name: symbol.name, getter: null, setter: null };
    if (ts.isGetAccessorDeclaration(member)) accessor.getter = fn;
    else accessor.setter = fn;
    return program.entities.set(symbol, accessor);
  }
  if (isStatic && ts.isPropertyDeclaration(member)) {
    const mutable = !hasModifier(member, ts.SyntaxKind.ReadonlyKeyword);
    hoistEntity(cx, member, { scope: "module", mutable, origin: "let" }, [[`${cls.name}.${symbol.name}`, symbol]]);
  }
}

function memberProblem(member: ts.ClassElement, name: ts.PropertyName): Problem | null {
  const at = name;
  if (ts.isStringLiteralLike(name) && name.text.startsWith("#")) return { at, what: "a class member whose quoted name starts with `#`", help: "in a class such a name is that of a private member; write it without quotes, or use another name" };
  const decorator = decoratorProblem(member);
  if (decorator !== null) return decorator;
  if (hasModifier(member, ts.SyntaxKind.AccessorKeyword)) return { at, what: "an `accessor` field", help: "write a field, or a getter and a setter" };
  if (ts.isPropertyDeclaration(member)) {
    if (member.exclamationToken === undefined) return null;
    return { at, what: "`!` in the declaration of a field", help: "assign the field in the constructor, or declare its type with `| undefined`" };
  }
  if (!ts.isMethodDeclaration(member)) return null;
  if (member.asteriskToken !== undefined) return { at, what: "a generator method", help: INSTEAD_OF_GENERATOR };
  if (member.questionToken !== undefined) return { at, what: "an optional method", help: "write the method, or a field with an optional function type" };
  return member.body === undefined ? { at, what: "a method with overloads", help: "write one signature, or one method per signature" } : null;
}

/** The class statement: defines the functions, and runs the static fields and blocks in source order. */
export function defineClass(cx: FnContext, node: ts.ClassDeclaration): void {
  const cls = cx.program.classes.get(node);
  // A rejected class has no entity.
  if (cls === undefined) return;
  defineFunction(cls.ctor ?? bug(`${cls.name} has no constructor`));
  for (const fn of cls.functions) defineFunction(fn);
  for (const member of node.members) {
    if (ts.isPropertyDeclaration(member) && cx.program.units.has(member)) placeDeclaration(cx, member);
    if (ts.isClassStaticBlockDeclaration(member)) {
      const block = cx.block(cx.span(member), () => lowerStatements(cx, member.body.statements));
      cx.emit(cx.hir.stmt("block", { block }, block.span));
    }
  }
}
