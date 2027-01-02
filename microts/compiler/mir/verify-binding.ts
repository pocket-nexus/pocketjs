// Reference bindings: how a reference local is declared, what may be passed for a `mut`
// parameter, what a `move` starts from, and the reference a function returns.

import { unreachable } from "../support/assert.ts";
import type { MirLocalId } from "../support/ids.ts";
import type { Binding, MirBlock, MirFn, MirProgram, MirStmt, Place, Rvalue } from "./nodes.ts";
import { mutOperands } from "./verify-args.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt, lateBindingOf, rvalueOf } from "./walk.ts";

export function checkBindings(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const { program } = cx;
  checkOptional(cx, fn, body);
  forEachStmt(body, (stmt) => {
    const problem = bindingProblem(program, fn, stmt);
    if (problem !== null) cx.report("ref-binding", problem, fn, stmt);
    const value = rvalueOf(stmt);
    for (const { operand, callee, index } of value === null ? [] : mutOperands(program, value, cx.rtInfo)) {
      const fault = operand.kind === "const" ? "which is a constant" : program.phase === "owned" && operand.kind !== "borrowMut" ? `which has the mode ${operand.kind}` : null;
      if (fault !== null) cx.report("mut-argument", `"${callee}" writes its operand ${index}, ${fault}`, fn, stmt);
    }
    forEachPlace(stmt, fn, ({ base }, access) => {
      const owns = base.kind === "local" && fn.locals.get(base.local).binding === "value";
      if (access === "move" && !owns) cx.report("move-source", `a move out of ${base.kind === "local" ? `the reference _${base.local}` : `a ${base.kind}`}`, fn, stmt);
    });
  });
}

/** See `MirLocal.optional`. */
function checkOptional(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const { program } = cx;
  const optional = [...fn.locals.entries()].filter(([, local]) => local.optional === true);
  if (optional.length === 0) return;
  for (const [id, { binding, ty }] of optional) {
    const problem =
      program.phase !== "owned" ? `in the phase ${program.phase}`
      : !fn.params.includes(id) ? "and is no parameter"
      : binding === "value" ? "and holds a value"
      : cx.types.get(ty).kind !== "option" ? "and its type is no option"
      : fn.retRef?.kind === "param" && fn.retRef.local === id ? "and the function returns a reference into it"
      : null;
    if (problem !== null) cx.report("ref-binding", `_${id} can be absent ${problem}`, fn);
  }
  const isOptional = ({ base }: Place) => base.kind === "local" && fn.locals.get(base.local).optional === true;
  forEachStmt(body, (stmt) => {
    const value = rvalueOf(stmt);
    const allowed = new Set<Place>();
    if (stmt.kind === "match") allowed.add(stmt.scrutinee);
    if (stmt.kind === "unwrap") allowed.add(stmt.place);
    if (value?.kind === "call") {
      const { params, locals } = program.fns.get(value.fn);
      value.args.forEach((arg, i) => {
        const param = params[i];
        if (arg.kind !== "const" && param !== undefined && locals.get(param).optional === true) allowed.add(arg.place);
      });
    }
    forEachPlace(stmt, fn, (place) => {
      if (isOptional(place) && (place.proj.length > 0 || !allowed.has(place))) cx.report("ref-binding", "a parameter that can be absent is used without a test", fn, stmt);
    });
  });
}

function bindingProblem(program: MirProgram, { locals }: MirFn, stmt: MirStmt): string | null {
  const ownsValue = (local: MirLocalId, what: string) =>
    locals.get(local).binding === "value" ? null : `${what} _${local} has the binding "${locals.get(local).binding}"`;
  switch (stmt.kind) {
    case "let": {
      const { binding } = locals.get(stmt.local);
      if (binding === "ref" && stmt.value === null) return program.phase === "owned" ? null : `the reference local _${stmt.local} is declared without a place in the phase ${program.phase}`;
      const given = stmt.value === null ? "value" : bindingOf(program, stmt.value);
      if (binding === given) return null;
      const what = given === "value" ? "without a reference" : `with a reference for the binding "${given}"`;
      return `the local _${stmt.local} with the binding "${binding}" is declared ${what}`;
    }
    case "assign": {
      const given = bindingOf(program, stmt.value);
      if (given === "value") return null;
      const bound = lateBindingOf(stmt);
      if (bound === null || program.phase !== "owned" || locals.get(bound.local).binding !== "ref") return "a reference is stored in a place";
      return given === "ref" ? null : `the local _${bound.local} with the binding "ref" is bound to an exclusive reference`;
    }
    // A reference that a call returns can be dropped like any other result.
    case "eval":
      return stmt.value.kind === "ref" ? "a reference is made and not bound to a local" : null;
    case "forRange":
      return ownsValue(stmt.local, "the variable");
    case "forEach":
      return stmt.index === null ? null : ownsValue(stmt.index, "the index");
    case "sortBy":
      return ownsValue(stmt.result, "the result");
    // The item of a loop and a bound payload have the binding their statement gives them.
    case "match":
    case "unwrap":
    case "if":
    case "loop":
    case "block":
    case "break":
    case "continue":
    case "return":
    case "trap":
    case "note":
      return null;
    default:
      return unreachable(stmt, "statement");
  }
}

/** The binding of a local that receives the value. A call returns shared references only. */
function bindingOf({ fns }: MirProgram, value: Rvalue): Binding {
  if (value.kind === "ref") return value.mutable ? "mut" : "ref";
  return value.kind === "call" && fns.get(value.fn).retRef !== null ? "ref" : "value";
}

export function checkRetRef(cx: VerifyContext, fn: MirFn): void {
  const { retRef } = fn;
  if (retRef === null) return;
  const { phase, caps } = cx.program;
  const bad = (message: string) => cx.report("ret-ref", message, fn);
  if (phase !== "owned") bad(`a function returns a reference in the phase ${phase}`);
  switch (retRef.kind) {
    case "param": {
      const { local } = retRef;
      if (!fn.params.includes(local)) bad(`the returned reference points into the local _${local}, which is not a parameter`);
      else if (fn.locals.get(local).binding !== "ref") bad(`the returned reference points into the parameter _${local} with the binding "${fn.locals.get(local).binding}"`);
      return;
    }
    case "cap":
      if (cx.capabilities && !fn.caps.some(({ cap }) => cap === retRef.cap)) bad(`the returned reference points into the capability "${caps.get(retRef.cap).name}", which the function does not list`);
      return;
    default:
      return unreachable(retRef, "reference result");
  }
}
