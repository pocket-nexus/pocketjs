// host.*: the effects of a program outside its state.

import { convertNumber, roundFloat } from "../interp-num.ts";
import { UNIT } from "../interp-value.ts";
import { pure } from "./op.ts";
import { formatted } from "./text.ts";

export const HOST = {
  "host.log": pure((args, use) => {
    use.host.log(formatted(args, use, 0));
    return UNIT;
  }),
  "host.random": pure((_args, use) => roundFloat(use.host.random(), use.types.get(use.ty))),
  "host.now": pure((_args, use) => convertNumber(use.host.now(), use.types.get(use.types.interner.f64), use.types.get(use.ty))),
} as const;
