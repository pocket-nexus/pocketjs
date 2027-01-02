// Statements. Each production gives the statements it makes, or null when nothing in scope
// fits it.

import { bug, unreachable } from "../../support/assert.ts";
import { callOf, callValue } from "./calls.ts";
import { type Context, MOST_NESTING } from "./context.ts";
import { callback, comparator } from "./derive.ts";
import { fresh, lambda, named, value } from "./exprs.ts";
import { bounded, changeByLibrary, rounded } from "./library.ts";
import { orderedStatement } from "./order.ts";
import { assign, elementAt, index, place, type Place, present, signedIndex } from "./places.ts";
import type { StmtKind } from "./profiles.ts";
import { anyArray, bool, int, str } from "./scalars.ts";
import { showOf } from "./show.ts";
import { stateStatement } from "./state.ts";
import { type Block, block, type Expr, expr, exprs, item, list, print, type Stmt, stmt } from "./tree.ts";
import { F64, genericName, I32, isAggregate, isOpen, STR, text, type Ty, UNIT } from "./types.ts";

const MOST_DEPTH = 5;
const COMPOUND: readonly StmtKind[] = ["if", "ifPresent", "ifMember", "switch", "forOf", "forIndex", "while", "forEach", "block", "closure", "state"];

/** About `count` statements. Their declarations stay in scope. */
export function statements(cx: Context, count: number): Stmt[] {
  const { choices, profile } = cx;
  const entries = Object.entries(profile.stmts) as [StmtKind, number][];
  const allowed = cx.blockDepth >= MOST_DEPTH || cx.fn.loops >= 2 ? entries.filter(([kind]) => !COMPOUND.includes(kind)) : entries;
  const out: Stmt[] = [];
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const made = statement(cx, choices.weighted(allowed));
      if (made === null) continue;
      out.push(...made);
      break;
    }
  }
  return out;
}

/** The body of a function. It ends with `return` when the function has a result. */
export function functionBody(cx: Context, ret: Ty, count: number): Block {
  const stmts = statements(cx, count);
  if (ret.kind !== "unit") stmts.push(stmt("return ", value(cx, ret, 1), ";"));
  return block(stmts);
}

const nestedBlock = (cx: Context, count: number): Block => cx.nested(() => block(statements(cx, count)));
const loopBlock = (cx: Context, count: number): Block => cx.inLoop(() => block(statements(cx, count)));

function statement(cx: Context, kind: StmtKind): Stmt[] | null {
  const { choices } = cx;
  switch (kind) {
    case "declare":
      return declare(cx);
    case "writeScalar":
      return writeScalar(cx);
    case "store":
      return store(cx);
    case "swap":
      return swap(cx);
    case "spread":
      return spread(cx);
    case "bounded":
      return bounded(cx);
    case "arrayOp":
      return arrayOp(cx);
    case "call": {
      const { callables, order } = cx;
      const known = callables.filter((callable) => callable.order < order && (callable.ret.kind !== "i32" || choices.chance(30)));
      return known.length === 0 ? null : [stmt(callOf(cx, choices.pick(known), 1), ";")];
    }
    case "callValue": {
      const call = callValue(cx, () => true, 1);
      return call === null ? null : [stmt(call, ";")];
    }
    case "if": {
      const test = bool(cx, 1);
      const then = nestedBlock(cx, choices.between(1, 2));
      return [choices.chance(40) ? stmt("if (", test, ") ", then, " else ", nestedBlock(cx, choices.between(1, 2))) : stmt("if (", test, ") ", then)];
    }
    case "ifPresent":
      return ifPresent(cx);
    case "ifMember":
      return ifMember(cx);
    case "switch":
      return switchMember(cx);
    case "forOf":
      return forOf(cx);
    case "forIndex":
      return forIndex(cx);
    case "while":
      return takeAll(cx);
    case "forEach": {
      const array = anyArray(cx);
      if (array === null || array.ty.kind !== "array") return null;
      return [stmt(array.expr, ".forEach(", callback(cx, [array.ty.elem], UNIT, 1, true), ");")];
    }
    case "closure":
      return closure(cx);
    case "destructure":
      return destructure(cx);
    case "fill":
      return fill(cx);
    case "log": {
      const shown = place(cx, cx.poolType());
      return shown === null || shown.ty.kind === "fn" || isOpen(shown.ty) || (shown.ty.kind === "option" && shown.path === null) ? null : [stmt("console.log(", showOf(cx, shown.ty, shown.expr), ");")];
    }
    case "block":
      return [stmt(nestedBlock(cx, choices.between(2, 3)))];
    case "exit":
      return exit(cx);
    case "recurse": {
      if (!cx.hasDepth) return null;
      const deeper = cx.callables.filter(({ recursive }) => recursive);
      return [stmt("if (d > 0) ", block([stmt(callOf(cx, choices.pick(deeper), 1, "d - 1"), ";")]))];
    }
    case "position": {
      const counter = cx.counter();
      if (counter !== null && choices.chance(60)) return [stmt(counter.expr, choices.pick(["++;", "++;", "--;", " += 1;", " = 0;"]))];
      const name = cx.name("i");
      const start = choices.weighted([["0", 5], ["1", 4], ["2", 1], ["-1", 1]]);
      cx.declare(name, I32, { assignable: true, isIndex: true });
      return [stmt(`let ${name}: i32 = ${start};`)];
    }
    case "order":
      return orderedStatement(cx);
    case "state":
      return stateStatement(cx);
    default:
      return unreachable(kind, "production");
  }
}

