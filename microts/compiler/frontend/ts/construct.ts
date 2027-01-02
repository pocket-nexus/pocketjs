// Constructors.
//
// A constructor is a function that returns the instance. While it runs, each field is a
// local: first the parameter properties, then the initialisers in the order of their
// declarations, then the statements. The object is made from the locals where the
// constructor returns, or before the first statement of its body that needs the instance
// itself: one that passes `this` on, calls a method, or has `this` in an arrow function.
// From there on `this` is that object.
//
// TypeScript proves that every field has a value where the constructor returns. Before a
// use of the instance this file asks for the same, and it reports the field that has none.
import ts from "typescript";
import type { HirBlock, HirExpr, HirParam } from "../../hir/nodes.ts";
import { completesNormally } from "../../hir/verify-flow.ts";
import { bug } from "../../support/assert.ts";
import type { LocalId, TyId } from "../../support/ids.ts";
import { declarationOf } from "../../syntax/ts-util.ts";
import { absentValue, canBe } from "./absence.ts";
import { coerceTo, widenInferred } from "./coerce.ts";
import { assignedFields, usesInstance } from "./construct-syntax.ts";
import type { FnContext, ProgramContext } from "./context.ts";
import { hoist, symbolOf, withoutParentheses } from "./decls.ts";
import { check, lowerStmt, synth } from "./dispatch.ts";
import type { ClassEntity, FieldInit, FnEntity } from "./entities.ts";
import { isNamedAccess, type NamedAccess } from "./exprs-kit.ts";
import { lowerParameters } from "./params.ts";
import { symbolAt } from "./resolve.ts";
import { hasModifier, instanceType, openTypeParams } from "./signatures.ts";
import { isLiteralField } from "./types-literal.ts";

type FieldNode = ts.PropertyDeclaration | ts.ParameterDeclaration;

/** A field of the instance that is being built. */
interface Slot {
  readonly node: FieldNode;
  readonly name: string;
  readonly optional: boolean;
  /** Null until something refers to the field. */
  local: LocalId | null;
  /** Whether the statement that declares the local is made. */
  declared: boolean;
}

/** The instance a constructor is building, until `complete`. */
export interface Construction {
  readonly cls: ClassEntity;
  /** The parameter properties, then the fields the class declares. */
  readonly slots: ReadonlyMap<ts.Node, Slot>;
  /** The names of fields without a value at the statement being lowered that needs the instance. */
  missing: readonly string[];
  /** Initialisers and statements with a use of `this` that was reported: one report each. */
  readonly reported: Set<ts.Node>;
  /** Whether the object exists and `this` is a local that holds it. */
  complete: boolean;
}

function constructionOf(cls: ClassEntity): Construction {
  const { cx, node } = cls.ctor ?? bug(`${cls.name} has no constructor`);
  if (cx.construction !== null) return cx.construction;
  const parameters = (node?.parameters ?? []).filter((param) => ts.isParameter(param) && ts.isParameterPropertyDeclaration(param, param.parent));
  const properties = cls.node.members.filter(ts.isPropertyDeclaration).filter((member) => !hasModifier(member, ts.SyntaxKind.StaticKeyword) && !hasModifier(member, ts.SyntaxKind.AccessorKeyword));
  const slots = new Map<ts.Node, Slot>();
  for (const field of [...parameters, ...properties]) {
    // A field with a computed name, or a quoted one that looks private, was reported with the class.
    const name = cx.checker.getSymbolAtLocation(field.name)?.name;
    if (name !== undefined && (ts.isPrivateIdentifier(field.name) || !name.startsWith("#"))) slots.set(field, { node: field, name, optional: field.questionToken !== undefined, local: null, declared: false });
  }
  cx.construction = { cls, slots, missing: [], reported: new Set(), complete: false };
  return cx.construction;
}

// ------------------------------------------------------------------------------------
// The body
// ------------------------------------------------------------------------------------

