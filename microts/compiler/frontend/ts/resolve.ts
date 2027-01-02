// What an identifier or a member access denotes, by the symbol the checker gives it.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import type { DefId, LocalId } from "../../support/ids.ts";
import type { TsProgram } from "../../syntax/program.ts";
import { declarationOf, skipWrappers } from "../../syntax/ts-util.ts";
import type { WellKnown } from "../../syntax/wellknown.ts";
import type { LiteralValue } from "../../types/keys.ts";
import type { FnContext, ProgramContext } from "./context.ts";
import { bindingOf } from "./decls.ts";
import type { AccessorEntity, ClassEntity, FnEntity } from "./entities.ts";

export type Denotation =
  | { readonly kind: "local"; readonly local: LocalId }
  /** A module-level binding, or a binding an extern module declares. */
  | { readonly kind: "global"; readonly def: DefId }
  /**
   * A function of the program: a declaration, a `const` under the const-function rule, a
   * static method, or the method an instance has. `functionRef` in `signatures.ts` makes
   * the expression, which is a `fnRef` or a `lambda`. For an instance method the receiver
   * is argument 0 of the call.
   */
  | { readonly kind: "function"; readonly fn: FnEntity }
  | { readonly kind: "externFn"; readonly def: DefId }
  | { readonly kind: "accessor"; readonly accessor: AccessorEntity }
  | { readonly kind: "class"; readonly cls: ClassEntity }
  /** An enum object. Its members are `enumMember`. */
  | { readonly kind: "enum"; readonly symbol: ts.Symbol }
  /** `value` is null when the member is computed; its type is then reported as MT1044. */
  | { readonly kind: "enumMember"; readonly value: LiteralValue | null }
  | { readonly kind: "typeParam"; readonly symbol: ts.Symbol }
  /** An API of the framework or of the standard library of MicroTS. */
  | { readonly kind: "wellKnown"; readonly api: WellKnown }
  /** `import * as ns`. A member of it is resolved by itself. */
  | { readonly kind: "namespace" }
  /** The global `undefined`. */
  | { readonly kind: "undefined" }
  /** A property of an object type of the application: the type of the object decides what it is. */
  | { readonly kind: "property"; readonly symbol: ts.Symbol }
  /** A declaration of JavaScript's library: `Math`, `console.log`, `push` of an array. */
  | { readonly kind: "library"; readonly symbol: ts.Symbol }
  /** `arguments`, and a symbol no other kind covers. Not reported yet. */
  | { readonly kind: "unknown"; readonly symbol: ts.Symbol | null }
  /** A declaration that was rejected. Reported: the use is `cx.poisoned(node)`. */
  | { readonly kind: "rejected" };

/**
 * Resolves `x`, `a.b`, `a["b"]`, or the name in `{ x }`. A reference to a variable makes
 * its declaration if that has not happened, so a `local` or `global` has its type.
 */
export function resolve(cx: FnContext, node: ts.Node): Denotation {
  const found = denotationOf(cx.program, symbolAt(cx.program.program, node), node);
  return hasNamedOwner(node) || isOfValue(found) ? found : { kind: "unknown", symbol: null };
}

/**
 * Whether the object of a member access is a name. `make().count` for a static member has
 * an object that is evaluated, and no class exists as a value: the access is then lowered
 * as that of a property, which reports the object.
 */
export function hasNamedOwner(node: ts.Node): boolean {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return true;
  const owner = skipWrappers(node.expression);
  return ts.isIdentifier(owner) || owner.kind === ts.SyntaxKind.ThisKeyword || ((ts.isPropertyAccessExpression(owner) || ts.isElementAccessExpression(owner)) && hasNamedOwner(owner));
}

/** Whether a member belongs to a value, and not to a module, a class or an enum. */
function isOfValue(to: Denotation): boolean {
  if (to.kind === "function") return to.fn.role === "method";
  if (to.kind === "accessor") return (to.accessor.getter ?? to.accessor.setter)?.role === "method";
  return to.kind === "property" || to.kind === "library" || to.kind === "unknown" || to.kind === "rejected";
}

