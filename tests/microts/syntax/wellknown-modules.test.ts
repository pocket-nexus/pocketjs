import { expect, test } from "bun:test";
import ts from "typescript";
import {
  MICROTS_BUILTINS,
  MICROTS_ELEMENTS,
  MICROTS_EXTENDED_BUILTINS,
  MICROTS_INPUT_ELEMENTS,
  MICROTS_NUMERIC_TYPES,
  MICROTS_UNIT_TYPES,
} from "../../../contracts/spec/microts.ts";
import { moduleSymbolOfFile, resolveAlias } from "../../../microts/compiler/syntax/ts-util.ts";
import { WELL_KNOWN_MODULES } from "../../../microts/compiler/syntax/wellknown-modules.ts";
import { fixture, JSX_TYPES } from "./fixtures.ts";

const exportsOf = (specifier: string) => {
  const module = WELL_KNOWN_MODULES.find((m) => m.specifier === specifier);
  if (module === undefined) throw new Error(`${specifier} is not in the table`);
  return Object.entries(module.exports);
};
const namesOf = (specifier: string, kinds: readonly string[]): string[] =>
  exportsOf(specifier)
    .filter(([, api]) => kinds.includes(api.kind))
    .map(([name]) => name)
    .sort();

test("the library entries are those of contracts/spec/microts.ts", () => {
  const std = "@pocketjs/framework/solid/std";
  expect(namesOf(std, ["numeric"])).toEqual([...MICROTS_NUMERIC_TYPES].sort());
  expect(namesOf(std, ["unit"])).toEqual(Object.keys(MICROTS_UNIT_TYPES).sort());
  // The contract declares these outside its tables, as literal declaration text.
  const declared = ["map", "filter", "find", "some", "copy", "equals"];
  expect(namesOf(std, ["std", "numeric"])).toEqual(
    [...Object.keys(MICROTS_BUILTINS), ...Object.keys(MICROTS_EXTENDED_BUILTINS), ...declared].sort(),
  );
  const elements = [...Object.keys(MICROTS_ELEMENTS), ...Object.keys(MICROTS_INPUT_ELEMENTS)].sort();
  for (const components of ["@pocketjs/framework/solid/components", "@pocketjs/framework/vue-vapor/components"]) {
    expect(namesOf(components, ["component"])).toEqual(elements);
  }
});

test("every specifier resolves and has every export the table names", () => {
  const { program, known } = fixture("solid", {
    "all.ts": WELL_KNOWN_MODULES.map((m) => `import "${m.specifier}";`).join("\n"),
  });
  const { checker } = program;
  const missing: string[] = [];
  for (const module of WELL_KNOWN_MODULES) {
    const path = program.resolveModule(module.specifier, JSX_TYPES);
    const file = path === undefined ? undefined : program.sourceFile(path);
    const symbol = file === undefined ? undefined : moduleSymbolOfFile(file, checker);
    if (symbol === undefined) {
      missing.push(module.specifier);
      continue;
    }
    for (const [name, api] of Object.entries(module.exports)) {
      let target: ts.Symbol | undefined = symbol;
      for (const part of name.split(".")) {
        const found: ts.Symbol | undefined = target && checker.getExportsOfModule(target).find((s) => s.name === part);
        target = found && resolveAlias(found, checker);
      }
      const classified = target && known.classifySymbol(target);
      if (classified?.kind !== api.kind || classified.dialect !== module.dialect) missing.push(`${module.specifier} ${name}`);
    }
  }
  expect(missing).toEqual([]);
});
