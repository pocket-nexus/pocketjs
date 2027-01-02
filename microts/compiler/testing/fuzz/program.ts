// A random program: the types, the module state, the functions and classes, and the case
// functions, each of which returns the text of everything it can still name.

import { bug } from "../../support/assert.ts";
import { paramTag } from "./calls.ts";
import { type Callable, Context, type Param } from "./context.ts";
import { constructorParams, factoryName, fieldTag, fresh, value } from "./exprs.ts";
import { type Profile, PROFILES } from "./profiles.ts";
import { genericSignature, instanceFor, isGeneric, scopeOf, T, typeArgument } from "./generic.ts";
import { effectFunctions } from "./order.ts";
import { showFunctions, showOf } from "./show.ts";
import { COUNTER, factoryBody } from "./state.ts";
import { functionBody, isPlain, prefixOf, statements } from "./stmts.ts";
import { type Block, block, type Expr, expr, type Item, item, list, type Program, type Stmt, stmt } from "./tree.ts";
import { arrayOf, BOOL, F64, type Field, I32, instanceOf, isAggregate, optionOf, record, STR, text, type Ty, UNIT } from "./types.ts";

/** A number type is a type and a conversion, so one import has both. */
const importOf = ({ imported }: Context): Stmt =>
  stmt("import { ", list([...new Set(["i32", "f64", ...imported])].map((name) => item(null, (name === "i32" || name === "f64") && !imported.includes(name) ? `type ${name}` : name))), ' } from "@pocketjs/framework/solid/std";\n');

/** The program of a seed. Without a profile, the seed selects one. */
export function randomProgram(seed: number, profile: Profile = PROFILES[seed % PROFILES.length] ?? bug("no profiles")): Program {
  const cx = new Context(seed, profile);
  declareTypes(cx);
  const types = typeDeclarations(cx);
  const signatures = declareFunctions(cx);
  const state = moduleState(cx);
  const effects = effectFunctions(cx, cx.choices.between(...profile.effects));
  const functions = signatures.filter(({ receiver }) => receiver === null).map((callable) => functionDeclaration(cx, callable));
  const classes = [...cx.universe.classes.keys()].map((name) => classDeclaration(cx, name, signatures));
  const count = cx.choices.chance(25) ? 2 : 1;
  const names = Array.from({ length: count }, (_, i) => `case_${i}`);
  const cases = names.map((name) => caseFunction(cx, name));
  return {
    seed,
    profile: profile.name,
    stmts: [importOf(cx), ...types, ...cx.helpers, ...showFunctions(cx), ...classes, ...state, ...effects, ...functions, ...cases],
    simplest: simplestValues(cx),
    cases: names,
  };
}

const field = (name: string, ty: Ty, isOptional = false): Field => ({ name, ty, optional: isOptional });