/** Field initialisers, parameters with their properties, statements, and the `return` of the instance. */
export function lowerConstructorBody(fn: FnEntity): { readonly params: readonly HirParam[]; readonly body: HirBlock } {
  const { cx, node } = fn;
  const cls = fn.owner ?? bug(`${fn.name} has no class`);
  const built = constructionOf(cls);
  const at = node ?? cls.node;
  const statements = node?.body !== undefined && ts.isBlock(node.body) ? node.body.statements : [];

  const { stmts, value: params } = cx.collect(() => {
    // JavaScript initialises the fields before the defaults of the parameters.
    const slots = [...built.slots.values()];
    for (const slot of slots) if (!ts.isParameter(slot.node)) initialiseSlot(cx, cls, slot);
    const made = lowerParameters(fn);
    for (const slot of slots) if (ts.isParameter(slot.node)) initialiseSlot(cx, cls, slot);
    hoist(cx, statements, "local");
    for (const [i, statement] of statements.entries()) {
      if (!built.complete && usesInstance(statement, (expr) => slotAt(cx, built, expr))) {
        built.missing = unassigned(cx, built, statements.slice(0, i));
        if (built.missing.length === 0) holdInstance(cx, built, statement);
      }
      step(cx, built, () => lowerBuilding(cx, built, statement));
    }
    return made;
  });
  const end = completesNormally(cx.types, stmts) ? cx.collect(() => emitReturn(cx, built, at)).stmts : [];
  return { params, body: cx.hir.block([...stmts, ...end], cx.span(at)) };
}

/**
 * Runs `build`, and declares the fields it refers to before the statements it emits. A field
 * with a value of its own is declared with the value: it can have a local before that, when
 * the type of the class asked for the initialiser of a later field.
 */
function step(cx: FnContext, built: Construction, build: () => void): void {
  const { stmts } = cx.collect(build);
  for (const slot of built.slots.values()) {
    const hasValue = ts.isParameter(slot.node) || slot.node.initializer !== undefined;
    if (slot.local !== null && !slot.declared && !hasValue) declareSlot(cx, slot, absentField(cx, slot));
  }
  for (const stmt of stmts) cx.emit(stmt);
}

/** `this.x = value` as the first use of the field declares its local; any other statement is lowered by its kind. */
function lowerBuilding(cx: FnContext, built: Construction, node: ts.Statement): void {
  const expression = ts.isExpressionStatement(node) ? withoutParentheses(node.expression) : null;
  if (!built.complete && expression !== null && ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const slot = slotAt(cx, built, withoutParentheses(expression.left));
    if (slot !== null && slot.local === null) {
      const value = check(cx, expression.right, slotType(cx, built.cls, slot));
      // The value can have assigned the field too.
      if (slot.local === null) return declareSlot(cx, slot, value);
      return cx.emit(cx.hir.exprStmt(cx.hir.assign(cx.hir.localRef(slot.local, cx.span(expression.left)), "set", value, cx.span(expression))));
    }
  }
  lowerStmt(cx, node);
}

function initialiseSlot(cx: FnContext, cls: ClassEntity, slot: Slot): void {
  const { node } = slot;
  if (ts.isParameter(node)) return declareSlot(cx, slot, parameterValue(cx, node));
  if (node.initializer === undefined) return;
  if (node.type !== undefined) {
    const { initializer } = node;
    const ty = slotType(cx, cls, slot);
    return step(cx, constructionOf(cls), () => declareSlot(cx, slot, check(cx, initializer, ty)));
  }
  const { stmts, value } = fieldInit(cls, node);
  step(cx, constructionOf(cls), () => {
    for (const stmt of stmts) cx.emit(stmt);
    declareSlot(cx, slot, value ?? cx.poisoned(node));
  });
}

function parameterValue(cx: FnContext, { name }: ts.ParameterDeclaration): HirExpr {
  const entity = cx.program.entities.get(symbolOf(cx, { name }));
  // TypeScript rejects a pattern as a parameter property.
  const local = entity?.kind === "variable" && entity.binding?.kind === "local" ? entity.binding.local : bug("a parameter property has no local");
  return cx.hir.localRef(local, cx.span(name));
}

function declareSlot(cx: FnContext, slot: Slot, value: HirExpr | null): void {
  slot.local ??= slotLocal(cx, slot, value?.ty ?? null);
  slot.declared = true;
  cx.emit(cx.hir.let(slot.local, value, cx.span(slot.node)));
}

// ------------------------------------------------------------------------------------
// The instance
// ------------------------------------------------------------------------------------

/** Stores the object in a local, which is `this` from here on. */
function holdInstance(cx: FnContext, built: Construction, at: ts.Node): void {
  cx.receiver = cx.temp(instance(cx, built, at), "this");
  built.complete = true;
}

