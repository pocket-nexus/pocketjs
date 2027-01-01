import { expect, test } from "bun:test";
import ts from "typescript";
import { Session } from "../../../microts/compiler/driver/session.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { createProgram, TS_PROGRAM } from "../../../microts/compiler/syntax/program.ts";
import { fixture, VIRTUAL } from "./fixtures.ts";

/** The declarations the checker needs, in place of TypeScript's own lib. */
const LIB = `
interface Array<T> { readonly length: number; [n: number]: T }
interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {}
interface NewableFunction {} interface Number {} interface Object {} interface RegExp {} interface String {}
`;

function inMemory(files: Readonly<Record<string, string>>) {
  const session = new Session({
    app: { rootDir: "/app", entry: "/app/App.tsx", framework: "solid" },
    host: memorySourceHost({
      "/app/App.tsx": "export {};",
      "/node_modules/typescript/lib/lib.esnext.d.ts": LIB,
      ...files,
    }),
  });
  const program = createProgram(session, Object.keys(files).filter((path) => path.startsWith("/app/") && path.endsWith(".ts")));
  return { session, program };
}

const summary = (session: Session): string[] =>
  session.diagnostics.all().map((d) => `${session.sources.format(d.primary)} ${d.code} ${d.message}`);

test("a program is built from memory alone, with the default options", () => {
  const { session, program } = inMemory({
    "/app/a.ts": `import { b } from "./b.ts";\nexport const a: number = b;\n`,
    "/app/b.ts": "export const b = 1;\n",
  });
  expect(program.reportTsDiagnostics()).toBe(false);
  expect(summary(session)).toEqual([]);
  expect(session.table(TS_PROGRAM)).toBe(program);
  expect(program.program.getCompilerOptions().strict).toBe(true);
});

test("type errors carry spans, and explanations become notes", () => {
  const { session, program } = inMemory({
    "/app/a.ts": `// comment\nexport const a: { x: string } = { x: 1 };\nexport const f: (n: string) => void = (n: number) => {};\n`,
  });
  expect(program.reportTsDiagnostics()).toBe(true);
  const [first, second] = session.diagnostics.all();
  expect(summary(session)[0]).toBe("a.ts:2:35 MT0101 Type 'number' is not assignable to type 'string'. (TS2322)");
  expect(first?.labels.map((l) => session.sources.format(l.span))).toEqual(["a.ts:2:19"]);
  expect(second?.notes.length).toBeGreaterThan(0);
  // Reporting is idempotent.
  expect(program.reportTsDiagnostics()).toBe(true);
  expect(session.diagnostics.count).toBe(2);
});

test("a syntax error suppresses type errors", () => {
  const { session, program } = inMemory({ "/app/a.ts": "export const a: string = 1;\nconst = ;\n" });
  expect(program.reportTsDiagnostics()).toBe(true);
  expect(session.diagnostics.all().every((d) => d.code === "MT0100")).toBe(true);
});

test("the application's .d.ts files and the files it imports by path are checked; packages are not", () => {
  const { session, program } = inMemory({
    "/app/a.ts": `import "pkg";\nimport "../shared.ts";\nimport "./ext.d.ts";\n`,
    "/app/ext.d.ts": "export declare const e: Missing;\n",
    "/app/node_modules/pkg/index.d.ts": "export declare const p: Missing;\n",
    "/shared.ts": `import "pkg2";\nexport * from "./deep.ts";\nexport const s: string = 1;\n`,
    "/deep.ts": "export const d: string = 1;\n",
    "/node_modules/pkg2/index.ts": "export const q: string = 1;\n",
  });
  expect(program.reportTsDiagnostics()).toBe(true);
  expect(summary(session).sort()).toEqual([
    "/deep.ts:1:14 MT0101 Type 'number' is not assignable to type 'string'. (TS2322)",
    "/shared.ts:3:14 MT0101 Type 'number' is not assignable to type 'string'. (TS2322)",
    "ext.d.ts:1:25 MT0101 Cannot find name 'Missing'. (TS2304)",
  ]);
});

test("the nearest tsconfig supplies the options, except those the compiler requires", () => {
  const { session, program } = inMemory({
    "/app/a.ts": `import { b } from "~/b.ts";\nexport const a = b;\n`,
    "/app/src/b.ts": "export const b = 1;\n",
    "/tsconfig.base.json": `{ "compilerOptions": { "strict": false, "noUnusedLocals": true } }`,
    "/app/tsconfig.json": `{
      // Comments are allowed.
      "extends": "../tsconfig.base.json",
      "compilerOptions": {
        "module": "esnext", "moduleResolution": "bundler", "lib": ["esnext"], "types": [], "composite": true,
        "paths": { "~/*": ["./src/*"] }
      }
    }`,
  });
  program.reportTsDiagnostics();
  expect(summary(session)).toEqual([]);
  const options = program.program.getCompilerOptions();
  expect([options.noUnusedLocals, options.strict, options.strictNullChecks, options.composite]).toEqual([
    true,
    false,
    true,
    false,
  ]);
});

