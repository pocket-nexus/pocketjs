// Functions that turn a value into text. The text has every part of the value, so a value with
// one part that differs has another text. They only read.

import { bug, unreachable } from "../../support/assert.ts";
import type { Context } from "./context.ts";
import { fieldTag } from "./exprs.ts";
import { block, type Expr, expr, item, list, type Part, type Stmt, stmt } from "./tree.ts";
import { type Field, text, type Ty } from "./types.ts";

/** The text of a value. `source` is evaluated more than once for an optional value. */
export function showOf(cx: Context, ty: Ty, source: Expr): Expr {
  return expr("string", ...show(cx, ty, source, 0));
}

function show(cx: Context, ty: Ty, source: Part, nesting: number): readonly Part[] {
  switch (ty.kind) {
    case "str":
      return [source];
    case "i32":
    case "f64":
    case "bool":
      return ["`${", source, "}`"];
    case "option":
      return ["(", source, ` === ${ty.absent} ? "-" : `, ...show(cx, ty.inner, source, nesting), ")"];
    case "array": {
      const name = `v${nesting}`;
      return ["`[${", source, `.map((${name}) => `, ...show(cx, ty.elem, name, nesting + 1), ').join(";")}]`'];
    }
    case "tuple":
      return ["`(", ...ty.items.flatMap((type, i) => (type.kind === "fn" ? [] : ["${", ...show(cx, type, expr(text(type), source, `[${i}]`), nesting), "} "])), ")`"];
    case "record":
    case "class":
    case "union":
      return [`${showName(ty.name)}(`, source, ")"];
    case "fn":
      return ['"f"'];
    case "unit":
    case "member":
    case "var":
      return bug(`no text of the type ${text(ty)}`);
    default:
      return unreachable(ty, "type");
  }
}

const fieldsText = (cx: Context, owner: string, fields: readonly Field[]): readonly Part[] => [
  "`{",
  list(fields.map(({ name, ty }) => item(fieldTag(owner, name), `${name}:\${`, ...show(cx, ty, `v.${name}`, 0), "}")), " "),
  "}`",
];

/** The function for a declared type. An instance of a generic interface has one of its own. */
const showName = (name: string): string => `show${name.replaceAll(/\W/g, "_")}`;

/** `function showP(v: P): string { … }` for every declared type. */
export function showFunctions(cx: Context): Stmt[] {
  const { records, classes, unions } = cx.universe;
  const head = (name: string): string => `function ${showName(name)}(v: ${name}): string `;
  const instances = new Map(cx.instances.map((ty) => [text(ty), cx.universe.fields(ty)]));
  const plain = [...records, ...instances, ...classes].map(([name, fields]) => stmt(head(name), block([stmt("return ", ...fieldsText(cx, name, fields), ";")])));
  const tagged = [...unions].map(([name, members]) => {
    const branches = members.map(({ tag, fields }, i) => {
      const result = ["return ", ...fieldsText(cx, `${name}.${tag}`, fields), ` + "${tag}";`];
      return i === members.length - 1 ? stmt(...result) : stmt(`if (v.kind === "${tag}") `, ...result);
    });
    return stmt(head(name), block(branches));
  });
  return [...plain, ...tagged];
}

