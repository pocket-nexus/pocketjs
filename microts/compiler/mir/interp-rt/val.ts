// val.*: whole values.

import { valuesEqual } from "../interp-value.ts";
import { arg, pure } from "./op.ts";

export const VAL = {
  "val.equals": pure((args) => valuesEqual(arg(args, 0), arg(args, 1))),
  "val.default": pure((_args, use) => use.types.defaultOf(use.ty)),
} as const;