test("a tsconfig cannot turn the type check off", () => {
  const { program } = inMemory({
    "/app/a.ts": "export const a: string = 1;\n",
    "/app/tsconfig.json": `{ "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "lib": ["esnext"], "types": [], "noCheck": true } }`,
  });
  expect(program.reportTsDiagnostics()).toBe(true);
});

test.each([
  `"outDir": "dist", "rootDir": "."`,
  `"declaration": true, "declarationDir": "types"`,
  `"declaration": true, "isolatedDeclarations": true`,
  `"incremental": true, "tsBuildInfoFile": "info"`,
  `"declaration": true, "declarationMap": true, "mapRoot": "maps", "sourceRoot": "src"`,
  `"outFile": "app.js"`,
])("output options of a tsconfig have no effect: %s", (output) => {
  const { session, program } = inMemory({
    "/app/a.ts": `export * from "../shared.ts";\n`,
    "/shared.ts": "export const s = 1;\n",
    "/app/tsconfig.json": `{ "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "target": "esnext", "lib": ["esnext"], "types": [], ${output} } }`,
  });
  program.reportTsDiagnostics();
  expect(summary(session)).toEqual([]);
});

test.each([
  ["module", "index.d.mts"],
  ["commonjs", "index.d.cts"],
])("under nodenext a specifier resolves as an import of a %s package does", (type, expected) => {
  const { program } = inMemory({
    "/app/a.ts": `import { p } from "pkg";\nexport const a = p;\n`,
    "/app/package.json": `{ "name": "app", "type": "${type}" }`,
    "/app/tsconfig.json": `{ "compilerOptions": { "module": "nodenext", "target": "esnext", "lib": ["esnext"], "types": [] } }`,
    "/app/node_modules/pkg/package.json": `{ "name": "pkg", "exports": { "import": "./index.mjs", "require": "./index.cjs" } }`,
    "/app/node_modules/pkg/index.d.mts": "export declare const p: number;\n",
    "/app/node_modules/pkg/index.d.cts": "export declare const p: number;\n",
  });
  const path = program.resolveModule("pkg", "/app/a.ts");
  expect(path).toBe(`/app/node_modules/pkg/${expected}`);
  // The file the program itself loaded for the import.
  expect(path !== undefined && program.sourceFile(path)).toBeTruthy();
});

test("configuration problems are MT0102", () => {
  const unknown = inMemory({ "/app/a.ts": "export {};", "/app/tsconfig.json": `{ "compilerOptions": { "module": "nope", "types": [] } }` });
  expect(unknown.program.reportTsDiagnostics()).toBe(true);
  expect(unknown.session.diagnostics.all()[0]?.code).toBe("MT0102");

  const broken = inMemory({ "/app/a.ts": "export {};", "/app/tsconfig.json": "{ compilerOptions" });
  expect(broken.program.reportTsDiagnostics()).toBe(true);
  expect(summary(broken.session)[0]).toStartWith("tsconfig.json:1:");
});

test("spanOf excludes leading comments and registers the file once", () => {
  const text = "// lead\nexport const a = 1;\n";
  const { session, program } = inMemory({ "/app/a.ts": text });
  const file = program.sourceFile("/app/a.ts");
  const statement = file?.statements[0];
  if (file === undefined || statement === undefined) throw new Error("a.ts did not parse");
  const span = program.spanOf(statement);
  expect(session.sources.text(span)).toBe("export const a = 1;");
  expect(program.fileId(file)).toBe(span.file);
  expect(program.sourceFile("/app/none.ts")).toBeUndefined();
});

test("overlay files join a program over the repository", () => {
  const { session, program, file } = fixture("solid", {
    "App.tsx": `
      import { View, Text } from "@pocketjs/framework/solid/components";
      import { createSignal } from "solid-js";
      export default function App() {
        const [n] = createSignal(0);
        return <View class="p-2"><Text>{n()}</Text></View>;
      }`,
  });
  expect(program.reportTsDiagnostics()).toBe(false);
  expect(session.diagnostics.count).toBe(0);
  expect(program.isApplicationFile(file("App.tsx"))).toBe(true);
  expect(program.program.getSourceFiles().filter(program.isApplicationFile).length).toBe(1);
  expect(file("App.tsx").fileName).toBe(`${VIRTUAL}/App.tsx`);
  expect(ts.isSourceFile(file("App.tsx"))).toBe(true);
});
