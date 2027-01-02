// The rules of the HIR verifier and the form of its reports.

import type { DefId, ModuleId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { HirExpr, HirStmt } from "./nodes.ts";
import type { SolidExpr } from "./ops-solid.ts";
import type { TaskExpr } from "./ops-task.ts";
import type { ViewExpr } from "./ops-view.ts";
import type { VueExpr } from "./ops-vue.ts";
import type { HostVocab } from "./vocab.ts";

/** Operations whose typing and structure are one rule each, named after the node kind. */
export type HirOpRule = (TaskExpr | ViewExpr | SolidExpr | VueExpr)["kind"];

export const HIR_CORE_RULES = [
  // Tables
  /** The entries of `modules`, `defs` and `locals` carry their own index as id. */
  "table-ids",
  /** Every ModuleId, DefId and LocalId is in its table. */
  "dangling-id",
  /** An ExprId is below `exprCount` and belongs to one node. */
  "expr-id",
  /** A source module has an init function of role "module-init" without parameters, used by no other module. */
  "module-init",
  /**
   * The items are the definitions of the module at module level, each once, without its init
   * function; "fn" and "global" are in source modules, extern definitions in extern modules.
   */
  "module-items",
  /** An export is an item of some module; a definition is `exported` exactly when its own module exports it. */
  "module-exports",
  /** An import is listed once and precedes its importer unless the two are on an import cycle. */
  "module-order",
  /** The entry module is the last one; an application names a component that the program can mount. */
  "entry",
  /** `vue` is present exactly for role "sfc-setup", which takes the props object, returns a view and is not async. */
  "sfc-setup",
  /** The default of a prop or a model is a thunk of the declared type. */
  "sfc-default",
  /**
   * A prop has a default exactly when an absent value is the default. An absent value is
   * `false` for an optional `bool` without a default and for no other prop. A required prop
   * is never absent.
   */
  "sfc-absent",
  /** A prop, an event, a slot and an exposed value is declared once; a model is a prop and an event. */
  "sfc-names",
  /** The parameter of a setup function has one property per declared prop, of its type. */
  "sfc-props",
  /** A type parameter and the function that owns it name each other. */
  "type-param-owner",
  /** Exactly the lambdas and thunks have an enclosing function, of their own module; the chain ends. */
  "fn-parent",
  /** A parameter is a local of the function. */
  "fn-params",
  /** A method takes its receiver, an object, first. A constructor returns an object and is not async. */
  "fn-role",
  /** A thunk is one `return`, without parameters. */
  "thunk-form",
  /** The owner of a local is a function. */
  "local-table",

  // Types
  /** No type contains a kind that exists in MIR only. */
  "type-mir-only",
  /** No type contains `error` unless `allowErrors`. */
  "type-error",
  /** A type and everything it is built from is in the tables, and every shape is defined. */
  "type-undefined",
  /** A type parameter is one of the current function or of a lexically enclosing one. */
  "type-param-scope",

  // Scoping
  /** A reference is to a local of the current function or of a lexically enclosing one. */
  "local-owner",
  /** A declaration is of a local of the current function, of a fitting origin. */
  "declare-owner",
  "declare-once",
  /** A local that is referred to has a declaration. */
  "declare-missing",
  /**
   * A reference follows the declaration, in the block that declares the local or in one
   * inside it. A reference to a function that captures the local is in such a block too, and
   * may precede the declaration. The clauses of a `switch` are one block.
   */
  "local-scope",
  /**
   * A local whose `let` has no initialiser has a value on every path to a read in its own
   * function. One whose type admits `undefined` holds that until it is assigned.
   */
  "local-unset",
  /** `globalInit` is a statement of the body of the init function of the module that declares the global. */
  "global-init-place",
  "global-init-once",
  "global-init-type",
  /**
   * `lambda` names a lambda or thunk of the current function or of a lexically enclosing
   * one; the current function itself is one of its parent's.
   */
  "lambda-def",
  /** One `lambda` node, in the function around it, names a thunk. */
  "thunk-node",
  /**
   * A position that is evaluated apart from its parent, or again, holds a `lambda` of a
   * thunk definition; any other position is evaluated in place and holds no thunk.
   */
  "deferred",
  /** `fnRef` names a function, method, constructor or extern function. */
  "fn-ref-def",
  /** `global` names a module-level binding. */
  "global-def",
  /** A definition of another source module is in one the module imports, or in one that is imported there. */
  "module-imports",
  /** A reference has one type argument per type parameter. */
  "type-args",
  /** A reference has the type of what it names. */
  "reference-type",

  // Control
  "break-target",
  "continue-target",
  /** A label is not inside a statement of the same label. */
  "label-unique",
  "await-async",
  "return-type",
  /** The end of a function is reached only when its result is `unit`. */
  "return-missing",
  "switch-test",
  "switch-default",
  /** `exhaustive` is true exactly when the labels are all values of the type of the operand. */
  "switch-exhaustive",
  /** `fallsThrough` is true exactly when the body can complete; the flag of the last clause has no meaning. */
  "switch-fallthrough",
  "for-init",

  // Typing of statements
  /** The condition of a statement or of `cond` is a `bool`. */
  "condition",
  "let-type",
  "for-of",
  "throw-value",

  // Typing of expressions
  "literal-type",
  "literal-range",
  "enum-lit",
  "unary",
  "binary-operands",
  "binary-type",
  "logical",
  "cond",
  "call-callee",
  "call-args",
  "call-type",
  "intrinsic-arity",
  /** The arguments and the result have the types of the operation; see `verify-intrinsics.ts`. */
  "intrinsic-type",
  /** An argument the operation writes is a place, and no value of a read-only ref. */
  "intrinsic-place",
  "intrinsic-callback",
  "field",
  /** The object has one property per variant of the key's enum and no other, all of the type of the node. */
  "keyed-field",
  "tuple-field",
  /** A read yields `option(elem)`, or `elem` at a constant position inside a fixed array; a target has the type `elem`. */
  "index",
  /** The type is an option of the body's type, or `unit` for a body of type `unit`. */
  "opt-chain",
  "object-type",
  "object-part",
  /** Every required property of an object literal is set. */
  "object-missing",
  "array",
  "tuple",
  "template",
  "assign-place",
  /** A bare local or global target is mutable, and a cell on the path is writable. */
  "assign-mutable",
  "assign-value",
  "assign-type",
  "coerce",
  "narrow",
  "await-type",
  "seq-type",
  /** An `error` node appears only with `allowErrors`. */
  "error-node",

  // Dialects
  /** Operations of a dialect appear in programs of that dialect. */
  "dialect",
  /** An attribute is given once, with a value of its type. */
  "host-attr",
  /** The element has the attribute, and has every attribute it requires. */
  "vocab-attribute",
  "vocab-event",
  /** The `style` of the element admits the property. */
  "vocab-style",
  "vocab-animatable",
  "vocab-easing",
] as const;

export type HirRule = (typeof HIR_CORE_RULES)[number] | HirOpRule;

/** The lookups of the host vocabulary the verifier uses; `hostVocab` in `vocab.ts` has them. */
export type HirVocab = Pick<
  HostVocab,
  | "element"
  | "hasAttribute"
  | "attribute"
  | "hasEvent"
  | "event"
  | "hasStyleProp"
  | "styleProp"
  | "admitsStyleProp"
  | "isAnimatable"
  | "easing"
  | "relativeAxis"
  | "motionValue"
  | "motionQuality"
>;

export interface HirVerifyOptions {
  /** Permits `error` nodes and types: set when the frontend reported an error. */
  readonly allowErrors?: boolean;
  /**
   * Checks attributes, events, style and animatable properties against the vocabulary: their
   * names, and the types it gives their values. Without it only what holds for every name
   * is checked.
   */
  readonly vocab?: HirVocab;
}

export type HirIssueSubject =
  | { readonly kind: "program" }
  | { readonly kind: "module"; readonly module: ModuleId }
  | { readonly kind: "def"; readonly def: DefId }
  | { readonly kind: "stmt"; readonly stmt: HirStmt }
  | { readonly kind: "expr"; readonly expr: HirExpr };

export interface HirIssue {
  readonly rule: HirRule;
  readonly message: string;
  readonly span: Span;
  /** What breaks the rule. */
  readonly subject: HirIssueSubject;
}