/** `return` inside a constructor, or its end when `node` is null. */
export function returnInstance(cx: FnContext, built: Construction, node: ts.Expression | null, at: ts.Node): void {
  if (node !== null) cx.unsupported(node, "a constructor that returns a value", "return from the constructor without a value, or use a function that makes the object");
  emitReturn(cx, built, at);
}

function emitReturn(cx: FnContext, built: Construction, at: ts.Node): void {
  const value = built.complete ? cx.hir.localRef(cx.receiver ?? bug("the instance has no local"), cx.span(at)) : instance(cx, built, at);
  cx.emit(cx.hir.return(value, cx.span(at)));
}

/** The object with the values the fields have. */
function instance(cx: FnContext, { cls, slots }: Construction, at: ts.Node): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(at);
  const ty = instanceType(cls, cx);
  const target = types.get(ty);
  // The type lowering reported why the class has no type.
  if (target.kind !== "object") return cx.poisoned(at);
  const { fields } = types.shape(target.shape);
  // A member that was reported with the class has no slot.
  if (fields.some(({ name, optional }) => !optional && ![...slots.values()].some((slot) => slot.name === name))) return cx.poisoned(at);
  const parts = [...slots.values()].flatMap((slot) => {
    const field = fields.find(({ name }) => name === slot.name) ?? bug(`${cls.name}.${slot.name} is not in the type of the class`);
    const fieldTy = field.optional ? types.option(field.ty) : field.ty;
    if (slot.local === null && slot.optional) return [];
    const value = slot.local === null ? (absentField(cx, slot) ?? cx.poisoned(slot.node)) : hir.localRef(slot.local, span);
    return [{ kind: "field" as const, name: slot.name, value: coerceTo(cx, value, fieldTy, slot.node), span }];
  });
  return hir.expr("object", { shape: target.shape, parts }, ty, span);
}

/** The fields that some path to the statement after `before` leaves without a value. */
function unassigned(cx: FnContext, built: Construction, before: readonly ts.Statement[]): readonly string[] {
  const assigned = assignedFields(before, (expr) => slotAt(cx, built, expr));
  return [...built.slots.values()].filter((slot) => {
    if (ts.isParameter(slot.node) || slot.node.initializer !== undefined || assigned === null || assigned.has(slot)) return false;
    return !isAbsentable(cx, slotType(cx, built.cls, slot));
  }).map(({ name }) => name);
}

/** What a field without an initialiser holds at first: `undefined`, where its type has that value. */
function absentField(cx: FnContext, slot: Slot): HirExpr | null {
  const ty = slot.local === null ? slotType(cx, constructionClass(cx), slot) : cx.hir.localInfo(slot.local).ty;
  const span = cx.span(slot.node);
  return canBe(cx, ty, "undefined") ? absentValue(cx, "undefined", ty, span) : null;
}

function constructionClass(cx: FnContext): ClassEntity {
  return cx.construction?.cls ?? bug("no constructor is being lowered");
}

function isAbsentable(cx: FnContext, ty: TyId): boolean {
  return ty === cx.types.error || canBe(cx, ty, "undefined");
}

// ------------------------------------------------------------------------------------
// `this` and its fields
// ------------------------------------------------------------------------------------

/** The expression `this`. */
export function lowerThis(cx: FnContext, node: ts.Node): HirExpr {
  const around = cx.thisContext;
  if (around?.receiver != null) return cx.hir.localRef(around.receiver, cx.span(node));
  const built = around?.construction ?? null;
  if (built !== null) {
    const part = constructedPart(node);
    if (built.reported.has(part)) return cx.poisoned(node);
    built.reported.add(part);
    const [first] = built.missing;
    const slot = [...built.slots.values()].find(({ name }) => name === first);
    const isNested = cx !== around;
    cx.error("MT2011", node, first === undefined ? "`this` is used before the object exists" : `\`this\` is used before \`${first}\` has a value`, {
      labels: slot === undefined ? [] : [{ span: cx.span(slot.node), message: "this field has no value yet" }],
      help: isNested
        ? "write the function as a method: an object cannot hold a function that holds the object"
        : "give every field a value before the first use of the whole object; compute a value with a function of the fields it needs",
    });
    return cx.poisoned(node);
  }
  return cx.unsupported(node, "`this` outside of a method", "use the name of the class for its static members, and a class for an object with methods");
}

