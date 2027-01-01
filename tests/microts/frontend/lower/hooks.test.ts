// What the core frontend hands to a dialect, with hooks that name what they were given.
import { expect, test } from "bun:test";
import type { DialectHooks } from "../../../../microts/compiler/frontend/ts/hooks.ts";
import type { WellKnown } from "../../../../microts/compiler/syntax/wellknown.ts";
import { accepted, codes, expectHir, lowerSource } from "./kit.ts";

const describeApi = (api: WellKnown): string => `${api.dialect} ${api.kind}`;

const hooks = (own: Partial<DialectHooks> = {}): DialectHooks => ({
  dialect: "solid",
  call: (cx, node, api) => cx.hir.str(`call of ${describeApi(api)}`, cx.span(node)),
  reference: (cx, node, api) => cx.hir.str(`value of ${describeApi(api)}`, cx.span(node)),
  jsx: (cx, node) => cx.hir.str("view", cx.span(node)),
  role: () => null,
  body: () => {
    throw new Error("no function has a role of the dialect");
  },
  macro: () => false,
  ...own,
});

const SOURCE = {
  "main.tsx": `import { createSignal as make } from "solid-js"; import * as solid from "solid-js";
export const a = make("x");
export const b = solid.createSignal("x");
export const c = make;
export const d = <></>;`,
};

test("calls and values of well-known symbols and JSX go to the hooks", () => {
  const lowered = lowerSource(SOURCE, { entry: "main.tsx", hooks: hooks() });
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: init a@{{[0-9]+}} = "call of solid [[KIND:[a-zA-Z]+]]"
     // CHECK-NEXT: init b@{{[0-9]+}} = "call of solid [[KIND]]"
     // CHECK-NEXT: init c@{{[0-9]+}} = "value of solid [[KIND]]"
     // CHECK-NEXT: init d@{{[0-9]+}} = "view"`,
  );
});

test("what a hook does not know, and everything without hooks, is MT2001", () => {
  const expected = [`MT2001 2: make("x")`, `MT2001 3: solid.createSignal("x")`, "MT2001 4: make"];
  const unknown = lowerSource(SOURCE, { entry: "main.tsx", hooks: hooks({ call: () => null, reference: () => null }) });
  expect(codes(unknown)).toEqual(expected);
  expect(codes(lowerSource(SOURCE, { entry: "main.tsx" }))).toEqual([...expected, "MT2001 5: <></>"]);
});

test("a macro takes its whole statement", () => {
  const seen: string[] = [];
  const lowered = lowerSource(
    { "main.ts": `import { createSignal } from "solid-js"; createSignal("statement"); const s = createSignal("initialiser"); export const t = "after";` },
    {
      hooks: hooks({
        macro: (_cx, node, _api, target) => {
          seen.push(`${node.arguments[0]?.getText()} ${target?.name.getText() ?? "-"}`);
          return true;
        },
      }),
    },
  );
  accepted(lowered);
  expect(seen).toEqual([`"statement" -`, `"initialiser" s`]);
  expectHir(lowered.text, `// CHECK: module-init\n// CHECK-NEXT: init t@{{[0-9]+}} = "after"\n// CHECK-NEXT: }`);
});
