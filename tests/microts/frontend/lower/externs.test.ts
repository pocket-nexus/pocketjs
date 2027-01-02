import { expect, test } from "bun:test";
import { accepted, codes, expectHir, lowerSource } from "./kit.ts";

const NUM = `import type { i32 } from "@pocketjs/framework/solid/std"; `;

test("a declaration file is an extern module with functions and variables", () => {
  const lowered = lowerSource({
    "main.ts": `${NUM}import { beep, later, level } from "./host"; export function f(): i32 { beep(1, "a"); return level; } export const g = later;`,
    "host.d.ts": `${NUM}export declare function beep(tone: i32, name: string): void; export declare let level: i32;
      export declare const limit: i32; export declare function later(): Promise<i32>; export interface Shape { x: i32 }`,
  });
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK-LABEL: extern module "host" {
     // CHECK-DAG: export beep = beep@[[BEEP:[0-9]+]]
     // CHECK-DAG: export level = level@[[LEVEL:[0-9]+]]
     // CHECK: extern function beep@[[BEEP]](tone: i32, name: string): void
     // CHECK-NEXT: extern let level@[[LEVEL]]: i32
     // CHECK-NEXT: extern const limit@{{[0-9]+}}: i32
     // CHECK-NEXT: extern async function later@[[LATER:[0-9]+]](): i32
     // CHECK-LABEL: source module "main" {
     // CHECK: init g@{{[0-9]+}} = later@[[LATER]]
     // CHECK: beep@[[BEEP]](1, "a")
     // CHECK-NEXT: return level@[[LEVEL]]`,
  );
});

test("an ambient module has the name it is imported by; global declarations form a module of their own", () => {
  const lowered = lowerSource(
    {
      "main.ts": `import { ping } from "device"; ping(); reboot();`,
      "env.d.ts": `declare module "device" { export function ping(): void; } declare function reboot(): void;`,
    },
    { roots: ["env.d.ts"] },
  );
  accepted(lowered);
  expect([...lowered.program.modules].map(({ kind, name }) => `${kind} ${name}`)).toEqual(["extern env", "extern device", "source main"]);
  expectHir(lowered.text, `// CHECK: module-init\n// CHECK-NEXT: ping@{{[0-9]+}}()\n// CHECK-NEXT: reboot@{{[0-9]+}}()`);
});

test("what the host cannot provide is reported at its declaration, and its use is not", () => {
  const lowered = lowerSource({
    "main.ts": `import { a, over } from "./host"; over("x"); export const f = a;`,
    "host.d.ts": `export declare function a(): void;
export declare function over(x: boolean): void; export declare function over(x: string): void;
export declare function gen<T>(x: T): T;
export declare class G { x: string; }`,
  });
  expect(codes(lowered)).toEqual(["MT2001 2: over", "MT2001 3: gen", "MT2001 4: G"]);
  expectHir(lowered.text, `// CHECK: init f@{{[0-9]+}} = a@{{[0-9]+}}`);
});
