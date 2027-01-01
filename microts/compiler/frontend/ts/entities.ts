// What the declarations of the program are to the frontend, by the symbol they declare.
//
// A ts.Symbol stands for one declaration wherever it is referred to, and the checker has
// resolved shadowing, hoisting and imports before it gives one out. One table for the whole
// program therefore replaces a chain of block scopes.
import ts from "typescript";
import type { HirFnSignature } from "../../hir/builder.ts";
import type { HirExpr, HirFnRole, HirLocalOrigin, HirParam, HirStmt } from "../../hir/nodes.ts";
import type { DefId, LocalId, TyId } from "../../support/ids.ts";
import { declarationOf, resolveAlias } from "../../syntax/ts-util.ts";
import type { FnContext, ModuleContext } from "./context.ts";

export type Entity =
  | VariableEntity
  | FnEntity
  | AccessorEntity
  | ClassEntity
  | { readonly kind: "externFn"; readonly def: DefId }
  | { readonly kind: "externGlobal"; readonly def: DefId }
  /** A declaration that was rejected with a diagnostic. A reference to it says nothing more. */
  | { readonly kind: "rejected" };

// Variables

export type Binding =
  | { readonly kind: "local"; readonly local: LocalId }
  | { readonly kind: "global"; readonly def: DefId };

export interface VariableEntity {
  readonly kind: "variable";
  readonly name: string;
  /** Null until the declaration was lowered, and afterwards when it was rejected. */
  binding: Binding | null;
  /** The declaration that makes the binding; null when it was bound directly, as a parameter is. */
  readonly unit: DeclarationUnit | null;
  /** Whether a reference found the type to depend on itself. It is reported once. */
  cyclic: boolean;
}

/** What one kind of declaration makes of the names in it. */
export interface VariableForm {
  /** "module": a `global` definition with a `globalInit`. "local": a `let` of a local. */
  readonly scope: "module" | "local";
  readonly mutable: boolean;
  readonly origin: HirLocalOrigin;
}

/**
 * A `let`/`const` declaration, which is lowered when its statement is reached or when its
 * type is asked for, whichever is first. The statements are placed where it stands.
 */
export interface DeclarationUnit {
  readonly node: ts.VariableDeclaration | ts.ExportAssignment | ts.PropertyDeclaration;
  /** The function whose activation holds the bindings. */
  readonly cx: FnContext;
  readonly form: VariableForm;
  state: "waiting" | "running" | "done";
  stmts: readonly HirStmt[];
}

// Functions

/** The syntax a function definition is made from. */
export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

/**
 * The function type a position asks for. An entry is null where the type is not known yet:
 * a type argument of the call around the lambda that the lambda itself determines. The
 * lambda gets exactly `params.length` parameters, also when it is written with fewer.
 */
export interface ExpectedFn {
  readonly params: readonly (TyId | null)[];
  readonly ret: TyId | null;
}

/**
 * The parameters of a function while they are made, in signature order. The type of one
 * without an annotation is that of its default, which can refer to the ones before it.
 */
export interface ParamDrafts {
  readonly types: TyId[];
  readonly made: ParamDraft[];
  /** Defaults that were lowered for their type, by the position of their parameter. */
  readonly fallbacks: Map<number, HirExpr>;
  /** Whether the types are being found. */
  running: boolean;
}

export interface ParamDraft {
  readonly param: HirParam;
  /** Applies the default and takes the pattern apart. */
  readonly stmts: readonly HirStmt[];
}

export interface FnEntity {
  readonly kind: "function";
  readonly name: string;
  readonly def: DefId;
  readonly role: HirFnRole;
  /** Null for the constructor of a class that does not write one. */
  readonly node: FunctionNode | null;
  /** How a reference is written: `fnRef`, or a `lambda` at the point of reference. */
  readonly form: "fnRef" | "lambda";
  /** The context of the function itself; its parent is the function around the declaration. */
  readonly cx: FnContext;
  /** The class whose instance parameter 0 is, or that the constructor makes. */
  readonly owner: ClassEntity | null;
  /** The annotation of a `const` that holds the function: it gives the signature. */
  readonly annotation: ts.TypeNode | null;
  /** What the position of an inline function asks for. */
  readonly expected: ExpectedFn | null;
  /** Those of the class, then those of the function. */
  readonly typeParamNodes: readonly ts.TypeParameterDeclaration[];
  /** The definitions of `typeParamNodes`. Null until the function is first asked about. */
  typeParams: readonly DefId[] | null;
  /** Types of all parameters, the receiver first. Null until the function is first asked about. */
  paramTypes: readonly TyId[] | null;
  /** The parameters that have been made so far; `params.ts` owns it. */
  readonly params: ParamDrafts;
  /** Null until the result type is known too. */
  signature: HirFnSignature | null;
  body: "waiting" | "running" | "done";
  /** Whether a reference found the result type to depend on itself. It is reported once. */
  cyclic: boolean;
}

/** The initialiser of a field, lowered once: for the type of the field or for the constructor. */
export interface FieldInit {
  /** Null while it is being lowered. */
  value: HirExpr | null;
  stmts: readonly HirStmt[];
}

/** An accessor property of a class: the getter and the setter share one symbol. */
export interface AccessorEntity {
  readonly kind: "accessor";
  readonly name: string;
  getter: FnEntity | null;
  setter: FnEntity | null;
}

export interface ClassEntity {
  readonly kind: "class";
  readonly name: string;
  readonly node: ts.ClassDeclaration;
  readonly module: ModuleContext;
  /** Set by `declareClass`, which needs the entity to declare the members. */
  ctor: FnEntity | null;
  /** Instance methods and accessors, and static methods, in source order. */
  readonly functions: FnEntity[];
  /** The initialisers of instance fields that are lowered, in the context of the constructor. */
  readonly fieldInits: Map<ts.PropertyDeclaration, FieldInit>;
}

// The table

export class EntityTable {
  private readonly entities = new Map<ts.Symbol, Entity>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /** `symbol` may be an import alias, the local side of an export, or a member of an instance of a generic class. */
  get(symbol: ts.Symbol): Entity | undefined {
    return this.entities.get(this.canonical(symbol));
  }

  set(symbol: ts.Symbol, entity: Entity): void {
    this.entities.set(this.canonical(symbol), entity);
  }

  /** The one symbol that stands for the declaration. */
  canonical(symbol: ts.Symbol): ts.Symbol {
    const { checker } = this;
    const target = checker.getExportSymbolOfSymbol(resolveAlias(symbol, checker));
    if ((target.flags & ts.SymbolFlags.Transient) === 0) return target;
    // A member of `Queue<i32>` is a copy of the member that `class Queue<T>` declares.
    const declaration = declarationOf(target);
    const name = declaration !== undefined && ts.isClassElement(declaration) ? declaration.name : undefined;
    return (name === undefined ? undefined : checker.getSymbolAtLocation(name)) ?? target;
  }
}
