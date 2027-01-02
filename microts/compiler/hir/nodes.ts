/**
 * HIR: the program as written, with names resolved and every expression typed.
 *
 * - Tree-structured and generic: a generic function is one definition with type
 *   parameters, and a call site carries the type arguments the checker resolved.
 * - Dialect operations (`solid.*`, `vue.*`, `task.*`, `view.*`) are nodes of their own,
 *   kept as the author wrote them. Nothing here says how they execute.
 * - Conversions the TypeScript checker applies implicitly are explicit `coerce` and
 *   `narrow` nodes, so every expression has exactly the type its node records.
 * - The frontend builds HIR once; no later stage mutates it. Analyses write side tables
 *   keyed by `ExprId`, `LocalId` and `DefId`.
 *
 * Two rules hold for every node:
 *
 * **Aliasing is JavaScript's.** An object, array or tuple is a reference in the source. A
 * local initialised from a place, a parameter, a `for…of` variable and an optional-chain
 * binder name the same object as their source, and a write through one is a write to the
 * other. HIR records the program as written; `analysis/alias.ts` decides for each such
 * binding whether it is a reference to a place or an independent value, and rejects the
 * programs in which the two readings differ and no reference can express the sharing.
 * `HirLocal.mutable` is about the binding only: a field of a `const` object is assignable.
 *
 * **Deferred evaluation is a lambda.** An expression that is evaluated at another time
 * than its parent node, or more than once (a prop getter, the children of a conditional or
 * list region, a bound attribute value, a template interpolation), is a `lambda` of role
 * "thunk". Its captures, and the locals created inside it, then follow from the ordinary
 * rules for functions.
 */