function declare(cx: Context): Stmt[] {
  const { choices } = cx;
  const ty = cx.poolType();
  const initial = value(cx, ty, 0);
  const isMutable = choices.chance(ty.kind === "fn" ? 10 : 30);
  const name = cx.name(prefixOf(ty));
  cx.declare(name, ty, { assignable: isMutable });
  return [stmt(`${isMutable ? "let" : "const"} ${name}: ${text(ty)} = `, initial, ";")];
}

/** The first letters of a type, so that a program is easier to read. */
export function prefixOf(ty: Ty): string {
  switch (ty.kind) {
    case "i32":
      return "n";
    case "f64":
      return "x";
    case "bool":
      return "b";
    case "str":
      return "s";
    case "array":
      return `${prefixOf(ty.elem)}s`;
    case "option":
      return `o${prefixOf(ty.inner)}`;
    case "tuple":
      return "t";
    case "fn":
      return "f";
    case "record":
    case "class":
    case "union":
    case "var":
      return genericName(ty.name).toLowerCase();
    case "member":
      return ty.union.toLowerCase();
    case "unit":
      return "u";
    default:
      return unreachable(ty, "type");
  }
}

function writeScalar(cx: Context): Stmt[] | null {
  const { choices } = cx;
  if (choices.chance(cx.profile.scalarPercent / 2)) {
    // A text that is appended to, and a float.
    const ty = choices.pick([STR, F64]);
    const found = place(cx, ty, true);
    if (found !== null) return found.element === null && choices.chance(60) ? [stmt(found.expr, " += ", value(cx, ty, 1), ";")] : [assign(found, value(cx, ty, 1))];
  }
  const target = place(cx, I32, true);
  // A scalar local has one name; a field or an element is the interesting target.
  if (target === null || (target.variable !== null && choices.chance(70))) return null;
  if (choices.chance(cx.profile.libraryPercent / 2)) return [assign(target, rounded(cx, 1))];
  if (target.element !== null) return [assign(target, int(cx, 1))];
  switch (choices.below(4)) {
    case 0:
      return [stmt(target.expr, " = ", int(cx, 1), ";")];
    case 1:
      return [stmt(target.expr, "++;")];
    default:
      return [stmt(target.expr, " += ", fresh(cx, I32, 0), ";")];
  }
}

const aggregateOf = (cx: Context): Ty | null => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const ty = cx.poolType();
    if (isAggregate(ty)) return ty;
  }
  return null;
};

function store(cx: Context): Stmt[] | null {
  const ty = aggregateOf(cx);
  const target = ty === null ? null : place(cx, ty, true);
  if (ty === null || target === null) return null;
  return [assign(target, value(cx, ty, 0))];
}

function swap(cx: Context): Stmt[] | null {
  const { choices } = cx;
  if (choices.chance(40)) return moveElements(cx);
  const ty = aggregateOf(cx);
  if (ty === null) return null;
  const first = place(cx, ty, true);
  const second = place(cx, ty, true);
  if (first === null || second === null) return null;
  const name = cx.name("t");
  return [stmt(`const ${name}: ${text(ty)} = `, first.expr, ";"), assign(first, second.expr), assign(second, expr(text(ty), name))];
}

