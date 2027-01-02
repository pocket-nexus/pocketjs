// ts.Type → TypeForm: what constructor of the type universe a TypeScript type is.
import ts from "typescript";
import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { TypeMatch } from "../../syntax/wellknown.ts";
import type { WellKnownTypeName } from "../../syntax/wellknown-modules.ts";
import { ABSENCES, withAbsences } from "../../types/absence.ts";
import type { LiteralValue } from "../../types/keys.ts";
import { newtypeForm } from "./types-brand.ts";
import { hasFlag, isReference, problem, type TypeEnv, type TypeForm, typeText } from "./types-form.ts";
import { literalValueOf } from "./types-literal.ts";
import { UnchangedCopies } from "./types-mapped.ts";
import { intersectionForm, isRecord, objectForm, presentParameterUnion } from "./types-object.ts";

/** The flags of a type that holds nothing but `undefined`. */
const UNDEFINED = ts.TypeFlags.Undefined | ts.TypeFlags.Void;

/** The forms of one program's types, computed once per type. */
export class TypeForms {
  private readonly structures = new Map<ts.Type, TypeForm>();
  private readonly forms = new Map<ts.Type, TypeForm>();
  private readonly copies: UnchangedCopies;

  constructor(readonly env: TypeEnv) {
    this.copies = new UnchangedCopies(env, (type) => this.structureOf(type));
  }

  of(type: ts.Type): TypeForm {
    let form = this.forms.get(type);
    if (form === undefined) {
      const source = this.copies.sourceOf(type);
      form = source === undefined ? this.structureOf(type) : { kind: "same", as: source };
      this.forms.set(type, form);
    }
    return form;
  }

  /** The form of the type behind every `same`. */
  resolved(type: ts.Type): Exclude<TypeForm, { readonly kind: "same" }> {
    let form = this.of(type);
    while (form.kind === "same") form = this.of(form.as);
    return form;
  }

  private structureOf(type: ts.Type): TypeForm {
    let form = this.structures.get(type);
    if (form === undefined) {
      form = describe(type, this.env);
      this.structures.set(type, form);
    }
    return form;
  }
}

/** The types a form is built from. */
export function partsOf(form: TypeForm): readonly ts.Type[] {
  switch (form.kind) {
    case "leaf":
    case "number":
    case "param":
    case "enum":
    case "problem":
      return [];
    case "same":
      return [form.as];
    case "array":
      return [form.elem];
    case "tuple":
      return form.elems;
    case "option":
    case "cell":
      return [form.inner];
    case "newtype":
      return [form.base];
    case "cap":
      return form.inner === "string" ? [] : [form.inner];
    case "fn":
      return [...form.params.map((param) => param.type), form.ret];
    case "task":
      return [form.result];
    case "object":
      return form.fields.map((field) => field.type);
    case "union":
      return form.members;
    default:
      return unreachable(form, "type form");
  }
}

