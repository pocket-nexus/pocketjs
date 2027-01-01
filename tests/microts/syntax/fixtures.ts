import { resolve } from "node:path";
import ts from "typescript";
import type { FrameworkId } from "../../../microts/compiler/driver/app-config.ts";
import { Session } from "../../../microts/compiler/driver/session.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { createProgram, type TsProgram } from "../../../microts/compiler/syntax/program.ts";
import { WELL_KNOWN, type WellKnown, type WellKnownSymbols } from "../../../microts/compiler/syntax/wellknown.ts";

export const ROOT = resolve(import.meta.dir, "../../..");
/** Exists only in the overlay. Its parents are the repository, so specifiers resolve as in an app. */
export const VIRTUAL = `${ROOT}/tests/microts/syntax/virtual`;
/** Global JSX types. No import leads to this file, so it is a root. */
export const JSX_TYPES = `${ROOT}/framework/src/jsx.d.ts`;

export interface Fixture {
  readonly session: Session;
  readonly program: TsProgram;
  readonly known: WellKnownSymbols;
  file(name: string): ts.SourceFile;
  /** The type of the variable, parameter or property called `name`. */
  typeOf(file: string, name: string): ts.Type;
  /** What the variable's type is. */
  type(file: string, name: string): string | undefined;
  /** What the call that initialises the variable invokes. */
  callee(file: string, name: string): string | undefined;
}

export function fixture(framework: FrameworkId, files: Readonly<Record<string, string>>): Fixture {
  const entry = framework === "solid" ? "App.tsx" : "App.vue";
  const overlay = Object.fromEntries(Object.entries(files).map(([name, text]) => [`${VIRTUAL}/${name}`, text]));
  const session = new Session({
    app: { rootDir: VIRTUAL, entry: `${VIRTUAL}/${entry}`, framework },
    host: memorySourceHost({ [`${VIRTUAL}/${entry}`]: "export {};", ...overlay }, { base: nodeSourceHost() }),
  });
  const program = createProgram(session, [...Object.keys(overlay), JSX_TYPES]);
  const known = session.table(WELL_KNOWN);

  const file = (name: string): ts.SourceFile => {
    const found = program.sourceFile(`${VIRTUAL}/${name}`);
    if (found === undefined) throw new Error(`${name} is not in the program`);
    return found;
  };
  const declaration = (fileName: string, name: string): ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement => {
    const search = (node: ts.Node): ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | undefined => {
      if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) {
        if (ts.isIdentifier(node.name) && node.name.text === name) return node;
      }
      return ts.forEachChild(node, search);
    };
    const found = search(file(fileName));
    if (found === undefined) throw new Error(`${fileName} declares no ${name}`);
    return found;
  };
  const typeOf = (fileName: string, name: string): ts.Type =>
    program.checker.getTypeAtLocation(declaration(fileName, name));
  return {
    session,
    program,
    known,
    file,
    typeOf,
    type: (fileName, name) => show(known.classifyType(typeOf(fileName, name))),
    callee(fileName, name) {
      const { initializer } = declaration(fileName, name);
      if (initializer === undefined || !ts.isCallExpression(initializer)) throw new Error(`${name} is not a call`);
      return show(known.classifyCallee(initializer));
    },
  };
}

/** "dialect kind value". */
export function show(wellKnown: WellKnown | undefined): string | undefined {
  if (wellKnown === undefined) return undefined;
  const { dialect, kind, ...rest } = wellKnown;
  return [dialect, kind, ...Object.values(rest)].join(" ");
}