/**
 * A loop stores one object in the first elements of an array. The first of them gets another
 * object, so a write of the object then shows in the elements behind it alone.
 */
function spread(cx: Context): Stmt[] | null {
  const { choices, universe } = cx;
  const arrays = cx.pool.flatMap(([ty, weight]) => (ty.kind === "array" && universe.fields(ty.elem).some((field) => field.ty.kind === "i32") ? [[ty, weight] as const] : []));
  if (arrays.length === 0) return null;
  const ty = choices.weighted(arrays);
  const [array, source] = [place(cx, ty), place(cx, ty.elem)];
  if (array?.path == null || source?.path == null || cx.isPinned(`${array.path}[0]`)) return null;
  const i = cx.name("i");
  const out = [stmt(`for (let ${i}: i32 = 0; ${i} < ${choices.between(2, 3)}; ${i}++) `, block([assign(elementAt(array.expr, array.path, ty.elem, expr("i32", i)), source.expr)]))];
  const field = universe.fields(ty.elem).find((one) => one.ty.kind === "i32");
  if (field !== undefined && choices.chance(60)) out.push(assign(elementAt(array.expr, array.path, ty.elem, expr("i32", "0")), fresh(cx, ty.elem, 1)), stmt(source.expr, `.${field.name} = ${choices.between(1, 9)};`));
  return out;
}

/** A swap of two elements, the last element in the slot of a removed one, or a rotation. */
function moveElements(cx: Context): Stmt[] | null {
  const { choices } = cx;
  const found = anyArray(cx);
  if (found === null || found.ty.kind !== "array") return null;
  const { elem } = found.ty;
  const array = found.expr;
  // Every element can be assigned, so none of them is narrowed here.
  if (found.path !== null && ["0", "1"].some((i) => cx.isPinned(`${found.path}[${i}]`))) return null;
  const at = (position: Expr): Place => elementAt(array, found.path, elem, position);
  switch (choices.below(3)) {
    case 0: {
      const [i, j] = [index(cx, array), index(cx, array)];
      const name = cx.name("t");
      return [stmt(`const ${name}: ${text(elem)} = `, at(i).expr, ";"), assign(at(i), at(j).expr), assign(at(j), expr(text(elem), name))];
    }
    case 1:
      return [assign(at(index(cx, array)), at(expr("i32", array, ".length - 1")).expr), stmt(array, ".pop();")];
    default:
      return [stmt(array, ".push(", present(elem, expr(`${text(elem)} | undefined`, array, ".shift()")), ");")];
  }
}

function arrayOp(cx: Context): Stmt[] | null {
  const { choices } = cx;
  const found = anyArray(cx);
  if (found === null || found.ty.kind !== "array") return null;
  const { elem } = found.ty;
  const array = found.expr;
  const added = (): Expr => (isAggregate(elem) && choices.chance(45) ? (named(cx, elem) ?? fresh(cx, elem, 1)) : value(cx, elem, 1));
  const kind = choices.weighted([
    ["push", 10],
    ["append", 3],
    ["pop", 3],
    ["shift", 2],
    ["unshift", 2],
    ["remove", 2],
    ["insert", 2],
    ["sort", 4],
    ["reverse", 2],
    ["fill", 1],
    ["clear", 1],
    ["library", 4 + Math.round(cx.profile.libraryPercent / 8)],
  ]);
  switch (kind) {
    case "push":
      return [stmt(array, ".push(", exprs(choices.chance(15) ? [added(), added()] : [added()]), ");")];
    case "append":
      return [assign({ ...found, element: { array, index: expr("i32", array, ".length") } }, added())];
    case "unshift":
      return [stmt(array, ".unshift(", added(), ");")];
    case "remove":
      return [stmt(array, ".splice(", signedIndex(cx, array), `, ${choices.weighted([[1, 6], [2, 1], [5, 1]])});`)];
    case "insert":
      return [stmt(array, ".splice(", signedIndex(cx, array), `, ${choices.below(2)}, `, added(), ");")];
    case "sort": {
      const order = comparator(cx, elem);
      return order === null ? null : [stmt(array, ".sort(", order, ");")];
    }
    case "fill":
      return [stmt(array, ".fill(", added(), ");")];
    case "clear":
      return choices.chance(50) ? [stmt(array, ".splice(0);")] : [stmt(array, ".reverse();")];
    case "library":
      return [changeByLibrary(cx, found, added)];
    default:
      return [stmt(array, `.${kind}();`)];
  }
}