function describe(type: ts.Type, env: TypeEnv): TypeForm {
  const { checker, types, known } = env;
  if (hasFlag(type, ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    return problem("MT1031", type, `${typeText(type, env)} has no native representation`, { help: "write the type of the value" });
  }
  const match = known.matchType(type);
  const wellKnown = match === undefined ? undefined : wellKnownForm(type, match, env);
  if (wellKnown !== undefined) return wellKnown;

  if (hasFlag(type, ts.TypeFlags.Never)) return leaf(types.never);
  if (hasFlag(type, UNDEFINED)) return leaf(types.unit);
  if (hasFlag(type, ts.TypeFlags.Null)) return leaf(types.null);
  // `boolean` is the union of its two literal types.
  if (hasFlag(type, ts.TypeFlags.Boolean)) return leaf(types.bool);
  const value = literalValueOf(type, checker);
  if (value !== undefined) return literalForm(type, [value], aliasName(type) ?? nameOfOneMemberEnum(type, checker), env);
  if (hasFlag(type, ts.TypeFlags.String)) return leaf(types.str);
  if (hasFlag(type, ts.TypeFlags.Number)) return { kind: "number" };
  if (hasFlag(type, ts.TypeFlags.Enum)) {
    return problem("MT1044", type, `the enum ${typeText(type, env)} has a member whose value is computed`, {
      help: "give every member a literal value",
      ...enumDeclaration(type),
    });
  }
  if (hasFlag(type, ts.TypeFlags.TypeParameter)) return typeParameterForm(type, checker);
  if (type.isUnion()) return unionForm(type, env);
  if (type.isIntersection()) return intersectionForm(type, env);
  if (checker.isTupleType(type) && isReference(type)) return tupleForm(type, env);
  if (checker.isArrayType(type) && isReference(type)) {
    return { kind: "array", elem: checker.getTypeArguments(type)[0] ?? bug("an array type has no element type") };
  }
  if (hasFlag(type, ts.TypeFlags.Object)) return objectForm(type, env);
  return unrepresentable(type, env);
}

function leaf(ty: TyId): TypeForm {
  return { kind: "leaf", ty };
}

function aliasName(type: ts.Type): string | null {
  return type.aliasSymbol !== undefined && type.aliasTypeArguments === undefined ? type.aliasSymbol.name : null;
}

/** Undefined for a well-known type whose structure already says what it is. */
function wellKnownForm(type: ts.Type, match: TypeMatch, env: TypeEnv): TypeForm | undefined {
  const { types } = env;
  const { wellKnown } = match;
  switch (wellKnown.kind) {
    case "numeric":
      return leaf(types[wellKnown.ty]);
    case "unit":
      switch (wellKnown.unit) {
        case "px":
          return leaf(types.newtypeOf(types.internNewtype("Px", types.f32, "px")));
        case "deg":
          return leaf(types.newtypeOf(types.internNewtype("Deg", types.f32, "deg")));
        case "ms":
          return leaf(types.newtypeOf(types.internNewtype("Ms", types.f32, "ms")));
        case "color":
          // ABGR bits.
          return leaf(types.newtypeOf(types.internNewtype("Color", types.u32, "color")));
        default:
          return unreachable(wellKnown.unit, "unit");
      }
    case "type":
      return namedForm(type, wellKnown.name, match, env);
    case "unsupported":
    case "std":
    case "solid":
    case "vue":
    case "component":
    case "task":
    case "input":
    case "animation":
    case "lifecycle":
      return bug(`a type was classified as the value "${wellKnown.kind}"`);
    default:
      return unreachable(wellKnown, "well-known type");
  }
}

function namedForm(type: ts.Type, name: WellKnownTypeName, match: TypeMatch, env: TypeEnv): TypeForm | undefined {
  const { types } = env;
  switch (name) {
    case "Cap":
      return capForm(type, match, env);
    case "StyleClass":
      // The id of a style in the UI core's table.
      return leaf(types.newtypeOf(types.internNewtype("StyleClass", types.i32, "style")));
    case "NodeRef":
      return leaf(types.noderef);
    case "JSX.Element":
      return leaf(types.view);
    case "Setter":
      return { kind: "cell", inner: match.args?.[0] ?? setterValue(type), access: "write", flavor: "solid-signal" };
    case "Context":
    case "InjectionKey":
      return {
        kind: "cell",
        inner: match.args?.[0] ?? bug(`${name} has no type argument`),
        access: "read",
        flavor: "context",
      };
    case "Ref":
      return { kind: "cell", inner: refValue(type, env), access: "readwrite", flavor: "vue-ref" };
    case "ShallowRef":
      return { kind: "cell", inner: refValue(type, env), access: "readwrite", flavor: "vue-shallow-ref" };
    case "ComputedRef":
      return { kind: "cell", inner: refValue(type, env), access: "read", flavor: "vue-computed" };
    case "WritableComputedRef":
    case "ModelRef":
      return { kind: "cell", inner: refValue(type, env), access: "readwrite", flavor: "vue-computed" };
    case "Accessor": // () => T
    case "Signal": // [Accessor<T>, Setter<T>]
    case "MaybeRef": // unions of a value and a ref, which have no one representation
    case "MaybeRefOrGetter":
      return undefined;
    default:
      return unreachable(name, "well-known type name");
  }
}

/** `T` of a Setter whose type arguments the checker dropped: every overload is `<U extends T>(…)`. */
function setterValue(type: ts.Type): ts.Type {
  const value = type.getCallSignatures()[0]?.getTypeParameters()?.[0]?.getConstraint();
  return value ?? bug("the Setter type of solid-js has another structure than expected");
}

/** What reading `.value` gives. The refs of Vue can have another type for writes. */
function refValue(type: ts.Type, { checker }: TypeEnv): ts.Type {
  const property = checker.getPropertyOfType(type, "value");
  return property === undefined ? bug("a ref type of vue has no property `value`") : checker.getTypeOfSymbol(property);
}

function capForm(type: ts.Type, { brand, args }: TypeMatch, env: TypeEnv): TypeForm {
  const inner = brand?.base ?? args?.[0];
  const bound = brand?.payload ?? args?.[1];
  if (inner === undefined || bound === undefined) return bug("Cap has neither a brand nor type arguments");
  const capacity = bound.isNumberLiteral() ? bound.value : 0;
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    return problem("MT1038", type, `the capacity ${typeText(bound, env)} is not a positive integer literal`, {
      help: "write the capacity as a number, as in `Cap<string, 32>`",
    });
  }
  // A comparison narrows the string to a literal; the storage is the same.
  if (hasFlag(inner, ts.TypeFlags.StringLike)) return { kind: "cap", inner: "string", capacity };
  if (env.checker.isArrayType(inner) || inner.isTypeParameter()) return { kind: "cap", inner, capacity };
  return problem("MT1038", type, `a capacity applies to a string or an array, not to ${typeText(inner, env)}`);
}

