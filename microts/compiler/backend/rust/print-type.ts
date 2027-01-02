import { assert, unreachable } from "../../support/assert.ts";
import type { Bound, Expr, GenericArg, GenericArgs, GenericParam, Generics, Path, Type, WherePredicate } from "./ast.ts";
import { concat, type Doc, hardline, join, list, nest, sequence } from "./doc.ts";
import { isIdent, isPathSegment } from "./names.ts";
import { exprDoc } from "./print-expr.ts";

/** An identifier in defining or field position. Names reach the tree in Rust spelling. */
export function identText(name: string): string {
  assert(isIdent(name), `not a Rust identifier: "${name}"`);
  return name;
}

/** A use of a lifetime. */
export function lifetimeText(name: string): string {
  return name === "_" || name === "static" ? `'${name}` : lifetimeDefText(name);
}

/** A lifetime parameter or a label: `'_` and `'static` cannot be declared. */
export function lifetimeDefText(name: string): string {
  assert(isIdent(name), `not a lifetime or label name: "${name}"`);
  return `'${name}`;
}

/**
 * In an expression or pattern, generic arguments follow `::`, because `<` alone is the
 * comparison operator there.
 */
export type PathPosition = "type" | "value";

export function pathDoc(path: Path, position: PathPosition): Doc {
  const parts: Doc[] = [];
  if (path.qself !== null) {
    const { ty, trait } = path.qself;
    parts.push("<", typeDoc(ty));
    if (trait !== null) parts.push(" as ", pathDoc(trait, "type"));
    parts.push(">");
  }
  assert(path.segments.length > 0, "a path has at least one segment");
  path.segments.forEach((segment, i) => {
    assert(isPathSegment(segment.name), `not a path segment: "${segment.name}"`);
    if (i > 0 || path.global || path.qself !== null) parts.push("::");
    parts.push(segment.name);
    if (segment.args !== null) parts.push(genericArgsDoc(segment.args, position));
  });
  return sequence(parts);
}

function genericArgsDoc(args: GenericArgs, position: PathPosition): Doc {
  switch (args.kind) {
    case "angle":
      if (args.args.length === 0) return "";
      return concat(position === "value" ? "::" : "", angleArgsDoc(args.args));
    case "paren":
      return concat(list("(", args.params.map(typeDoc), ")"), returnDoc(args.ret));
    default:
      return unreachable(args, "generic arguments");
  }
}

export function angleArgsDoc(args: readonly GenericArg[]): Doc {
  return list("<", args.map(genericArgDoc), ">");
}

function genericArgDoc(arg: GenericArg): Doc {
  switch (arg.kind) {
    case "type":
      return typeDoc(arg.ty);
    case "lifetime":
      return lifetimeText(arg.name);
    case "const":
      return constArgDoc(arg.value);
    case "assoc":
      return concat(identText(arg.name), " = ", typeDoc(arg.ty));
    default:
      return unreachable(arg, "generic argument");
  }
}

/** Rust accepts a literal or a single name as a const argument; the rest needs braces. */
function constArgDoc(value: Expr): Doc {
  const doc = exprDoc(value);
  return isBareConstArg(value) ? doc : concat("{ ", doc, " }");
}

function isBareConstArg(value: Expr): boolean {
  if (value.kind === "unary") return value.op === "-" && value.expr.kind === "lit";
  if (value.kind === "block") return value.label === null;
  if (value.kind !== "path") return value.kind === "lit";
  const { qself, global, segments } = value.path;
  return qself === null && !global && segments.length === 1 && segments[0]?.args === null;
}

/** ` -> T`, or nothing. */
export function returnDoc(ret: Type | null): Doc {
  return ret === null ? "" : concat(" -> ", typeDoc(ret));
}

export function typeDoc(ty: Type): Doc {
  switch (ty.kind) {
    case "path":
      return pathDoc(ty.path, "type");
    case "ref": {
      const lifetime = ty.lifetime === null ? "" : `${lifetimeText(ty.lifetime)} `;
      // `&impl A + B` is ambiguous; rustc requires the parentheses.
      const ambiguous = ty.inner.kind === "impl" && ty.inner.bounds.length > 1;
      const inner = typeDoc(ty.inner);
      return concat(`&${lifetime}${ty.mutable ? "mut " : ""}`, ambiguous ? concat("(", inner, ")") : inner);
    }
    case "tuple": {
      const only = ty.elems[0];
      if (only !== undefined && ty.elems.length === 1) return concat("(", typeDoc(only), ",)");
      return list("(", ty.elems.map(typeDoc), ")");
    }
    case "array":
      return concat("[", typeDoc(ty.elem), "; ", exprDoc(ty.len), "]");
    case "slice":
      return concat("[", typeDoc(ty.elem), "]");
    case "unit":
      return "()";
    case "never":
      return "!";
    case "impl":
      assert(ty.bounds.length > 0, "`impl` needs at least one bound");
      return concat("impl ", boundsDoc(ty.bounds));
    case "fnPtr":
      return concat(list("fn(", ty.params.map(typeDoc), ")"), returnDoc(ty.ret));
    case "infer":
      return "_";
    default:
      return unreachable(ty, "type");
  }
}

export function boundsDoc(bounds: readonly Bound[]): Doc {
  return join(bounds.map(boundDoc), " + ");
}

function boundDoc(bound: Bound): Doc {
  switch (bound.kind) {
    case "trait":
      return concat(bound.maybe ? "?" : "", pathDoc(bound.path, "type"));
    case "lifetime":
      return lifetimeText(bound.name);
    default:
      return unreachable(bound, "bound");
  }
}

/** `<'a, T: Bound, const N: usize>`, or nothing. */
export function genericParamsDoc(generics: Generics): Doc {
  return generics.params.length === 0 ? "" : list("<", generics.params.map(genericParamDoc), ">");
}

function genericParamDoc(param: GenericParam): Doc {
  switch (param.kind) {
    case "lifetime":
      return lifetimeDefText(param.name) + outlivesText(param.bounds);
    case "type":
      return concat(
        identText(param.name),
        param.bounds.length === 0 ? "" : concat(": ", boundsDoc(param.bounds)),
        param.fallback === null ? "" : concat(" = ", typeDoc(param.fallback)),
      );
    case "const":
      return concat(
        "const ",
        identText(param.name),
        ": ",
        typeDoc(param.ty),
        param.fallback === null ? "" : concat(" = ", constArgDoc(param.fallback)),
      );
    default:
      return unreachable(param, "generic parameter");
  }
}

function outlivesText(bounds: readonly string[]): string {
  return bounds.length === 0 ? "" : `: ${bounds.map(lifetimeText).join(" + ")}`;
}

/**
 * The where clause and the separator before what follows it: `{` goes on a line of its
 * own after a clause and on the same line otherwise; `;` follows directly.
 */
export function whereDoc(generics: Generics, before: "{" | ";"): Doc {
  if (generics.where.length === 0) return before === "{" ? " " : "";
  const predicates = join(generics.where.map(predicateDoc), concat(",", hardline));
  return concat(hardline, "where", nest(hardline, predicates), before === "{" ? concat(",", hardline) : "");
}

function predicateDoc(predicate: WherePredicate): Doc {
  switch (predicate.kind) {
    case "type":
      return concat(typeDoc(predicate.ty), ": ", boundsDoc(predicate.bounds));
    case "lifetime":
      return lifetimeText(predicate.name) + outlivesText(predicate.bounds);
    default:
      return unreachable(predicate, "where predicate");
  }
}