/** A place that is read twice in a condition and its branch. Null for one TypeScript does not narrow. */
function narrowable(cx: Context, ty: Ty): (Place & { readonly path: string }) | null {
  const found = place(cx, ty);
  return found === null || found.path === null || found.element !== null || cx.isPinned(found.path) ? null : { ...found, path: found.path };
}

function ifPresent(cx: Context): Stmt[] | null {
  const { choices, pool } = cx;
  const options = pool.flatMap(([ty, weight]) => (ty.kind === "option" ? [[ty, weight] as const] : []));
  if (options.length === 0) return null;
  const ty = choices.weighted(options);
  const count = choices.between(1, 3);
  // A local for the element that is looked up is as common as the test of a field.
  if (choices.chance(60)) {
    const name = cx.name(prefixOf(ty.inner));
    const initial = value(cx, ty, 0);
    return [
      stmt(`const ${name}: ${text(ty)} = `, initial, ";"),
      stmt(`if (${name} !== ${ty.absent}) `, cx.nested(() => {
        const variable = cx.declare(name, ty);
        cx.narrow(variable.expr, name, ty.inner, variable);
        return block(statements(cx, count));
      })),
    ];
  }
  const found = narrowable(cx, ty);
  if (found === null) return null;
  return [
    stmt("if (", found.expr, ` !== ${ty.absent}) `, cx.nested(() => {
      cx.narrow(found.expr, found.path, ty.inner, found.variable);
      return block(statements(cx, count));
    })),
  ];
}

function anyUnion(cx: Context): { readonly found: Place & { readonly path: string }; readonly tags: readonly string[]; readonly union: string } | null {
  const unions = [...cx.universe.unions.keys()];
  if (unions.length === 0) return null;
  const union = cx.choices.pick(unions);
  const found = narrowable(cx, { kind: "union", name: union });
  return found === null ? null : { found, union, tags: cx.universe.members(union).map(({ tag }) => tag) };
}

function narrowedBlock(cx: Context, { found, union }: { readonly found: Place & { readonly path: string }; readonly union: string }, tag: string, count: number): Block {
  return cx.nested(() => {
    cx.narrow(found.expr, found.path, { kind: "member", union, tag }, found.variable);
    return block(statements(cx, count));
  });
}

function ifMember(cx: Context): Stmt[] | null {
  const union = anyUnion(cx);
  if (union === null) return null;
  const tag = cx.choices.pick(union.tags);
  return [stmt("if (", union.found.expr, `.kind === "${tag}") `, narrowedBlock(cx, union, tag, cx.choices.between(1, 3)))];
}

function switchMember(cx: Context): Stmt[] | null {
  const union = anyUnion(cx);
  if (union === null) return null;
  const clauses = union.tags.map((tag) => stmt(`case "${tag}": `, narrowedBlock(cx, union, tag, cx.choices.between(1, 2)), " break;"));
  return [stmt("switch (", union.found.expr, ".kind) ", block(clauses))];
}

function forOf(cx: Context): Stmt[] | null {
  const { choices } = cx;
  if (choices.chance(cx.profile.libraryPercent / 3)) {
    const source = str(cx, 1);
    return cx.inLoop(() => {
      const name = cx.name("s");
      cx.declare(name, STR);
      return [stmt(`for (const ${name} of `, source, ") ", block(statements(cx, choices.between(1, 3))))];
    });
  }
  const found = anyArray(cx);
  if (found === null || found.ty.kind !== "array") return null;
  const { elem } = found.ty;
  const array = choices.chance(12) ? expr(text(found.ty), found.expr, ".slice()") : found.expr;
  return cx.inLoop(() => {
    const name = cx.name(prefixOf(elem));
    cx.declare(name, elem);
    return [stmt(`for (const ${name} of `, array, ") ", block(statements(cx, choices.between(1, 3))))];
  });
}

function forIndex(cx: Context): Stmt[] {
  const { choices } = cx;
  if (choices.chance(20)) {
    // The positions are the elements of an array.
    return cx.inLoop(() => {
      const name = cx.name("k");
      cx.declare(name, I32, { isIndex: true });
      return [stmt(`for (const ${name} of [0, 1]) `, block(statements(cx, choices.between(1, 3))))];
    });
  }
  const found = choices.chance(50) ? anyArray(cx) : null;
  const end = found === null ? String(choices.between(1, 2)) : expr("i32", found.expr, ".length");
  return cx.inLoop(() => {
    const name = cx.name("i");
    cx.declare(name, I32, { isIndex: true });
    return [stmt(`for (let ${name}: i32 = 0; ${name} < `, end, `; ${name}++) `, block(statements(cx, choices.between(1, 3))))];
  });
}