function typeParameterForm(type: ts.Type, checker: ts.TypeChecker): TypeForm {
  const symbol = type.getSymbol() ?? bug("a type parameter has no symbol");
  if ((symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) === 0) return { kind: "param", symbol };
  // The type of `this` in a class: without inheritance it is the class.
  return { kind: "same", as: checker.getBaseConstraintOfType(type) ?? bug("the type of `this` has no constraint") };
}

function unionForm(type: ts.UnionType, env: TypeEnv): TypeForm {
  const { checker, types } = env;
  const present = type.types.filter((member) => !hasFlag(member, UNDEFINED | ts.TypeFlags.Null));
  const absences = ABSENCES.filter((absent) => type.types.some((member) => hasFlag(member, absent === "null" ? ts.TypeFlags.Null : UNDEFINED)));
  const [only, second] = present;
  if (only === undefined) return leaf(withAbsences(types, types.never, absences));
  if (absences.length > 0) {
    if (second === undefined) return { kind: "option", inner: only, absences };
    // Keeps the alias of `Mode | undefined`, which the list of members does not have.
    const inner = checker.getNonNullableType(type);
    if (inner !== type) return { kind: "option", inner, absences };
  }
  const parameter = presentParameterUnion(type, env);
  if (parameter !== undefined) return parameter;
  const newtype = newtypeForm(type, (part) => isRecord(part, env), env);
  if (newtype !== undefined) return newtype;
  const name = aliasName(type) ?? enumName(type);
  const values = type.types.flatMap((member) => literalValueOf(member, checker) ?? []);
  if (values.length === type.types.length) return literalForm(type, values, name, env);
  const branded = brandedScalar(type, env);
  if (branded !== undefined) return { kind: "same", as: branded };
  // `Row & { kind: "line" }` is one intersection for each member of `Row`. One in which `kind`
  // has two literal types has no value.
  const members = type.types.filter((member) => !member.isIntersection() || !checker.isTypeAssignableTo(member, checker.getNeverType()));
  const [member, other] = members;
  return member !== undefined && other === undefined ? { kind: "same", as: member } : { kind: "union", type, members, name };
}

/** The declaration of an enum, for the type of the enum and for that of one of its members. */
function enumDeclaration(type: ts.Type): { readonly declaration?: ts.Node } {
  const declaration = type.getSymbol()?.declarations?.[0];
  if (declaration === undefined) return {};
  return { declaration: ts.isEnumMember(declaration) ? declaration.parent : declaration };
}