/** The initialiser of a field, or the statement of the constructor, that contains the node, also inside a function it creates. */
function constructedPart(node: ts.Node): ts.Node {
  let part = node;
  let statement: ts.Node | null = null;
  while (!ts.isPropertyDeclaration(part) && !ts.isConstructorDeclaration(part) && !ts.isSourceFile(part)) {
    if (ts.isFunctionLike(part)) statement = null;
    else if (ts.isStatement(part) && !ts.isBlock(part)) statement ??= part;
    part = part.parent;
  }
  return statement ?? part;
}

/**
 * `this.x` while the constructor builds the instance: the local of the field, which is also
 * the target of `this.x = …`. Null everywhere else: `this.x` is then the field of a value.
 */
export function constructionField(cx: FnContext, node: NamedAccess): HirExpr | null {
  const { construction: built } = cx;
  if (built === null || built.complete) return null;
  const slot = slotAt(cx, built, node);
  if (slot === null) return null;
  slot.local ??= slotLocal(cx, slot, null);
  return cx.hir.localRef(slot.local, cx.span(node));
}

function slotAt(cx: FnContext, { slots }: Construction, node: ts.Expression): Slot | null {
  if (!isNamedAccess(node)) return null;
  if (withoutParentheses(node.expression).kind !== ts.SyntaxKind.ThisKeyword) return null;
  const symbol = symbolAt(cx.program.program, node);
  const declaration = symbol === undefined ? undefined : declarationOf(symbol);
  return declaration === undefined ? null : (slots.get(declaration) ?? null);
}

function slotLocal(cx: FnContext, slot: Slot, known: TyId | null): LocalId {
  const ty = known ?? slotType(cx, constructionClass(cx), slot);
  return cx.local({ name: slot.name, ty, mutable: true, origin: "temp", span: cx.span(slot.node) });
}

/** The type of the local: the annotation of the field, or what its value has. */
function slotType(cx: FnContext, cls: ClassEntity, { node, optional }: Slot): TyId {
  const { types } = cx;
  if (node.type !== undefined) {
    const ty = cx.lowerTypeNode(node.type);
    return optional ? types.option(ty) : ty;
  }
  if (ts.isParameter(node)) return parameterValue(cx, node).ty;
  // TypeScript infers the type of a field without both from the constructor.
  if (node.initializer === undefined) return cx.lowerType(cx.tsType(node), node);
  return fieldInit(cls, node).value?.ty ?? types.error;
}

// ------------------------------------------------------------------------------------
// Fields without an annotation
// ------------------------------------------------------------------------------------

/**
 * The type of an instance field without an annotation, asked by the type lowering: that of
 * its initialiser. The initialiser is lowered in the context of the constructor, which
 * takes it from `fieldInit` when it builds the instance.
 */
export function inferFieldType(program: ProgramContext, declaration: ts.PropertyDeclaration): TyId {
  const cls = ts.isClassDeclaration(declaration.parent) ? program.classes.get(declaration.parent) : undefined;
  if (cls === undefined) return program.types.error;
  const { value } = fieldInit(cls, declaration);
  const depends = value === null || program.types.containsParam(value.ty);
  if (depends) {
    program.error("MT2009", declaration.name, `the type of the field depends on ${value === null ? "its own initialiser" : "a type parameter of the class"}`, {
      help: "write the type of the field",
    });
  }
  return value === null || depends ? program.types.error : value.ty;
}

/** The lowered initialiser of an instance field. `value` is null when the initialiser refers to the field itself. */
export function fieldInit(cls: ClassEntity, declaration: ts.PropertyDeclaration): FieldInit {
  const known = cls.fieldInits.get(declaration);
  if (known !== undefined) return known;
  const init: FieldInit = { value: null, stmts: [] };
  cls.fieldInits.set(declaration, init);
  const ctor = cls.ctor ?? bug(`${cls.name} has no constructor`);
  const { cx } = ctor;
  openTypeParams(ctor);
  constructionOf(cls);
  const { initializer } = declaration;
  if (initializer === undefined) return bug("a field without an initialiser has no value");
  const type = cx.tsType(declaration);
  const { stmts, value } = cx.collect(() => (isLiteralField(declaration, type) ? check(cx, initializer, cx.lowerType(type, declaration)) : widenInferred(cx, synth(cx, initializer))));
  init.stmts = stmts;
  init.value = value;
  return init;
}
