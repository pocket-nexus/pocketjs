import ts from "typescript";
import type { FrameworkId } from "../../../microts/compiler/driver/app-config.ts";
import type { CompileOptions } from "../../../microts/compiler/driver/options.ts";
import { TypeLowering } from "../../../microts/compiler/frontend/ts/types.ts";
import type { ShapeId, TyId } from "../../../microts/compiler/support/ids.ts";
import { createProgram } from "../../../microts/compiler/syntax/program.ts";
import { WELL_KNOWN } from "../../../microts/compiler/syntax/wellknown.ts";
import { Session } from "../../../microts/compiler/driver/session.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { printTy, type PrintTyOptions } from "../../../microts/compiler/types/print.ts";
import { JSX_TYPES, ROOT } from "../syntax/fixtures.ts";

/** Exists only in the overlay; its parents are the repository, so specifiers resolve as in an app. */
const VIRTUAL = `${ROOT}/tests/microts/frontend/virtual`;

const STD = `
  import type { Cap, Color, Deg, Ms, Px, StyleClass, f32, f64, i8, i16, i32, i64, u8, u16, u32, u64, usize } from "@pocketjs/framework/solid/std";
`;

export interface TypesFixture {
  readonly session: Session;
  readonly checker: ts.TypeChecker;
  readonly types: TypeInterner;
  readonly lowering: TypeLowering;
  readonly file: ts.SourceFile;
  /** The declaration of a variable, parameter, function, type or type parameter. */
  node(name: string): ts.NamedDeclaration;
  /** The annotation of a variable. */
  annotation(name: string): ts.TypeNode;
  /** Lowers the annotation of a variable. */
  lower(name: string): TyId;
  /** Lowers it and prints the result; `expand` shows the structure of a named type. */
  show(name: string, options?: PrintTyOptions): string;
  shape(id: TyId): ShapeId;
  /** The diagnostics since the last call: code, text at the primary span, text at each label. */
  diagnostics(): readonly string[];
  /** The same checked program with no type lowered yet. */
  unlowered(): TypesFixture;
}

export interface FixtureOptions {
  readonly framework?: FrameworkId;
  readonly options?: Partial<CompileOptions>;
  readonly files?: Readonly<Record<string, string>>;
}

export function typesFixture(source: string, { framework = "solid", options, files = {} }: FixtureOptions = {}): TypesFixture {
  const path = `${VIRTUAL}/types.ts`;
  const entry = `${VIRTUAL}/${framework === "solid" ? "App.tsx" : "App.vue"}`;
  const text = `${STD}${source}\nexport {};\n`;
  const overlay = Object.fromEntries(Object.entries(files).map(([name, content]) => [`${VIRTUAL}/${name}`, content]));
  const session = new Session({
    app: { rootDir: VIRTUAL, entry, framework },
    host: memorySourceHost({ [entry]: "export {};", [path]: text, ...overlay }, { base: nodeSourceHost() }),
    ...(options !== undefined ? { options } : {}),
  });
  const program = createProgram(session, [path, JSX_TYPES]);
  program.reportTsDiagnostics();
  const broken = session.diagnostics.all().map((d) => `${session.sources.format(d.primary)} ${d.message}`);
  if (broken.length > 0) throw new Error(`the fixture does not type-check:\n${broken.join("\n")}`);
  const file = program.sourceFile(path);
  if (file === undefined) throw new Error("the fixture is not in the program");

  const named = new Map<string, ts.NamedDeclaration>();
  const collect = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isTypeParameterDeclaration(node)
    ) {
      if (node.name !== undefined && ts.isIdentifier(node.name) && !named.has(node.name.text)) named.set(node.name.text, node);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);

  const node = (name: string): ts.NamedDeclaration => {
    const found = named.get(name);
    if (found === undefined) throw new Error(`the fixture declares no ${name}`);
    return found;
  };
  const annotation = (name: string): ts.TypeNode => {
    const found = node(name);
    if (!(ts.isVariableDeclaration(found) || ts.isParameter(found)) || found.type === undefined) {
      throw new Error(`${name} has no annotation`);
    }
    return found.type;
  };
  const withTables = (): TypesFixture => {
    const types = new TypeInterner();
    const lowering = new TypeLowering(session, program, session.table(WELL_KNOWN), types);
    let read = session.diagnostics.count;
    return {
      session,
      checker: program.checker,
      types,
      lowering,
      file,
      node,
      annotation,
      lower: (name) => lowering.lowerTypeNode(annotation(name)),
      show: (name, printOptions) => printTy(types, lowering.lowerTypeNode(annotation(name)), printOptions),
      shape(id) {
        const ty = types.get(id);
        if (ty.kind !== "object") throw new Error(`${printTy(types, id)} is not an object type`);
        return ty.shape;
      },
      diagnostics() {
        const textAt = (span: { readonly start: number; readonly end: number }): string => text.slice(span.start, span.end);
        const all = session.diagnostics.all().slice(read);
        read = session.diagnostics.count;
        return all.map((d) => [d.code, textAt(d.primary), ...d.labels.map((label) => textAt(label.span))].join(" | "));
      },
      unlowered: withTables,
    };
  };
  return withTables();
}