function declareTypes(cx: Context): void {
  const { choices, universe, pool, profile, fnTypes } = cx;
  const { records, classes, unions } = universe;
  const P = record("P");
  const Q = record("Q");
  if (profile.isSmall) {
    records.set("P", [field("n", I32)]);
    records.set("Q", [field("p", P), ...choices.some([field("ps", arrayOf(P)), field("o", optionOf(P), true)], 50)]);
    cx.addTypes([P, 8], [arrayOf(P), 9], [Q, 5], [optionOf(P), 2], [arrayOf(Q), 1]);
    cx.addFnTypes({ kind: "fn", params: choices.chance(70) ? [P] : [], ret: choices.pick([P, UNIT, I32]) });
    if (choices.chance(profile.handlerPercent)) cx.addTypes([choices.pick(cx.fnTypes), 3]);
    commonTypes(cx, P);
    return;
  }
  records.set("P", [field("n", I32), ...choices.some([field("m", I32), field("s", STR), field("b", BOOL)], 35)]);
  const pair: Ty = { kind: "tuple", items: choices.chance(50) ? [P, I32] : [P, arrayOf(P)] };
  const parts = choices.some([field("p", P), field("ps", arrayOf(P)), field("n", I32), field("o", optionOf(P), choices.chance(70)), field("t", pair), field("ns", arrayOf(I32))], 45);
  records.set("Q", parts.some(({ ty }) => isAggregate(ty)) ? parts : [field("p", P), ...parts]);
  cx.addTypes([I32, 1], [P, 6], [arrayOf(P), 5], [Q, 4], [arrayOf(Q), 2], [optionOf(P), 2], [pair, 1], [arrayOf(I32), 1]);
  const all: [Ty, number][] = [[P, 3], [arrayOf(P), 2], [Q, 2], [UNIT, 2], [I32, 3]];

  const [first, ...others] = records.get("P") ?? [];
  if (first !== undefined && others.length > 0 && choices.chance(25)) {
    const W = record("W");
    records.set("W", [first]);
    universe.widened.set(text(W), P);
    universe.widened.set(text(arrayOf(W)), arrayOf(P));
    cx.addTypes([W, 2], [arrayOf(W), 1]);
  }
  if (choices.chance(40)) {
    records.set("R", [field("q", Q), ...choices.some([field("qs", arrayOf(Q)), field("p", P), field("grid", arrayOf(arrayOf(P))), field("o", optionOf(Q), true)], 45)]);
    cx.addTypes([record("R"), 3]);
  }
  if (choices.chance(profile.unionPercent)) {
    const common = choices.some([field("n", I32), field("p", P)], 40);
    const withPart = (...fields: readonly Field[]): readonly Field[] => [...common, ...fields.filter(({ name }) => common.every((other) => other.name !== name))];
    unions.set("U", [
      { tag: "a", fields: withPart(field("p", P)) },
      { tag: "b", fields: withPart(field("n", I32), field("ps", arrayOf(P))) },
      ...(choices.chance(40) ? [{ tag: "c", fields: withPart(...(choices.chance(50) ? [field("q", Q)] : [])) }] : []),
    ]);
    const U: Ty = { kind: "union", name: "U" };
    cx.addTypes([U, 4], [arrayOf(U), 2]);
    all.push([U, 2]);
  }
  if (choices.chance(profile.recursivePercent)) {
    const N = record("N");
    records.set("N", [field("n", I32), choices.chance(50) ? field("next", optionOf(N), true) : field("kids", arrayOf(N)), ...choices.some([field("p", P)], 30)]);
    cx.addTypes([N, 4], [arrayOf(N), 1], [optionOf(N), 2]);
  }
  if (choices.chance(profile.classPercent)) {
    const C: Ty = { kind: "class", name: "C" };
    classes.set("C", [field("n", I32), ...choices.some([field("p", P), field("ps", arrayOf(P)), field("q", Q), field("o", optionOf(P))], 50)]);
    cx.addTypes([C, 5], [arrayOf(C), 1]);
    all.push([C, 2]);
  }
  for (let i = choices.between(1, 2); i > 0; i--) {
    const params = Array.from({ length: choices.weighted([[0, 4], [1, 4], [2, 1]]) }, () => choices.weighted(all.filter(([ty]) => ty.kind !== "unit")));
    const ty: Ty = { kind: "fn", params, ret: choices.weighted(all) };
    cx.addFnTypes(ty);
  }
  if (choices.chance(profile.handlerPercent)) {
    records.set("H", [field("f", choices.pick(cx.fnTypes)), ...choices.some([field("g", choices.pick(cx.fnTypes)), field("p", P), field("n", I32)], 40)]);
    cx.addTypes([record("H"), 3], [arrayOf(choices.pick(cx.fnTypes)), 1], [choices.pick(cx.fnTypes), 2]);
  }
  commonTypes(cx, P);
}