/** The checker evaluates `0 / 0` and `1 / 0` in an enum to a literal type too. */
function literalForm(type: ts.Type, values: readonly LiteralValue[], name: string | null, env: TypeEnv): TypeForm {
  if (values.some((value) => typeof value === "number" && !Number.isFinite(value))) {
    return problem("MT1044", type, `the enum ${typeText(type, env)} has a member whose value is not a finite number`, {
      help: "give every member a finite value",
      ...enumDeclaration(type),
    });
  }
  return { kind: "enum", values, name };
}

/**
 * The branded type in a union of it with unbranded values of its scalar type. The checker
 * forms one for `flag ? count : 0`, for `name ?? ""` and for the merge of a default with a
 * declared property, because the brand does not take part in assignment.
 */
function brandedScalar(type: ts.UnionType, env: TypeEnv): ts.Type | undefined {
  const { checker } = env;
  const branded = type.types.filter((member) => member.isIntersection());
  const [first] = branded;
  const plain = type.types.filter((member) => !member.isIntersection());
  if (first === undefined || plain.length === 0) return undefined;
  const scalar = [checker.getNumberType(), checker.getStringType(), checker.getBooleanType()].find((candidate) =>
    checker.isTypeAssignableTo(first, candidate),
  );
  if (scalar === undefined) return undefined;
  if (!plain.every((member) => !hasFlag(member, ts.TypeFlags.EnumLiteral) && checker.isTypeAssignableTo(member, scalar))) return undefined;
  if (branded.length === 1) return first;
  // A newtype over literals or `boolean` is distributed over its members. Each of them
  // has the form of the whole newtype.
  const forms = branded.map((member) => newtypeForm(member, (part) => isRecord(part, env), env));
  const [newtype] = forms;
  if (newtype?.kind !== "newtype") return undefined;
  return forms.every((form) => form?.kind === "newtype" && form.name === newtype.name && form.base === newtype.base) ? first : undefined;
}

/** The type of an enum with one member is the type of the member. */
function nameOfOneMemberEnum(type: ts.Type, checker: ts.TypeChecker): string | null {
  const member = type.getSymbol()?.valueDeclaration;
  if (member === undefined || !ts.isEnumMember(member)) return null;
  const symbol = checker.getSymbolAtLocation(member.parent.name);
  return symbol === undefined || checker.getDeclaredTypeOfSymbol(symbol).isUnion() ? null : symbol.name;
}

function enumName(type: ts.Type): string | null {
  const symbol = type.getSymbol();
  return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Enum) !== 0 ? symbol.name : null;
}

function tupleForm(type: ts.TypeReference, env: TypeEnv): TypeForm {
  // isTupleType has established that the target is a tuple type.
  const { elementFlags } = type.target as ts.TupleType;
  if (elementFlags.some((flags) => (flags & ts.ElementFlags.Required) === 0)) {
    return problem("MT1041", type, `the tuple ${typeText(type, env)} has an optional or rest element`, {
      help: "use an array, or write an optional element as `T | undefined`",
    });
  }
  return { kind: "tuple", elems: env.checker.getTypeArguments(type).slice(0, elementFlags.length) };
}

function unrepresentable(type: ts.Type, env: TypeEnv): TypeForm {
  const text = typeText(type, env);
  if (hasFlag(type, ts.TypeFlags.BigIntLike)) {
    return problem("MT1033", type, `${text} has no native representation`, { help: "use `i64` or `u64`" });
  }
  if (hasFlag(type, ts.TypeFlags.ESSymbolLike)) {
    return problem("MT1033", type, `${text} is a symbol, which has no native representation`, {
      help: "use a string literal union",
    });
  }
  if (hasFlag(type, ts.TypeFlags.NonPrimitive)) {
    return problem("MT1033", type, "`object` has no native representation", { help: "write the properties of the object" });
  }
  const isOfProperty = hasFlag(type, ts.TypeFlags.Index | ts.TypeFlags.IndexedAccess);
  return problem("MT1040", type, `${text} does not resolve to one concrete type`, {
    help: isOfProperty ? "write one function for each property, or pass a function that reads it: `(o) => o.name`" : "write the concrete type",
  });
}
