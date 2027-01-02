// Functions that capture a variable and write it. The variable is assigned before and after
// the capture, the function is called, stored and returned, and a factory gives several
// functions with a state of their own.

import { callOf, callsYielding } from "./calls.ts";
import type { Callable, Context, Variable } from "./context.ts";
import { value } from "./exprs.ts";
import { place, present } from "./places.ts";
import { statements } from "./stmts.ts";
import { block, type Block, type Expr, expr, exprs, type Stmt, stmt } from "./tree.ts";
import { arrayOf, I32, isSame, text, type Ty } from "./types.ts";

type FnTy = Extract<Ty, { readonly kind: "fn" }>;

/** The function type that is common in written programs: a counter. */
export const COUNTER: FnTy = { kind: "fn", params: [], ret: I32 };

/** A number that is captured. */
function declareState(cx: Context, initial: Expr): readonly [Stmt, Variable] {
  const name = cx.name("c");
  return [stmt(`let ${name}: i32 = `, initial, ";"), cx.declare(name, I32, { assignable: true })];
}

const literal = (cx: Context): Expr => expr("i32", String(cx.choices.between(1, 9)));

function write(cx: Context, { expr: state }: Variable): Stmt {
  switch (cx.choices.below(4)) {
    case 0:
      return stmt(state, cx.choices.pick(["++;", "--;"]));
    case 1:
      return stmt(state, " += ", literal(cx), ";");
    case 2:
      return stmt(state, " = ", literal(cx), ";");
    default:
      return stmt(state, " = (", state, " * 3 + 1) % 97;");
  }
}

/** A function that writes the state and gives it, or something else of its type. */
function capturing(cx: Context, ty: FnTy, state: Variable, writes: boolean): Expr {
  const names = ty.params.map(() => cx.name("a"));
  const head = `(${names.map((name, i) => `${name}: ${text(ty.params[i] ?? I32)}`).join(", ")}): ${text(ty.ret)} => `;
  return cx.inFunction(ty.ret, () => {
    names.forEach((name, i) => cx.declare(name, ty.params[i] ?? I32));
    if (!writes && ty.ret.kind === "i32") return expr(text(ty), head, state.expr);
    const stmts = [write(cx, state), ...statements(cx, cx.choices.below(2))];
    if (ty.ret.kind === "i32") stmts.push(stmt("return ", state.expr, ";"));
    else if (ty.ret.kind !== "unit") stmts.push(stmt("return ", value(cx, ty.ret, 1), ";"));
    return expr(text(ty), head, block(stmts));
  });
}

const typeOf = (cx: Context): FnTy => {
  const ty = cx.choices.chance(70) ? COUNTER : cx.choices.pick([COUNTER, ...cx.fnTypes]);
  return ty.kind === "fn" ? ty : COUNTER;
};

/** `const ns = [f(), c, f()];`: a call shows the state that the calls before it have left. */
function observe(cx: Context, callee: Expr, between: readonly Expr[]): Stmt {
  const name = cx.name("ns");
  const call = expr("i32", callee, "()");
  cx.declare(name, arrayOf(I32));
  return stmt(`const ${name}: i32[] = [`, exprs([call, ...between, call]), "];");
}

/** Calls a function that a factory gives, or one that is stored, more than once. */
function observeStored(cx: Context): Stmt[] | null {
  const { choices } = cx;
  const factories = callsYielding(cx, (ret) => isSame(ret, COUNTER));
  if (factories.length === 0 || choices.chance(30)) {
    const stored = place(cx, COUNTER);
    return stored === null ? null : [observe(cx, stored.expr, [])];
  }
  const name = cx.name("f");
  const initial = callOf(cx, choices.pick(factories), 1);
  const { expr: fn } = cx.declare(name, COUNTER);
  return [stmt(`const ${name}: ${text(COUNTER)} = `, initial, ";"), observe(cx, fn, [])];
}

/** `let c = …; const f = () => { c = …; return c; };`, with assignments around it. */
export function stateStatement(cx: Context): Stmt[] {
  const { choices } = cx;
  const observed = choices.chance(35) ? observeStored(cx) : null;
  if (observed !== null) return observed;
  const [declaration, state] = declareState(cx, literal(cx));
  const out = [declaration];
  if (choices.chance(35)) out.push(write(cx, state));
  const ty = typeOf(cx);
  const isWriter = choices.chance(65);
  const code = capturing(cx, ty, state, isWriter);
  let fn: Expr;
  const isStored = choices.chance(40);
  if (isStored) {
    const name = cx.name("fs");
    const fns = arrayOf(ty);
    const { expr: array } = cx.declare(name, fns);
    out.push(stmt(`const ${name}: ${text(fns)} = [`, exprs([code]), "];"));
    fn = present(ty, expr(`${text(ty)} | undefined`, array, "[0]"));
  } else {
    const name = cx.name("f");
    fn = cx.declare(name, ty).expr;
    out.push(stmt(`const ${name} = `, code, ";"));
  }
  const isCounter = isSame(ty, COUNTER);
  if (isWriter && isCounter && !isStored) {
    cx.effects = [...cx.effects, { read: state.expr, call: expr("i32", fn, "()"), target: { expr: state.expr, ty: I32, path: state.path, variable: state, element: null } }];
  }
  if (choices.chance(45)) out.push(write(cx, state));
  if (choices.chance(25)) {
    const name = cx.name("f");
    out.push(stmt(`const ${name} = `, capturing(cx, COUNTER, state, choices.chance(50)), ";"));
    cx.declare(name, COUNTER);
  }
  if (isCounter && choices.chance(60)) out.push(observe(cx, fn, choices.chance(50) ? [state.expr] : []));
  return out;
}

/** The body of a function that gives a function with a state of its own. */
export function factoryBody(cx: Context, { ret, params }: Callable): Block {
  const given = params.find(({ ty }) => ty.kind === "i32");
  const [declaration, state] = declareState(cx, given === undefined ? literal(cx) : expr("i32", given.name));
  const stmts = [declaration, ...statements(cx, cx.choices.below(2))];
  if (ret.kind === "fn") stmts.push(stmt("return ", capturing(cx, ret, state, cx.choices.chance(85)), ";"));
  return block(stmts);
}