/** Types that a program of every profile can have. */
function commonTypes(cx: Context, P: Ty): void {
  const { choices, profile, universe } = cx;
  if (choices.chance(profile.nullPercent)) {
    cx.addTypes([optionOf(P, "null"), 3]);
    const fields = universe.records.get("Q");
    if (fields !== undefined) universe.records.set("Q", [...fields, field("z", optionOf(P, "null"))]);
  }
  if (choices.chance(profile.scalarPercent)) cx.addTypes([STR, 3], [F64, 3], [I32, 3], [arrayOf(STR), 2], [arrayOf(F64), 1], [arrayOf(I32), 2]);
  if (choices.chance(profile.statePercent)) {
    cx.addFnTypes(COUNTER);
    cx.addTypes([COUNTER, 2], [arrayOf(COUNTER), 1]);
  }
  if (choices.chance(profile.genericPercent)) {
    universe.generics.set("Box", [field("v", T), ...choices.some([field("vs", arrayOf(T)), field("o", optionOf(T), choices.chance(50)), field("n", I32)], 50)]);
    for (const arg of choices.some([P, I32, arrayOf(P), STR], 50)) {
      const ty = instanceOf("Box", arg);
      cx.instances.push(ty);
      cx.addTypes([ty, 2]);
    }
  }
}

function typeDeclarations({ universe }: Context): Stmt[] {
  const members = (owner: string, fields: readonly Field[]): Item[] => fields.map(({ name, ty, optional }) => item(fieldTag(owner, name), `${name}${optional && ty.kind === "option" ? `?: ${text(ty.inner)}` : `: ${text(ty)}`}`));
  const out: Stmt[] = [];
  for (const [name, fields] of universe.generics) out.push(stmt(`interface ${name}<T> { `, list(members(name, fields), "; "), " }"));
  for (const [name, fields] of universe.records) out.push(stmt(`interface ${name} { `, list(members(name, fields), "; "), " }"));
  for (const [name, variants] of universe.unions) {
    const types = variants.map(({ tag, fields }) => item(null, `{ kind: "${tag}"; `, list(members(`${name}.${tag}`, fields), "; "), " }"));
    out.push(stmt(`type ${name} = `, list(types, " | "), ";"));
    for (const { tag, fields } of variants) {
      const params = fields.map((one) => item(fieldTag(`${name}.${tag}`, one.name), `${one.name}: ${text(one.ty)}`));
      const values = fields.map((one) => item(fieldTag(`${name}.${tag}`, one.name), `, ${one.name}: ${one.name}`));
      out.push(stmt(`const ${factoryName(name, tag)} = (`, list(params), `): ${name} => ({ kind: "${tag}"`, list(values, ""), " });"));
    }
  }
  return out;
}

/** The functions and methods that the module declares. The bodies are generated later, in the order of the calls they can make. */
function declareFunctions(cx: Context): readonly Callable[] {
  const { choices, profile, universe } = cx;
  const results: [Ty, number][] = [[UNIT, 10], [I32, 3], ...cx.pool.map(([ty, weight]) => [ty, weight] as [Ty, number])];
  const signature = (name: string, receiver: string | null, least: number, order: number): Callable => {
    const params = Array.from({ length: choices.between(least, 3) }, (): Param => {
      const ty = choices.chance(profile.positionPercent / 3) ? I32 : cx.poolType();
      return { name: cx.name(prefixOf(ty)), ty, form: "plain" };
    });
    const last = params.at(-1);
    const recursive = choices.chance(profile.stmts.recurse * 4);
    if (last !== undefined && !recursive && choices.chance(15)) {
      const { name: lastName, ty } = last;
      const form = ty.kind === "fn" || (ty.kind === "option" && ty.absent === "null") ? "plain" : ty.kind === "option" ? "optional" : "defaulted";
      params[params.length - 1] = { name: lastName, ty, form };
    }
    const own: Ty | null = receiver !== null && choices.chance(30) ? { kind: "class", name: receiver } : null;
    return { name, typeArguments: "", receiver, params, ret: own ?? choices.weighted(results), recursive, isFactory: false, order };
  };
  const declared: Callable[] = [];
  const declare = (...callables: readonly Callable[]): void => {
    declared.push(...callables);
    cx.addCallables(...callables);
  };
  let order = 1;
  for (const name of universe.classes.keys()) for (let i = choices.between(2, 3); i > 0; i--) declare(signature(cx.name("m"), name, 0, order++));
  if (cx.fnTypes.some((ty) => text(ty) === text(COUNTER))) {
    const params: readonly Param[] = choices.chance(50) ? [{ name: cx.name("n"), ty: I32, form: "plain" }] : [];
    declare({ name: cx.name("fn"), typeArguments: "", receiver: null, params, ret: choices.chance(75) ? COUNTER : choices.pick(cx.fnTypes), recursive: false, isFactory: true, order: order++ });
  }
  if (universe.generics.size > 0) {
    for (let i = choices.between(1, 3); i > 0; i--) {
      const generic = genericSignature(cx, order++);
      declared.push(generic);
      cx.generics.push(generic);
      cx.addCallables(...Array.from({ length: 2 }, () => instanceFor(generic, generic.vars.map(() => typeArgument(cx)))));
    }
  }
  for (let i = choices.between(...profile.functions); i > 0; i--) declare(signature(cx.name("fn"), null, 1, order++));
  return declared;
}

