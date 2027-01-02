// The writer of the canonical text of a type that admits `null` (`canon.rs` of the runtime
// crate). An option of either absent value is an `Option<T>`, and `null` is `()` like
// `undefined`: the value does not say which of the two it is, so the writer does.

import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Expr, Type } from "./ast.ts";
import { call, path, ref, ty as rust } from "./build.ts";
import type { EmitContext } from "./emit-context.ts";
import { isWideTuple } from "./emit-types.ts";
import { RUNTIME } from "./runtime-abi.ts";

/** `lent` is a reference to a value of the type. The result is one to a value that writes the canonical text. */
export function canonical(cx: EmitContext, id: TyId, lent: Expr, boxed = false): Expr {
  const writer = writerOf(cx, id);
  return writer === null ? lent : ref(call(path(`${RUNTIME.canonItems}::by`, [boxed ? item("Boxed", writer) : writer, rust.infer]), lent));
}

/** Null for a type without `null` outside its nominal types, whose own text is the right one. */
function writerOf(cx: EmitContext, id: TyId): Type | null {
  const ty = cx.types.get(id);
  switch (ty.kind) {
    case "null":
      return item("Nil");
    case "option": {
      const inner = writerOf(cx, ty.inner);
      if (ty.absent === "undefined") return inner && item("Undefined", inBox(cx, id, inner));
      return item("Null", inner === null ? item("Own") : inBox(cx, id, inner));
    }
    case "array":
    case "fixed": {
      const elem = writerOf(cx, ty.elem);
      return elem && item("List", elem);
    }
    case "cap":
      return writerOf(cx, ty.inner);
    case "tuple": {
      if (isWideTuple(ty)) return null;
      const elems = ty.elems.map((elem) => writerOf(cx, elem));
      return elems.every((elem) => elem === null) ? null : rust.tuple(...elems.map((elem) => elem ?? item("Own")));
    }
    case "error":
    case "never":
    case "unit":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "enum":
    case "newtype":
    case "object":
    case "union":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "sum":
    case "unitref":
    case "instance":
    case "unitdata":
      return null;
    default:
      return unreachable(ty, "type");
  }
}

function inBox(cx: EmitContext, option: TyId, writer: Type): Type {
  return cx.boxedOption(option) ? item("Boxed", writer) : writer;
}

function item(name: string, ...args: readonly Type[]): Type {
  return rust.path(`${RUNTIME.canonItems}::${name}`, ...args);
}
