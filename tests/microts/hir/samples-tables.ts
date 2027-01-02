// One program with an entry of every kind in each table.

import type { HirProgram } from "../../../microts/compiler/hir/nodes.ts";
import type { DefId, ModuleId } from "../../../microts/compiler/support/ids.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { Kit, SPAN } from "./kit.ts";

export interface DefKit {
  readonly program: HirProgram;
  readonly types: TypeInterner;
  readonly ids: { readonly host: ModuleId; readonly main: ModuleId; readonly first: DefId; readonly second: DefId; readonly param: DefId };
}

/**
 * ```ts
 * import { now, zone } from "host";
 * let n = 0;
 * export function first<T>(x: T): T { const copy = x; return copy; }
 * function second(y: i32): void { for (let i = 0; ; ) { const read = () => i; } for (const item of [y]) {} }
 * ```
 */
export function tables(): DefKit {
  const k = new Kit("solid");
  const { t, b } = k;
  const host = b.declareModule({ file: SPAN.file, name: "host", kind: "extern" });
  const now = b.externFn({ name: "now", module: host, span: SPAN, params: [{ name: "a", ty: t.i32 }], ret: t.f64, async: false });
  const zone = b.externGlobal({ name: "zone", module: host, span: SPAN, ty: t.i32, mutable: false });
  b.finishModule(host, { items: [now, zone], init: null, exports: new Map([["now", now], ["zone", zone]]), imports: [] });

  const m = k.module("main");
  const n = m.global("n", t.i32, { mutable: true });
  const first = m.item("first", true, k.generic(m.id, null, "first", (T) => ({ params: [["x", T]], ret: T }), (f, _, x) => f.return(k.local(f.const("copy", k.local(x), "temp")))));
  const second = m.fn("second", { params: [["y", t.i32]] }, (f, y) => {
    const i = f.local("i", t.i32, "loop", true);
    const body = f.block(() => void f.const("read", f.arrow("read", [], t.i32, () => k.local(i))));
    f.add(b.stmt("for", { init: [b.let(i, k.i32(0), SPAN)], cond: null, step: null, body }, SPAN));
    f.add(b.stmt("forOf", { binder: f.local("item", t.i32, "binder"), iterable: k.array(t.i32, k.local(y)), body: f.block(() => {}) }, SPAN));
  });
  m.finish((f) => f.add(b.globalInit(n, k.i32(0), SPAN)), [host]);
  const { program } = k.sample("tables", { kind: "headless", module: m.id });
  const param = [...program.defs].find((def) => def.kind === "typeParam")?.id;
  if (param === undefined) throw new Error("the program has no type parameter");
  return { program, types: t, ids: { host, main: m.id, first, second, param } };
}