function moduleState(cx: Context): Stmt[] {
  const { choices } = cx;
  const out: Stmt[] = [];
  for (let i = choices.between(1, 3); i > 0; i--) {
    let ty = cx.poolType();
    // A function has no text. With one other variable every case function has something to show.
    while (out.length === 0 && ty.kind === "fn") ty = cx.poolType();
    const isMutable = choices.chance(50);
    const initial = choices.chance(85) ? fresh(cx, ty, 1) : value(cx, ty, 1);
    const name = cx.name("g");
    cx.declare(name, ty, { assignable: isMutable });
    out.push(stmt(`${isMutable ? "let" : "const"} ${name}: ${text(ty)} = `, initial, ";"));
  }
  return out;
}

const RESULT_SUFFIX = (ret: Ty): string => `: ${text(ret)} `;

function parameters(cx: Context, callable: Callable): Item[] {
  const params = callable.params.map(({ name, ty, form }) => {
    const tag = paramTag(callable, name);
    if (form === "optional" && ty.kind === "option") return item(tag, `${name}?: ${text(ty.inner)}`);
    return form === "defaulted" ? item(tag, `${name}: ${text(ty)} = `, fresh(cx, ty, 2)) : item(tag, `${name}: ${text(ty)}`);
  });
  return callable.recursive ? [...params, item(paramTag(callable, "d"), "d: i32")] : params;
}

/** The parameters and the body of a function or a method. */
function callableCode(cx: Context, callable: Callable): readonly [params: Item[], body: Block] {
  cx.order = callable.order;
  cx.hasDepth = callable.recursive;
  const params = parameters(cx, callable);
  const body = cx.inFunction(callable.ret, () => {
    if (callable.receiver !== null) cx.declare("this", { kind: "class", name: callable.receiver });
    for (const { name, ty } of callable.params) cx.declare(name, ty, { assignable: cx.choices.chance(8), isIndex: ty.kind === "i32" });
    return callable.isFactory ? factoryBody(cx, callable) : functionBody(cx, callable.ret, cx.choices.between(1, 3));
  });
  cx.hasDepth = false;
  return [params, body];
}

function functionDeclaration(cx: Context, callable: Callable): Stmt {
  const [params, body] = isGeneric(callable) ? cx.inGeneric(scopeOf(cx, callable), () => callableCode(cx, callable)) : callableCode(cx, callable);
  return stmt(`function ${callable.name}${callable.typeArguments}(`, list(params), `)${RESULT_SUFFIX(callable.ret)}`, body);
}

