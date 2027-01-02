// Values of a newtype: the library and the operators take the value below it.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

const NEWTYPES = `type Id = i32 & { readonly __newtype?: "Id" }; type Name = string & { readonly __newtype?: "Name" };
  type Flag = boolean & { readonly __newtype?: "Flag" }; type Side = ("l" | "r") & { readonly __newtype?: "Side" };`;

test("a label of a switch has the type of the value, and the labels can cover it", () => {
  const lowered = lowerSource(`${NEWTYPES}
  export function f(id: Id, side: Side): void {
    switch (id) { case 1: break; default: break; }
    switch (side) { case "l": break; case "r": break; }
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: switch (id#{{[0-9]+}}) {
     // CHECK-NEXT: case coerce<newtype-wrap>(1): {
     // CHECK: switch<exhaustive> (side#{{[0-9]+}}) {
     // CHECK-NEXT: case coerce<newtype-wrap>(enum("l")): {
     // CHECK: case coerce<newtype-wrap>(enum("r")): {`,
  );
});

test("a newtype over a text has the members and the characters of the text", () => {
  const lowered = lowerSource(`${NEWTYPES}
  export function f(n: Name): void { const a = n.length; const b = n.toUpperCase(); const c = n[0]; for (const ch of n) {} const [d] = n; const e = [...n]; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = str.length([[N:coerce<newtype-unwrap>\\(n#[0-9]+\\)]])
     // CHECK-NEXT: const b#{{[0-9]+}}: string = str.toUpperCase([[N]])
     // CHECK-NEXT: const c#{{[0-9]+}}: string | undefined = str.at([[N]], 0)
     // CHECK-NEXT: for (ch#{{[0-9]+}}: string of str.chars([[N]])) {}
     // CHECK-NEXT: const [[T:tmp#[0-9]+]]: string[] = str.chars([[N]])
     // CHECK-NEXT: const d#{{[0-9]+}}: string | undefined = [[T]][0]
     // CHECK-NEXT: const e#{{[0-9]+}}: string[] = [...str.chars([[N]])]`,
  );
});

test("a newtype over a boolean has its methods, and a comparison is one of the values below", () => {
  const lowered = lowerSource(`${NEWTYPES}
  export function f(x: Flag, b: boolean, s: Side): void { const a = x.toString(); const c = x === b; const d = x === true; const e = s === "l"; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: string = \`\${[[X:coerce<newtype-unwrap>\\(x#[0-9]+\\)]]}\`
     // CHECK-NEXT: const c#{{[0-9]+}}: boolean = [[X]] === b#{{[0-9]+}}
     // CHECK-NEXT: const d#{{[0-9]+}}: boolean = [[X]] === true
     // CHECK-NEXT: const e#{{[0-9]+}}: boolean = coerce<newtype-unwrap>(s#{{[0-9]+}}) === enum("l")`,
  );
});

test("an object has no method of a boolean", () => {
  lowerRejected(`export function f(o: { x: i32 }): string { return o.toString(); } // @error MT2001 "toString"`);
});