/** `while (array.length > 0) { const x = array.pop()!; … }` */
function takeAll(cx: Context): Stmt[] | null {
  const { choices } = cx;
  const found = anyArray(cx);
  if (found === null || found.ty.kind !== "array") return null;
  const { elem } = found.ty;
  const array = found.expr;
  const taken = present(elem, expr(`${text(elem)} | undefined`, array, `.${choices.pick(["pop", "shift"])}()`));
  return cx.inLoop(() => {
    const name = cx.name(prefixOf(elem));
    cx.declare(name, elem);
    const first = stmt(`const ${name} = `, taken, ";");
    return [stmt("while (", array, ".length > 0) ", block([first, ...statements(cx, choices.between(1, 2))]))];
  });
}

function closure(cx: Context): Stmt[] {
  const { choices, fnTypes } = cx;
  const ty = choices.pick(fnTypes);
  if (ty.kind !== "fn") return bug("a function type that is none");
  const code = lambda(cx, ty.params, ty.ret, 1);
  const name = cx.name("f");
  cx.declare(name, ty);
  return [stmt(`const ${name} = `, code, ";")];
}

function destructure(cx: Context): Stmt[] | null {
  const { choices, universe, pool } = cx;
  const types = pool.flatMap(([ty, weight]) => (ty.kind === "record" || ty.kind === "tuple" || ty.kind === "class" ? [[ty, weight] as const] : []));
  const ty = choices.weighted(types);
  const source = place(cx, ty)?.expr;
  if (source === undefined) return null;
  if (ty.kind === "tuple") {
    const names = ty.items.map((type) => cx.name(prefixOf(type)));
    names.forEach((name, i) => cx.declare(name, ty.items[i] ?? bug("a name without a type")));
    return [stmt(`const [${names.join(", ")}] = `, source, ";")];
  }
  const fields = choices.some(universe.fields(ty), 50);
  if (fields.length === 0) return null;
  const names = fields.map(({ ty: type }) => cx.name(prefixOf(type)));
  names.forEach((name, i) => cx.declare(name, fields[i]?.ty ?? bug("a name without a type")));
  return [stmt("const { ", list(fields.map((field, i) => item(null, `${field.name}: ${names[i]}`))), " } = ", source, ";")];
}

function fill(cx: Context): Stmt[] | null {
  const options = cx.pool.filter(([ty]) => ty.kind === "option");
  if (options.length === 0) return null;
  const ty = cx.choices.weighted(options);
  const target = place(cx, ty, true);
  if (ty.kind !== "option" || target === null || target.path === null) return null;
  const filler = value(cx, ty.inner, 1);
  // The right side runs only when the target is absent, and TypeScript knows that there.
  return [stmt(target.expr, " ??= ", print(filler).includes(target.path) ? fresh(cx, ty.inner, MOST_NESTING) : filler, ";")];
}

function exit(cx: Context): Stmt[] | null {
  const { choices, fn } = cx;
  const test = bool(cx, 1);
  if (fn.loops > 0 && choices.chance(70)) return [stmt("if (", test, `) ${choices.pick(["break", "continue"])};`)];
  if (fn.ret === null) return null;
  return [fn.ret.kind === "unit" ? stmt("if (", test, ") return;") : stmt("if (", test, ") return ", value(cx, fn.ret, 1), ";")];
}

/** An object the guest reports as it is: no part of it is an instance or a function. */
export const isPlain = (cx: Context, ty: Ty, seen: readonly string[] = []): boolean => {
  // A wider object at a type with fewer properties shows all of them on the guest.
  if (ty.kind === "class" || ty.kind === "fn" || cx.universe.widened.has(text(ty))) return false;
  const key = text(ty);
  if (seen.includes(key)) return true;
  if (ty.kind === "union") return cx.universe.members(ty.name).every(({ fields }) => fields.every((field) => isPlain(cx, field.ty, [...seen, key])));
  return cx.universe.steps(ty).every((step) => isPlain(cx, step.ty, [...seen, key]));
};