function classDeclaration(cx: Context, name: string, signatures: readonly Callable[]): Stmt {
  const given = constructorParams(cx, name);
  const fields = cx.universe.fields({ kind: "class", name });
  const properties = fields.map((one) => {
    const declared = `${one.name}: ${text(one.ty)}`;
    return stmt(list([item(fieldTag(name, one.name), given.includes(one) ? `${declared};` : `${declared} = `, ...(given.includes(one) ? [] : [fresh(cx, one.ty, 2), ";"]))], ""));
  });
  const constructor = stmt(
    "constructor(",
    list(given.map((one) => item(fieldTag(name, one.name), `${one.name}: ${text(one.ty)}`))),
    ") ",
    block([stmt(list(given.map((one) => item(fieldTag(name, one.name), `this.${one.name} = ${one.name};`)), " "))]),
  );
  const methods = signatures.filter(({ receiver }) => receiver === name).map((callable) => {
    const [params, body] = callableCode(cx, callable);
    return stmt(`${callable.name}(`, list(params), `)${RESULT_SUFFIX(callable.ret)}`, body);
  });
  return stmt(`class ${name} `, block([...properties, ...(given.length === 0 ? [] : [constructor]), ...methods]));
}

function caseFunction(cx: Context, name: string): Stmt {
  const { choices, profile } = cx;
  cx.order = Infinity;
  return cx.inFunction(null, () => {
    const body = statements(cx, choices.between(...profile.caseStmts));
    const named = cx.visible().filter(({ ty }) => ty.kind !== "fn");
    const texts = named.map(({ ty, expr: source }) => item(null, showOf(cx, ty, source)));
    // The objects themselves are a result too: each gets one more name.
    const objects = named.filter(({ ty, level }) => level > 0 && isAggregate(ty) && ty.kind !== "option" && isPlain(cx, ty));
    if (objects.length > 0 && choices.chance(25)) {
      const { ty, expr: source } = choices.pick(objects);
      body.push(stmt("return [[", list(texts), "], ", source, "];"));
      return stmt(`export function ${name}(): [string[], ${text(ty)}] `, block(body));
    }
    body.push(stmt("return [", list(texts), "];"));
    return stmt(`export function ${name}(): string[] `, block(body));
  });
}

/** What the shrinker puts in the place of an expression. */
function simplestValues(cx: Context): ReadonlyMap<string, Expr> {
  const out = new Map<string, Expr>();
  const add = (ty: Ty): Expr | null => {
    const key = text(ty);
    const known = out.get(key);
    if (known !== undefined) return known;
    const made = simplest(cx, ty, add);
    if (made !== null) out.set(key, made);
    return made;
  };
  for (const ty of [I32, F64, BOOL, STR, ...cx.pool.map(([type]) => type), ...cx.fnTypes]) add(ty);
  return out;
}

function simplest(cx: Context, ty: Ty, of: (ty: Ty) => Expr | null): Expr | null {
  const key = text(ty);
  const part = (type: Ty): Expr => of(type) ?? bug(`no simple value of ${text(type)}`);
  switch (ty.kind) {
    case "i32":
      return expr(key, "1");
    case "f64":
      return expr(key, "1.5");
    case "bool":
      return expr(key, "true");
    case "str":
      return expr(key, '"a"');
    case "array":
      return expr(key, "[]");
    case "option":
      return expr(key, ty.absent);
    case "tuple":
      return expr(key, "[", list(ty.items.map((type) => item(null, part(type)))), "]");
    case "record":
      return expr(key, "{ ", list(cx.universe.fields(ty).filter(({ optional }) => !optional).map((one) => item(fieldTag(ty.name, one.name), `${one.name}: `, part(one.ty)))), " }");
    case "class":
      return expr(key, `new ${ty.name}(`, list(constructorParams(cx, ty.name).map((one) => item(fieldTag(ty.name, one.name), part(one.ty)))), ")");
    case "union": {
      const [first] = cx.universe.members(ty.name);
      if (first === undefined) return null;
      return expr(key, `${factoryName(ty.name, first.tag)}(`, list(first.fields.map((one) => item(fieldTag(`${ty.name}.${first.tag}`, one.name), part(one.ty)))), ")");
    }
    case "fn": {
      const head = `(${ty.params.map((param, i) => `_${i}: ${text(param)}`).join(", ")}): ${text(ty.ret)} => `;
      return ty.ret.kind === "unit" ? expr(key, head, "{}") : expr(key, head, "(", part(ty.ret), ")");
    }
    default:
      return null;
  }
}
