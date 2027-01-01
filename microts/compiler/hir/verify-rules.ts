// The rules of the HIR verifier and the form of its reports.

import type { DefId, ModuleId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { HirExpr, HirStmt } from "./nodes.ts";
import type { SolidExpr } from "./ops-solid.ts";
import type { TaskExpr } from "./ops-task.ts";
import type { HostElement, ViewExpr } from "./ops-view.ts";
import type { VueExpr } from "./ops-vue.ts";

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
  /** Items belong to the module; "fn" and "global" are in source modules, extern definitions in extern modules. */
  "module-items",
  /** An import precedes its importer unless the two are on an import cycle. */
  "module-order",
  /** The entry module is the last one; an application names a component. */
  "entry",
  /** `vue` is present exactly for role "sfc-setup", which takes the props object and returns a view. */
  "sfc-setup",
  /** The default of a prop or a model is a thunk of the declared type. */
  "sfc-default",
  /** A prop has a default exactly when an absent value is the default; an absent value is `false` only for a `bool`. */
  "sfc-absent",
  /** A type parameter and the function that owns it name each other. */
  "type-param-owner",
  /** Exactly the lambdas and thunks have an enclosing function, of their own module; the chain ends. */
  "fn-parent",
  /** A parameter is a local of the function. */
  "fn-params",
  /** A thunk is one `return`, without parameters. */
  "thunk-form",
  /** The owner of a local is a function. */
  "local-table",

  // Types
  /** No type contains a kind that exists in MIR only. */
  "type-mir-only",
  /** No type contains `error` unless `allowErrors`. */
  "type-error",
  /** Every shape a type contains is defined. */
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
  /** `globalInit` is in the init function of the module that declares the global. */
  "global-init-place",
  "global-init-once",
  "global-init-type",
  /**
   * `lambda` names a lambda or thunk of the current function or of a lexically enclosing
   * one; the current function itself is one of its parent's.
   */
  "lambda-def",
  /**
   * A position that is evaluated apart from its parent, or again, holds a `lambda` of a
   * thunk definition; a position that is evaluated in place holds no thunk.
   */
  "deferred",
  /** `fnRef` names a function, method, constructor or extern function. */
  "fn-ref-def",
  /** `global` names a module-level binding. */
  "global-def",
  /** A reference has one type argument per type parameter. */
  "type-args",
  /** A reference has the type of what it names. */
  "reference-type",

  // Control
  "break-target",
  "continue-target",
  "await-async",
  "return-type",
  "switch-test",
  "switch-default",
  /** `exhaustive` is true exactly when the labels are all values of the type of the operand. */
  "switch-exhaustive",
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
  "host-attr",
  "vocab-attribute",
  "vocab-event",
  "vocab-style",
  "vocab-animatable",
] as const;

export type HirRule = (typeof HIR_CORE_RULES)[number] | HirOpRule;

/** The lookups of the host vocabulary the verifier uses; `hostVocab` in `vocab.ts` has them. */
export interface HirVocab {
  hasAttribute(element: HostElement, name: string): boolean;
  hasEvent(element: HostElement, name: string): boolean;
  hasStyleProp(name: string): boolean;
  isAnimatable(name: string): boolean;
}

export interface HirVerifyOptions {
  /** Permits `error` nodes and types: set when the frontend reported an error. */
  readonly allowErrors?: boolean;
  /** Checks the names of attributes, events, style and animatable properties. Without it no name is checked. */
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