/** What a symbol denotes. `at` is where a problem of a declaration made on demand is reported. */
export function denotationOf(program: ProgramContext, found: ts.Symbol | undefined, at: ts.Node): Denotation {
  const { checker, entities, known } = program;
  if (found === undefined || checker.isUnknownSymbol(found)) return { kind: "unknown", symbol: null };
  if (checker.isUndefinedSymbol(found)) return { kind: "undefined" };
  if (checker.isArgumentsSymbol(found)) return { kind: "unknown", symbol: found };
  const symbol = entities.canonical(found);

  const entity = entities.get(symbol);
  if (entity !== undefined) {
    switch (entity.kind) {
      case "variable":
        return bindingOf(program, entity, at) ?? { kind: "rejected" };
      case "function":
        return { kind: "function", fn: entity };
      case "accessor":
        return { kind: "accessor", accessor: entity };
      case "class":
        return { kind: "class", cls: entity };
      case "externFn":
        return { kind: "externFn", def: entity.def };
      case "externGlobal":
        return { kind: "global", def: entity.def };
      case "rejected":
        return entity;
      default:
        return unreachable(entity, "entity");
    }
  }

  const api = known.classifySymbol(symbol);
  if (api !== undefined) return { kind: "wellKnown", api };
  const { flags } = symbol;
  const declaration = declarationOf(symbol);
  if ((flags & ts.SymbolFlags.EnumMember) !== 0) {
    const value = declaration !== undefined && ts.isEnumMember(declaration) ? checker.getConstantValue(declaration) : undefined;
    return { kind: "enumMember", value: value ?? null };
  }
  if ((flags & ts.SymbolFlags.Enum) !== 0) return { kind: "enum", symbol };
  if ((flags & ts.SymbolFlags.TypeParameter) !== 0) return { kind: "typeParam", symbol };
  if (isModuleNamespace(symbol)) return { kind: "namespace" };
  if (isOfLibrary(program, symbol)) return { kind: "library", symbol };
  if ((flags & ts.SymbolFlags.ClassMember) !== 0) return { kind: "property", symbol };
  // The declaration is in the application and made no entity: the statement around it was rejected.
  if (declaration !== undefined && program.program.isApplicationFile(declaration.getSourceFile())) return { kind: "rejected" };
  return { kind: "unknown", symbol };
}

/** Reports an API that belongs to the other framework, and returns whether it does. */
export function isForeignApi(cx: FnContext, api: WellKnown, at: ts.Node): boolean {
  const { dialect } = cx.hir;
  if (api.dialect === "core" || api.dialect === dialect) return false;
  cx.error("MT0020", at, `${at.getText()} belongs to ${api.dialect === "vue" ? "Vue" : "Solid"}, and this is a ${dialect === "vue" ? "Vue" : "Solid"} application`);
  return true;
}

/** The symbol of the value a name or a member access stands for. Aliases are not resolved. */
export function symbolAt(program: TsProgram, node: ts.Node): ts.Symbol | undefined {
  const { checker } = program;
  if (ts.isPropertyAccessExpression(node)) return program.symbolOf(node.name);
  if (ts.isElementAccessExpression(node)) {
    return ts.isStringLiteralLike(node.argumentExpression) ? program.symbolOf(node.argumentExpression) : undefined;
  }
  // In `{ x }` the name is that of the property; the value is another symbol.
  if (ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node) {
    return checker.getShorthandAssignmentValueSymbol(node.parent);
  }
  if (ts.isIdentifier(node) && ts.isExportSpecifier(node.parent)) return checker.getExportSpecifierLocalTargetSymbol(node.parent);
  return program.symbolOf(node);
}

/** The expression for a variable. A flow-narrowed type is not applied: `narrowReference` does that. */
export function variableRef(cx: FnContext, to: Extract<Denotation, { readonly kind: "local" | "global" }>, at: ts.Node): HirExpr {
  return to.kind === "local" ? cx.hir.localRef(to.local, cx.span(at)) : cx.hir.globalRef(to.def, cx.span(at));
}

function isModuleNamespace(symbol: ts.Symbol): boolean {
  return (symbol.flags & ts.SymbolFlags.ValueModule) !== 0 && symbol.declarations?.every((node) => ts.isSourceFile(node) || ts.isStringLiteral(node.parent)) !== false;
}

/** Whether TypeScript's own library files declare the symbol. */
function isOfLibrary({ program }: ProgramContext, symbol: ts.Symbol): boolean {
  return symbol.declarations?.some((node) => program.program.isSourceFileDefaultLibrary(node.getSourceFile())) === true;
}