import type { DefId, EnumId, ExprId, FileId, IndexVec, LocalId, ModuleId, ShapeId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { IntrinsicId } from "./intrinsics.ts";
import type { SolidExpr } from "./ops-solid.ts";
import type { TaskExpr } from "./ops-task.ts";
import type { ViewExpr } from "./ops-view.ts";
import type { VueExpr, VueSfcInfo } from "./ops-vue.ts";

export type Dialect = "solid" | "vue";

// ------------------------------------------------------------------------------------
// Program
// ------------------------------------------------------------------------------------

export interface HirProgram {
  readonly dialect: Dialect;
  /** ECMAScript module evaluation order from the entry module: a module follows the modules it imports, except along a cycle. The entry module is last. */
  readonly modules: IndexVec<ModuleId, HirModule>;
  readonly defs: IndexVec<DefId, HirDef>;
  /** Every source binding of every function: parameters, `let`/`const`, loop and row binders, temporaries of desugaring. */
  readonly locals: IndexVec<LocalId, HirLocal>;
  /** The number of `ExprId`s issued. Ids are dense, so a side table over expressions is an array of this length. */
  readonly exprCount: number;
  readonly entry: HirEntry;
}

export type HirEntry =
  /** An application: the root component is mounted when the program starts. */
  | { readonly kind: "app"; readonly module: ModuleId; readonly component: DefId }
  /** State and functions without a view; the host drives the exports of the entry module. */
  | { readonly kind: "headless"; readonly module: ModuleId };

export interface HirModule {
  readonly id: ModuleId;
  readonly file: FileId;
  /** A name derived from the module's path relative to the application root; stable across machines. */
  readonly name: string;
  /** `extern`: a declaration file or host service module. Its definitions are implemented in Rust. */
  readonly kind: "source" | "extern";
  /** Definitions the module declares, in declaration order. */
  readonly items: readonly DefId[];
  /** The function holding the module's top-level statements; null for an extern module. */
  readonly init: DefId | null;
  /** Exported name to definition. A re-export maps to the definition of the module that declares it. */
  readonly exports: ReadonlyMap<string, DefId>;
  /** Modules this one imports, in the order of their first import. */
  readonly imports: readonly ModuleId[];
}

// ------------------------------------------------------------------------------------
// Definitions
// ------------------------------------------------------------------------------------

export type HirDef = HirFnDef | HirGlobalDef | HirTypeParamDef | HirExternFnDef | HirExternGlobalDef;

export type HirFnRole =
  /** A function declaration at module level, or a module-level `const` bound to a function expression and never reassigned. Referenced by `fnRef`. */
  | "function"
  /** An arrow, function expression, nested function declaration or object-literal method. Created by `lambda`. */
  | "lambda"
  /** A class method; parameter 0 is the receiver. */
  | "method"
  /** A class constructor; returns the instance. */
  | "constructor"
  /** The top-level statements of a module. */
  | "module-init"
  /** The `<script setup>` block of a Vue single-file component with its template; see `vue`. */
  | "sfc-setup"
  /** A deferred expression: no parameters, the body is one `return`. Created by `lambda`. */
  | "thunk";

/**
 * Every function-like form of the source is one `fn` definition. Free variables are
 * not recorded here: the closure analysis derives them from `HirLocal.owner`.
 *
 * A class is a shape and its methods: a method takes the receiver as parameter 0 and is
 * generic over the class's type parameters (each method has its own copies). A
 * constructor returns the instance; the frontend lowers `this.x = …` in a constructor to
 * a local per field and builds the object once every field has a value.
 */
export interface HirFnDef {
  readonly kind: "fn";
  readonly id: DefId;
  readonly name: string;
  readonly module: ModuleId;
  readonly span: Span;
  readonly role: HirFnRole;
  /** The lexically enclosing function, or null at module level. */
  readonly parent: DefId | null;
  readonly typeParams: readonly DefId[];
  readonly params: readonly HirParam[];
  readonly ret: TyId;
  readonly async: boolean;
  readonly exported: boolean;
  /**
   * The function is the getter of an accessor property, so a call of it is written as a read of
   * the property. The checker narrows such a property like a field, although each read runs the
   * code again; `analysis/alias-narrowing.ts` decides whether the second read gives the same.
   */
  readonly getter?: true;
  readonly body: HirBlock;
  /** Present exactly when `role` is "sfc-setup". */
  readonly vue: VueSfcInfo | null;
}

/**
 * A parameter. Defaults and optional parameters are desugared by the frontend: the
 * parameter has an `option` type, callers pass an absent value for an omitted argument,
 * and the body starts with the statement that applies the default.
 */
export interface HirParam {
  readonly local: LocalId;
  readonly span: Span;
}

/** A module-level `let`/`const`. Its initialiser is a `globalInit` statement of the module's init function. */
export interface HirGlobalDef {
  readonly kind: "global";
  readonly id: DefId;
  readonly name: string;
  readonly module: ModuleId;
  readonly span: Span;
  readonly ty: TyId;
  readonly mutable: boolean;
  readonly exported: boolean;
}

export interface HirTypeParamDef {
  readonly kind: "typeParam";
  readonly id: DefId;
  readonly name: string;
  readonly span: Span;
  /** The generic function that declares the parameter. */
  readonly owner: DefId;
  readonly constraint: TyId | null;
}

export interface HirExternParam {
  readonly name: string;
  readonly ty: TyId;
}

export interface HirExternFnDef {
  readonly kind: "externFn";
  readonly id: DefId;
  readonly name: string;
  readonly module: ModuleId;
  readonly span: Span;
  readonly params: readonly HirExternParam[];
  readonly ret: TyId;
  /** An async extern function is a host service request: a call yields a task. */
  readonly async: boolean;
}

export interface HirExternGlobalDef {
  readonly kind: "externGlobal";
  readonly id: DefId;
  readonly name: string;
  readonly module: ModuleId;
  readonly span: Span;
  readonly ty: TyId;
  readonly mutable: boolean;
}

export type HirLocalOrigin =
  | "param"
  | "let"
  /** The variable of a `for (let …; …; …)` header. JavaScript gives each iteration its own copy. */
  | "loop"
  /** A `for…of` variable or an optional-chain binder. (A `v-for` alias and a slot parameter are parameters of their lambda.) */
  | "binder"
  /** Introduced by desugaring; has no name in the source. */
  | "temp";

export interface HirLocal {
  readonly id: LocalId;
  readonly name: string;
  readonly ty: TyId;
  readonly mutable: boolean;
  /** The function whose activation holds the binding. A reference from another function is a capture. */
  readonly owner: DefId;
  readonly origin: HirLocalOrigin;
  readonly span: Span;
}

// ------------------------------------------------------------------------------------
// Statements
// ------------------------------------------------------------------------------------

export interface HirBlock {
  readonly stmts: readonly HirStmt[];
  readonly span: Span;
}

export type HirStmt =
  | HirLetStmt
  | HirGlobalInitStmt
  | HirExprStmt
  | HirIfStmt
  | HirWhileStmt
  | HirDoWhileStmt
  | HirForStmt
  | HirForOfStmt
  | HirSwitchStmt
  | HirBreakStmt
  | HirContinueStmt
  | HirReturnStmt
  | HirThrowStmt
  | HirBlockStmt
  | HirLabeledStmt;

/**
 * Declares a local. Type and mutability are in the local table. Destructuring is desugared
 * to several of these. With a null `init` a local whose type admits `undefined` holds that and any other
 * local has no value until it is assigned.
 */
export interface HirLetStmt {
  readonly kind: "let";
  readonly local: LocalId;
  readonly init: HirExpr | null;
  readonly span: Span;
}

/** Initialises a module-level binding. Appears only in a "module-init" function, once per global. */
export interface HirGlobalInitStmt {
  readonly kind: "globalInit";
  readonly def: DefId;
  readonly value: HirExpr;
  readonly span: Span;
}

export interface HirExprStmt {
  readonly kind: "expr";
  readonly expr: HirExpr;
  readonly span: Span;
}

export interface HirIfStmt {
  readonly kind: "if";
  readonly cond: HirExpr;
  readonly then: HirBlock;
  readonly else: HirBlock | null;
  readonly span: Span;
}

export interface HirWhileStmt {
  readonly kind: "while";
  readonly cond: HirExpr;
  readonly body: HirBlock;
  readonly span: Span;
}

export interface HirDoWhileStmt {
  readonly kind: "doWhile";
  readonly body: HirBlock;
  readonly cond: HirExpr;
  readonly span: Span;
}

export interface HirForStmt {
  readonly kind: "for";
  /** `let` statements of "loop" locals, or expression statements. */
  readonly init: readonly HirStmt[];
  readonly cond: HirExpr | null;
  readonly step: HirExpr | null;
  readonly body: HirBlock;
  readonly span: Span;
}

/** Iterates an array or a fixed array. The iterable is read live: a write to it in the body is visible to later iterations. */
export interface HirForOfStmt {
  readonly kind: "forOf";
  readonly binder: LocalId;
  readonly iterable: HirExpr;
  readonly body: HirBlock;
  readonly span: Span;
}

export interface HirSwitchClause {
  /** The `case` labels that share this body, in source order; constant expressions. */
  readonly tests: readonly HirExpr[];
  /** Whether a `default` label is among the labels of this clause. */
  readonly isDefault: boolean;
  readonly body: HirBlock;
  /** Whether the body can complete without `break`, `return` or `continue`, so control enters the next clause. */
  readonly fallsThrough: boolean;
  readonly span: Span;
}

export interface HirSwitchStmt {
  readonly kind: "switch";
  readonly scrutinee: HirExpr;
  /** Source order. A `default` clause may be anywhere; it is tried after every `case`. */
  readonly clauses: readonly HirSwitchClause[];
  /** The checker proved that the `case` labels cover every value of the scrutinee's type. */
  readonly exhaustive: boolean;
  readonly span: Span;
}

export interface HirBreakStmt {
  readonly kind: "break";
  readonly label: string | null;
  readonly span: Span;
}

export interface HirContinueStmt {
  readonly kind: "continue";
  readonly label: string | null;
  readonly span: Span;
}

export interface HirReturnStmt {
  readonly kind: "return";
  readonly value: HirExpr | null;
  readonly span: Span;
}

/**
 * `throw value`: stops the program with a message (a trap). There is no `catch`; the
 * frontend rejects `try`.
 */
export interface HirThrowStmt {
  readonly kind: "throw";
  /** A value of a displayable type, or an `Error` construction lowered to its message. */
  readonly value: HirExpr;
  readonly span: Span;
}

export interface HirBlockStmt {
  readonly kind: "block";
  readonly block: HirBlock;
  readonly span: Span;
}

export interface HirLabeledStmt {
  readonly kind: "labeled";
  readonly label: string;
  readonly body: HirStmt;
  readonly span: Span;
}

// ------------------------------------------------------------------------------------
// Expressions
// ------------------------------------------------------------------------------------

export interface HirExprBase {
  readonly id: ExprId;
  readonly ty: TyId;
  readonly span: Span;
}

export type HirExpr = HirCoreExpr | TaskExpr | ViewExpr | SolidExpr | VueExpr;

export type HirCoreExpr =
  | HirLiteralExpr
  | HirEnumLitExpr
  | HirLocalExpr
  | HirGlobalExpr
  | HirFnRefExpr
  | HirLambdaExpr
  | HirUnaryExpr
  | HirBinaryExpr
  | HirLogicalExpr
  | HirCondExpr
  | HirCallExpr
  | HirIntrinsicExpr
  | HirFieldExpr
  | HirKeyedFieldExpr
  | HirTupleFieldExpr
  | HirIndexExpr
  | HirOptChainExpr
  | HirObjectExpr
  | HirArrayExpr
  | HirTupleExpr
  | HirTemplateExpr
  | HirAssignExpr
  | HirCoerceExpr
  | HirNarrowExpr
  | HirAwaitExpr
  | HirSeqExpr
  | HirErrorExpr;

export type HirLiteral =
  | { readonly kind: "bool"; readonly value: boolean }
  /** Exact for every 64-bit integer type. */
  | { readonly kind: "int"; readonly value: bigint }
  | { readonly kind: "float"; readonly value: number }
  | { readonly kind: "str"; readonly value: string }
  /** `undefined` where the expected type is `void`. */
  | { readonly kind: "unit" }
  /** `undefined` where the expected type is `T | undefined`; the node's type is that option. */
  | { readonly kind: "none" }
  /**
   * `null`. The node's type is `null`, or an option that admits it. After monomorphisation an
   * option of `undefined` that admits `null` holds it below a `some` coercion.
   */
  | { readonly kind: "null" };

/**
 * A constant. The node's type is the literal's own type, or a newtype or `Cap` over it
 * when the frontend folded the wrapping (a `Color` literal is an `int` literal of type
 * `Color`).
 */
export interface HirLiteralExpr extends HirExprBase {
  readonly kind: "literal";
  readonly value: HirLiteral;
}

export interface HirEnumLitExpr extends HirExprBase {
  readonly kind: "enumLit";
  readonly def: EnumId;
  /** Index into `EnumDef.variants`. */
  readonly variant: number;
}

export interface HirLocalExpr extends HirExprBase {
  readonly kind: "local";
  readonly local: LocalId;
}

/** A module-level binding: a `global` or `externGlobal` definition. */
export interface HirGlobalExpr extends HirExprBase {
  readonly kind: "global";
  readonly def: DefId;
}

/** A module-level function, method, constructor or extern function as a value. */
export interface HirFnRefExpr extends HirExprBase {
  readonly kind: "fnRef";
  readonly def: DefId;
  readonly typeArgs: readonly TyId[];
}

/**
 * Creates a closure over the "lambda" or "thunk" definition `def`.
 *
 * A nested function declaration, and a `const` bound to a function expression and never
 * reassigned, have no local: every reference to the name is a `lambda` node at the point
 * of reference. That makes hoisting and mutual recursion ordinary; a reference to the
 * function inside its own body denotes the closure being run.
 */
export interface HirLambdaExpr extends HirExprBase {
  readonly kind: "lambda";
  readonly def: DefId;
  /** Type arguments for a generic nested function; empty otherwise, and empty after monomorphisation. */
  readonly typeArgs: readonly TyId[];
}

/**
 * `isSome` tests a value of any type for presence, which is neither `undefined` nor `null`:
 * `x != null`, and the presence part of a truthiness test. `isNull` and `isUndefined` test
 * for one absent value. The question is that of the source and not of a position in the type,
 * so an instance of a generic function answers it for its own type. The frontend expands
 * every other truthiness test into comparisons (`n !== 0`, `s !== ""`), so a condition is
 * always a `bool`.
 */
export type HirUnaryOp = "not" | "neg" | "bitNot" | "isSome" | "isNull" | "isUndefined";

export interface HirUnaryExpr extends HirExprBase {
  readonly kind: "unary";
  readonly op: HirUnaryOp;
  readonly operand: HirExpr;
}

/**
 * Arithmetic on two operands of one numeric type; the result has that type.
 * `div` and `rem` take floats only: JavaScript's `/` on integers is a float division,
 * which the frontend writes as two `int-to-float` coercions, and integer division and
 * remainder are the intrinsics `num.idiv` and `num.imod`.
 * Shifts take the count modulo the bit width. String concatenation is `template`.
 */
export type HirArithOp = "add" | "sub" | "mul" | "div" | "rem" | "bitAnd" | "bitOr" | "bitXor" | "shl" | "shr" | "ushr";

/**
 * Comparison of two operands of one type; the result is `bool`. `eq`/`ne` take scalars,
 * strings, enums and options of those. Structural equality is the intrinsic `val.equals`.
 */
export type HirCompareOp = "eq" | "ne" | "lt" | "le" | "gt" | "ge";

export type HirBinaryOp = HirArithOp | HirCompareOp;

export interface HirBinaryExpr extends HirExprBase {
  readonly kind: "binary";
  readonly op: HirBinaryOp;
  readonly left: HirExpr;
  readonly right: HirExpr;
}

/**
 * Short-circuit operators. `and`/`or` take and yield `bool`; `a && b` or `a || b` used for
 * its value with operands of another type is a `cond`. `coalesce` takes an option on the left.
 */
export type HirLogicalOp = "and" | "or" | "coalesce";

export interface HirLogicalExpr extends HirExprBase {
  readonly kind: "logical";
  readonly op: HirLogicalOp;
  readonly left: HirExpr;
  readonly right: HirExpr;
}

export interface HirCondExpr extends HirExprBase {
  readonly kind: "cond";
  readonly cond: HirExpr;
  readonly then: HirExpr;
  readonly else: HirExpr;
}

/**
 * A call of a function value. A method call passes the receiver as argument 0.
 * Arguments are complete: an omitted optional argument is a `none` literal.
 * A call of an async function yields a task; see `ops-task.ts`.
 *
 * The callee's type is exactly `fn(argument types) → node type`. Where JavaScript accepts
 * a function of another signature (fewer parameters, a result that is ignored, a
 * parameter of a wider type), the frontend wraps it in a lambda of the expected type.
 *
 * Whether an aggregate argument is passed as a reference (the callee mutates the
 * caller's object) is decided by `analysis/alias.ts` from the callee's body.
 */
export interface HirCallExpr extends HirExprBase {
  readonly kind: "call";
  readonly callee: HirExpr;
  readonly args: readonly HirExpr[];
}

export interface HirIntrinsicExpr extends HirExprBase {
  readonly kind: "intrinsic";
  readonly op: IntrinsicId;
  /** The types a generic intrinsic is applied at, as the checker resolved them; empty after monomorphisation, where the argument and node types carry the same information. */
  readonly typeArgs: readonly TyId[];
  /** An argument at a position listed in `IntrinsicInfo.mutates` is a place expression. */
  readonly args: readonly HirExpr[];
}

/** A property of an object or of one member of a union that every member declares. */
export interface HirFieldExpr extends HirExprBase {
  readonly kind: "field";
  readonly object: HirExpr;
  readonly name: string;
}

/**
 * A property of an object selected by a value: `table[key]` where the object's shape has
 * one property per variant of the key's enum type, all of one type. A place.
 */
export interface HirKeyedFieldExpr extends HirExprBase {
  readonly kind: "keyedField";
  readonly object: HirExpr;
  readonly key: HirExpr;
}

/** An element of a tuple, by constant position. */
export interface HirTupleFieldExpr extends HirExprBase {
  readonly kind: "tupleField";
  readonly object: HirExpr;
  readonly index: number;
}

/**
 * An element of an array or a fixed array.
 *
 * As a read: the application is checked with `noUncheckedIndexedAccess`, so the node's
 * type is `option(elem)` and an index outside the array yields an absent value. The
 * type is `elem` only for a fixed array with a constant index inside it.
 * As the target of an assignment the type is `elem`: an index equal to the length
 * appends, and an index beyond the length is a trap (JavaScript would leave holes).
 */
export interface HirIndexExpr extends HirExprBase {
  readonly kind: "index";
  readonly object: HirExpr;
  readonly index: HirExpr;
}

/**
 * An optional chain `base?.rest`. `base` has an option type; when it holds a value the
 * value is bound to `binder` and `body` (the rest of the chain, which refers to the
 * binder) is evaluated. The binder names the object `base` holds, not a copy. Its type is
 * that of `base` without the absent values that end the chain; after monomorphisation it is
 * the inner type of the option. The chain yields `undefined` for either absent value: the
 * node's type is an option of `undefined` of the body's type, or the body's type itself when
 * that admits `undefined`; it is `unit` when the body's type is `unit` (`props.onPress?.()`).
 */
export interface HirOptChainExpr extends HirExprBase {
  readonly kind: "optChain";
  readonly base: HirExpr;
  readonly binder: LocalId;
  readonly body: HirExpr;
}

export type HirObjectPart =
  | { readonly kind: "field"; readonly name: string; readonly value: HirExpr; readonly span: Span }
  /** `...value`: every property of an object whose shape is a subset of the result's. */
  | { readonly kind: "spread"; readonly value: HirExpr; readonly span: Span };

/**
 * An object literal or a class instance. Parts are evaluated in order and a later part
 * overrides an earlier one. A property the parts do not set must be optional in `shape`.
 * The node's type is `object(shape)`; a literal written where a union is expected is
 * this node under a `variant-to-union` coercion.
 */
export interface HirObjectExpr extends HirExprBase {
  readonly kind: "object";
  readonly shape: ShapeId;
  readonly parts: readonly HirObjectPart[];
}

export type HirArrayPart =
  | { readonly kind: "item"; readonly value: HirExpr }
  | { readonly kind: "spread"; readonly value: HirExpr };

/** An array literal. The node's type is an array, or a fixed array when every part is an item. */
export interface HirArrayExpr extends HirExprBase {
  readonly kind: "array";
  readonly parts: readonly HirArrayPart[];
}

export interface HirTupleExpr extends HirExprBase {
  readonly kind: "tuple";
  readonly elems: readonly HirExpr[];
}

export type HirTemplatePart =
  | { readonly kind: "text"; readonly value: string }
  /** A value formatted as JavaScript's `String(value)` formats it. */
  | { readonly kind: "expr"; readonly value: HirExpr };

/** A string built from parts: a template literal, a `+` with a string operand, `String(x)`, `x.toString()`. */
export interface HirTemplateExpr extends HirExprBase {
  readonly kind: "template";
  readonly parts: readonly HirTemplatePart[];
}

/** `concat` is `text += value`: appends the formatted value to a string place. */
export type HirAssignOp = "set" | HirArithOp | HirLogicalOp | "concat";

/**
 * An assignment. `place` is a place expression: a `local`, a `global`, a `vue.refValue`,
 * a `vue.reactiveValue`, or a `field`, `keyedField`, `tupleField`, `index` or `narrow` of a
 * place. A `coerce` by `newtype-unwrap` of a place is that place at the type of the base: its
 * parts can be assigned, and not the whole of it. A bare `local` or `global` target must be mutable; a path below a `const` binding
 * is assignable. `i++` as a statement is `assign(i, add, 1)`; a postfix update whose old
 * value is used is a `seq`.
 *
 * The node's type is the type of the place after the assignment as the checker reports
 * it: the stored value for `set` and the arithmetic ops, `T` for `??=` on an `option(T)`.
 */
export interface HirAssignExpr extends HirExprBase {
  readonly kind: "assign";
  readonly place: HirExpr;
  readonly op: HirAssignOp;
  readonly value: HirExpr;
}

/**
 * A conversion that always succeeds. The kind names the outermost step; the steps
 * below it follow from the operand's type and the node's type.
 */
export type HirCoerceKind =
  /** `T` to `option(T)` of either absent value. The steps below it convert to the inner type of the option. */
  | "some"
  /** An integer type to a wider one that holds every value of the source. */
  | "int-widen"
  | "int-to-float"
  | "float-widen"
  /** An enum to an enum that has every variant of the source. */
  | "enum-widen"
  | "enum-to-str"
  /** A numeric enum to its integer type. */
  | "enum-to-int"
  | "newtype-wrap"
  | "newtype-unwrap"
  | "fixed-to-array"
  | "cap-to-plain"
  | "plain-to-cap"
  /** An object to an object with a subset of its properties (width subtyping). */
  | "widen-object"
  /** An object to a union that has its shape as a member. */
  | "variant-to-union"
  /** A union to a union that has every member of the source. */
  | "union-widen"
  /**
   * A value written where a view is expected, to the view that shows it: a string or a
   * number as text, a present option as its value, an array as its elements in order.
   * An absent option and a `bool` show nothing.
   */
  | "to-view"
  /**
   * An expression of type `never` (a call of a function that does not return, a `throw`
   * in expression position) where a value of the target type is expected.
   */
  | "from-never"
  /**
   * A value of a type parameter as its constraint, or as a type the constraint converts to.
   * An instance has the conversion between the concrete types in its place.
   */
  | "to-constraint"
  /** The same conversion applied to the value of an option, or to every element. */
  | "map-option"
  | "map-array"
  | "map-fixed"
  | "map-tuple";

export interface HirCoerceExpr extends HirExprBase {
  readonly kind: "coerce";
  readonly how: HirCoerceKind;
  readonly value: HirExpr;
}

export type HirNarrowKind =
  /** An option without one of the absent values it admits, or without both: `option(T)` to `T`. */
  | "some"
  /** A union to the object type of one member. */
  | "variant"
  /** A union to a union of some of its members. */
  | "subunion"
  /** An enum to an enum of some of its variants. */
  | "subenum"
  /** Any type to `never`: the value of an expression the checker proved unreachable. */
  | "never"
  /** An integer to a numeric enum, or a string to a string enum (`value as Kind`). */
  | "int-to-enum"
  | "str-to-enum"
  /** The same narrowing applied to every element of an array (a `filter` with a type predicate). */
  | "map-array";

/**
 * Why the value of a `narrow` is in the smaller type.
 *
 * - "flow": the checker's narrowing by the tests of the program.
 * - "claim": the checker's narrowing where it can rest on a type predicate whose body does
 *   not prove it. It holds as long as one by control flow does, and is tested at run time.
 * - "assert": the author asserts it with `!` or `as`. It is tested at run time.
 */
export type HirNarrowProof = "flow" | "claim" | "assert";

/**
 * A conversion to a smaller type. A value outside the target type at run time is a trap.
 * A `narrow` of a place is a place.
 */
export interface HirNarrowExpr extends HirExprBase {
  readonly kind: "narrow";
  readonly how: HirNarrowKind;
  readonly proof: HirNarrowProof;
  readonly value: HirExpr;
}

/** Suspends the enclosing async function until the task `value` settles; yields its result. */
export interface HirAwaitExpr extends HirExprBase {
  readonly kind: "await";
  readonly value: HirExpr;
}

/** Statements, then a value: the comma operator and the desugaring of forms that need temporaries. */
export interface HirSeqExpr extends HirExprBase {
  readonly kind: "seq";
  readonly stmts: readonly HirStmt[];
  readonly value: HirExpr;
}

/** Stands for a construct the frontend rejected with a diagnostic. Its type is `error`. */
export interface HirErrorExpr extends HirExprBase {
  readonly kind: "error";
}

// ------------------------------------------------------------------------------------
// Kind classification
// ------------------------------------------------------------------------------------

export type HirExprKind = HirExpr["kind"];
export type HirStmtKind = HirStmt["kind"];

export function isTaskExpr(expr: HirExpr): expr is TaskExpr {
  return expr.kind.startsWith("task.");
}

export function isViewExpr(expr: HirExpr): expr is ViewExpr {
  return expr.kind.startsWith("view.");
}

export function isSolidExpr(expr: HirExpr): expr is SolidExpr {
  return expr.kind.startsWith("solid.");
}

export function isVueExpr(expr: HirExpr): expr is VueExpr {
  return expr.kind.startsWith("vue.");
}

export function isCoreExpr(expr: HirExpr): expr is HirCoreExpr {
  return !expr.kind.includes(".");
}
