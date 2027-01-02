// Text: templates and the text form of a value, as `String(value)` gives it.
//
// `text.format` and `text.append` format numbers, strings, `bool` and enums. The text of an
// option and of a sequence is built here first: an absent value is "undefined" or "null", an
// array is its elements joined with a comma, and an absent element of an array is empty.

import type { HirTemplateExpr } from "../hir/nodes.ts";
import { op, rv } from "../mir/construct.ts";
import type { Operand } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import type { Absence } from "../types/ty.ts";
import { operandValue } from "./binding.ts";
import { unwrapAll } from "./coerce-convert.ts";
import { elementAt, placeOfValue } from "./coerce-parts.ts";
import type { FnCx } from "./context.ts";
import { keepAcross, lowerExpr } from "./expr.ts";
import { ifPresent } from "./place-option.ts";
import { readTarget, refOf } from "./targets.ts";

export function lowerTemplate(cx: FnCx, expr: HirTemplateExpr): Operand {
  const { types } = cx.shared;
  const exprs = expr.parts.flatMap((part) => (part.kind === "expr" ? [part.value] : []));
  let seen = 0;
  const parts = expr.parts.map((part) => {
    if (part.kind === "text") return cx.f.str(part.value);
    seen++;
    return keepAcross(cx, displayable(cx, lowerExpr(cx, part.value)), exprs.slice(seen));
  });
  const merged = mergeTexts(cx, parts);
  const [only] = merged;
  if (only === undefined) return cx.f.str("");
  if (merged.length === 1 && operandType(only) === types.str) return only;
  return cx.temp(types.str, rv.rt("text.format", merged, types.str));
}

/** A value as an operand `text.format` takes: itself, or its text. */
export function displayable(cx: FnCx, value: Operand): Operand {
  return cx.shared.tys.facts.display(operandType(value)) ? value : textOf(cx, value, (absence) => absence);
}

/** The text of a value. */
export function displayText(cx: FnCx, value: Operand): Operand {
  const { str } = cx.shared.types;
  const shown = displayable(cx, value);
  return operandType(shown) === str ? shown : cx.temp(str, rv.rt("text.format", [shown], str));
}

/** Neighbouring constants as one, without the empty ones. */
function mergeTexts(cx: FnCx, parts: readonly Operand[]): readonly Operand[] {
  const merged: Operand[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    const text = constantText(part);
    const before = last === undefined ? null : constantText(last);
    if (text === "") continue;
    if (text !== null && before !== null) merged[merged.length - 1] = cx.f.str(before + text);
    else merged.push(part);
  }
  return merged;
}

function constantText(operand: Operand): string | null {
  return operand.kind === "const" && operand.value.kind === "str" ? operand.value.value : null;
}

/** The text of a value `text.format` does not take. `absent` is that of an absent value. */
function textOf(cx: FnCx, value: Operand, absent: (absence: Absence) => string): Operand {
  const { f } = cx;
  const { types, tys } = cx.shared;
  const { str } = types;
  const id = operandType(value);
  const ty = types.get(id);
  if (tys.facts.display(id)) return displayText(cx, value);
  switch (ty.kind) {
    case "unit":
      return f.str(absent("undefined"));
    case "null":
      return f.str(absent("null"));
    case "newtype":
      return textOf(cx, unwrapAll(cx, value), absent);
    case "option": {
      if (value.kind === "const") return f.str(absent(ty.absent));
      const text = cx.slot(str, "text");
      ifPresent(
        cx,
        refOf(cx, operandValue(value)),
        (payload) => f.assign(text, rv.use(textOf(cx, readTarget(cx, payload), absent))),
        () => f.assign(text, rv.use(f.str(absent(ty.absent)))),
      );
      return op.read(text);
    }
    case "array":
    case "fixed":
    case "cap":
      return cx.temp(str, rv.rt("seq.join", [value, f.str(",")], str));
    case "tuple": {
      const from = placeOfValue(cx, value);
      const parts = ty.elems.flatMap((_, i) => [...(i === 0 ? [] : [f.str(",")]), textOf(cx, op.read(elementAt(cx, from, i)), () => "")]);
      const merged = mergeTexts(cx, parts);
      return merged.length === 0 ? f.str("") : cx.temp(str, rv.rt("text.format", merged, str));
    }
    default:
      return bug(`a value of the kind "${ty.kind}" has no text form`);
  }
}
