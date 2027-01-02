// How a dialect frontend (Solid, Vue) takes part in the lowering of TypeScript. The core
// frontend knows that a symbol is well known and which dialect owns it, and nothing about
// what it means. Without hooks, every construct below is rejected with MT2001.
import type ts from "typescript";
import type { HirFnBody } from "../../hir/builder.ts";
import type { Dialect, HirExpr, HirFnRole } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import type { WellKnown } from "../../syntax/wellknown.ts";
import type { FnContext } from "./context.ts";
import type { FnEntity, FunctionNode } from "./entities.ts";

export type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;

export interface DialectHooks {
  /** The dialect of the program. An API of the other one is MT0020, whatever the hooks say. */
  readonly dialect: Dialect;

  /**
   * A call whose callee is a well-known symbol that is no intrinsic of the core language:
   * `createSignal(0)`, `computed(get)`, `frames(1)`. The hook lowers the arguments itself,
   * each at most once. `expected` is the type the position asks for, or null; the caller
   * converts the result. Null: the dialect does not know the API, and the call is rejected.
   */
  call(cx: FnContext, node: ts.CallExpression, api: WellKnown, expected: TyId | null): HirExpr | null;

  /** A well-known symbol as a value, outside the callee of a call and a JSX tag. Null rejects it. */
  reference(cx: FnContext, node: ts.Expression, api: WellKnown): HirExpr | null;

  jsx(cx: FnContext, node: JsxNode): HirExpr;

  /** The role of a module-level function; null for an ordinary function, which a Solid component is. */
  role(node: FunctionNode): Extract<HirFnRole, "sfc-setup"> | null;

  /**
   * The parameters and the body of a function that `role` gave its role. Called once, with
   * the type parameters in scope. Sets `fn.cx.result.ty` and `fn.paramTypes`.
   */
  body(fn: FnEntity): HirFnBody;

  /**
   * A compiler macro in the top-level statements of a component: `defineProps<…>()` as a
   * statement (`target` is null) or as the initialiser of a declaration. The hook declares
   * the names of `target` and emits the statements they need. False: the call is no macro,
   * and the statement is lowered as any other.
   */
  macro(cx: FnContext, node: ts.CallExpression, api: WellKnown, target: ts.VariableDeclaration | null): boolean;
}
