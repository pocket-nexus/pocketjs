// Which object types are nominal, and the identity such a type has.
//
// The instances of a class are told apart by their class, whatever fields it has. A type
// on a cycle cannot be identified by its structure, so its declaration identifies it.
// Whether either applies is a property of the declaration and not of the type lowering
// started from; otherwise one type would get a structural and a nominal shape.
import ts from "typescript";
import { bug } from "../../support/assert.ts";
import { aliasDeclarationOf } from "../../syntax/ts-util.ts";
import { forwardedAlias } from "./types-alias.ts";
import { partsOf, type TypeForms } from "./types-describe.ts";
import { type ObjectDecl, type ObjectForm, objectFlagsOf, type TypeForm } from "./types-form.ts";
import { outerTypeParameters } from "./types-object.ts";

/**
 * A generic declaration that refers to ever larger instances of itself reaches infinitely
 * many types. The search stops there; lowering reports the type (MT1042).
 */
const MAX_TYPES = 10_000;

export interface NominalIdentity {
  readonly decl: ObjectDecl;
  readonly args: readonly ts.Type[];
}

export class RecursionQuery {
  private readonly declarations = new Map<ts.Symbol, boolean>();
  private readonly instances = new Map<ts.Type, boolean>();

  constructor(private readonly forms: TypeForms) {}

  /** The identity of a class or of a recursive object type. Null when its structure identifies it. */
  nominal(type: ts.Type, { decl }: ObjectForm): NominalIdentity | null {
    if (decl === null || !(this.isNominal(decl) || this.isCyclicInstance(type, decl))) return null;
    const args = decl.args ?? this.argumentsOfUnion(type, decl);
    return args === null ? null : { decl, args };
  }

  private isNominal(decl: ObjectDecl): boolean {
    return decl.kind !== "type" || this.isRecursive(decl);
  }

  /** Whether the declared type contains an instance of the same declaration. */
  private isRecursive({ symbol }: ObjectDecl): boolean {
    let known = this.declarations.get(symbol);
    if (known === undefined) {
      known = this.reaches(this.declaredType(symbol), (_, form) => form.kind === "object" && form.decl?.symbol === symbol);
      this.declarations.set(symbol, known);
    }
    return known;
  }

  /**
   * The declared type of a mapped alias such as `Partial<T>` has no properties to search:
   * only an instance shows that a property of `P` leads back to `Partial<P>`. A cycle that
   * passes through a nominal declaration is broken there and does not count: two
   * spellings of the instance, of which one is on the cycle, would be two types.
   */
  private isCyclicInstance(type: ts.Type, decl: ObjectDecl): boolean {
    if ((objectFlagsOf(type) & ts.ObjectFlags.Mapped) === 0) return false;
    let known = this.instances.get(type);
    if (known === undefined) {
      known = this.reaches(
        type,
        (other, form) => other === type || (form.kind === "object" && isSameInstance(form.decl, decl)),
        (form) => form.kind !== "object" || form.decl === null || !this.isNominal(form.decl),
      );
      this.instances.set(type, known);
    }
    return known;
  }

  /**
   * The type arguments of a member of a generic union alias. The member is recursive
   * through the alias, so the instance of the union is among the types it reaches. Null
   * when the checker replaced the alias.
   */
  private argumentsOfUnion(type: ts.Type, { union }: ObjectDecl): readonly ts.Type[] | null {
    if (union === null) return bug("a declaration has neither type arguments nor a union");
    const alias = aliasDeclarationOf(union) ?? bug(`${union.name} is not a type alias`);
    const outer = outerTypeParameters(alias, this.forms.env.checker);
    if (alias.typeParameters === undefined) return outer;
    let args: readonly ts.Type[] | null = null;
    this.reaches(type, (other) => {
      if (other.aliasSymbol === undefined || !other.isUnion() || !other.types.includes(type)) return false;
      const instance = forwardedAlias(
        { symbol: other.aliasSymbol, args: other.aliasTypeArguments ?? [] },
        this.forms.env.checker,
      );
      if (instance.symbol !== union) return false;
      args = instance.args;
      return true;
    });
    return args === null ? null : [...outer, ...args];
  }

  private declaredType(symbol: ts.Symbol): ts.Type {
    const { checker } = this.forms.env;
    const node = symbol.declarations?.[0];
    // A member of a union alias: its symbol is that of the type literal.
    if (node !== undefined && ts.isTypeLiteralNode(node)) return checker.getTypeFromTypeNode(node);
    return checker.getDeclaredTypeOfSymbol(symbol);
  }

  /** Whether `hit` holds for a type at least one step below `root`. The search goes below a type when `enter` holds. */
  private reaches(
    root: ts.Type,
    hit: (type: ts.Type, form: TypeForm) => boolean,
    enter: (form: TypeForm) => boolean = () => true,
  ): boolean {
    const seen = new Set<ts.Type>();
    // The iteration of a Set visits the types added during it. `root` enters it only as
    // a part of another type.
    for (const part of edgesOf(root, this.forms.of(root))) seen.add(part);
    for (const type of seen) {
      const form = this.forms.of(type);
      if (hit(type, form)) return true;
      if (seen.size > MAX_TYPES) return false;
      if (!enter(form)) continue;
      for (const part of edgesOf(type, form)) seen.add(part);
    }
    return false;
  }
}

/** An alias of an instance is another ts.Type with the declaration and arguments of it. */
function isSameInstance(a: ObjectDecl | null, b: ObjectDecl): boolean {
  if (a === null || a.symbol !== b.symbol || a.args === null || b.args === null) return false;
  const { args } = b;
  return a.args.length === args.length && a.args.every((arg, position) => arg === args[position]);
}

/**
 * What must have an identity before the type can have one. Type arguments count even where
 * no property uses them: they are part of the identity of a nominal instance, so a type
 * that is an argument of one of its own parts cannot be identified by its structure.
 */
function edgesOf(type: ts.Type, form: TypeForm): readonly ts.Type[] {
  const args = form.kind === "object" ? form.decl?.args : form.kind === "union" ? type.aliasTypeArguments : undefined;
  return args == null ? partsOf(form) : [...partsOf(form), ...args];
}
