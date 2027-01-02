import ts from "typescript";
import { tableKey } from "../driver/session.ts";
import { TS_PROGRAM, type TsProgram } from "./program.ts";
import {
  aliasDeclarationOf,
  aliasedReference,
  declarationOf,
  globalAugmentations,
  moduleSymbolOfFile,
  referencedSymbol,
  resolveAlias,
  symbolOfExpression,
} from "./ts-util.ts";
import { matchType, presentMembers, type TypeIndex, type TypeMatch } from "./wellknown-types.ts";
import {
  describesType,
  WELL_KNOWN_MODULES,
  type Dialect,
  type WellKnownApi,
  type WellKnownModule,
} from "./wellknown-modules.ts";

export type { Dialect, WellKnownApi } from "./wellknown-modules.ts";
export type { Brand, TypeMatch } from "./wellknown-types.ts";

/** The meaning of a framework or standard library symbol, with its owner. */
export type WellKnown = (
  | WellKnownApi
  /** A value a well-known module exports and the compiler gives no meaning to. */
  | { readonly kind: "unsupported"; readonly module: string; readonly name: string }
) & { readonly dialect: Dialect };

/**
 * The well-known symbols of one program. The table is keyed by symbol identity: a name
 * in user code has no influence on a lookup. A module the program does not contain has
 * no entries.
 */
export class WellKnownSymbols {
  private readonly checker: ts.TypeChecker;
  private readonly symbols = new Map<ts.Symbol, WellKnown>();
  private readonly index: TypeIndex;

  constructor(program: TsProgram, entry: string) {
    this.checker = program.checker;
    for (const module of WELL_KNOWN_MODULES) {
      const path = program.resolveModule(module.specifier, entry);
      const file = path === undefined ? undefined : program.sourceFile(path);
      const symbol = file === undefined ? undefined : moduleSymbolOfFile(file, this.checker);
      if (symbol !== undefined) this.addModule(module, symbol);
    }
    this.index = { checker: this.checker, symbols: this.symbols, unions: this.unionAliases() };
  }

  /** Import aliases and re-exports are followed to the symbol they denote. */
  classifySymbol(symbol: ts.Symbol): WellKnown | undefined {
    return this.symbols.get(resolveAlias(symbol, this.checker));
  }

  /** The well-known type `type` is, whether or not the checker kept the alias it was written with. */
  classifyType(type: ts.Type): WellKnown | undefined {
    return this.matchType(type)?.wellKnown;
  }

  /** `classifyType` with the type arguments and, for a branded type, its parts. */
  matchType(type: ts.Type): TypeMatch | undefined {
    return matchType(type, this.index);
  }

  /** The API a call invokes: by name, through a namespace, or parenthesised. */
  classifyCallee(call: ts.CallExpression): WellKnown | undefined {
    return this.classifyExpression(call.expression);
  }

  /** The API an identifier or a member access denotes, as in a JSX tag or a bare reference. */
  classifyExpression(node: ts.Expression): WellKnown | undefined {
    const symbol = symbolOfExpression(node, this.checker);
    return symbol === undefined ? undefined : this.symbols.get(symbol);
  }

  private addModule(module: WellKnownModule, symbol: ts.Symbol): void {
    const described = new Map(Object.entries(module.exports));
    this.addExports(module, symbol, "", described);
    for (const name of module.globals ?? []) this.addGlobal(module, symbol, name);
  }

  private addExports(
    module: WellKnownModule,
    container: ts.Symbol,
    prefix: string,
    described: ReadonlyMap<string, WellKnownApi>,
  ): void {
    for (const exported of this.checker.getExportsOfModule(container)) {
      const name = prefix + exported.name;
      const target = resolveAlias(exported, this.checker);
      const api = described.get(name);
      if (api !== undefined) {
        this.add(target, { ...api, dialect: module.dialect });
        if (describesType(api)) this.addForwarded(target, { ...api, dialect: module.dialect });
      } else if ([...described.keys()].some((key) => key.startsWith(`${name}.`))) {
        this.addExports(module, target, `${name}.`, described);
      } else if (prefix === "" && (target.flags & ts.SymbolFlags.Value) !== 0) {
        this.add(target, { kind: "unsupported", module: module.specifier, name, dialect: module.dialect });
      }
    }
  }

  /**
   * Two specifiers can export one symbol. A meaning replaces "unsupported", never the
   * reverse. An unsupported value that modules of two owners export belongs to neither.
   */
  private add(symbol: ts.Symbol, wellKnown: WellKnown): void {
    const known = this.symbols.get(symbol);
    if (known === undefined || (known.kind === "unsupported" && wellKnown.kind !== "unsupported")) {
      this.symbols.set(symbol, wellKnown);
    } else if (known.kind === "unsupported" && known.dialect !== wellKnown.dialect) {
      this.symbols.set(symbol, { ...known, dialect: "core" });
    }
  }

  /**
   * `export type i32 = N.i32` declares a second symbol for the type of N.i32, and the
   * checker reports the inner one as the alias of the type. Both mean the same.
   */
  private addForwarded(symbol: ts.Symbol, wellKnown: WellKnown): void {
    for (let current = symbol; ; ) {
      const reference = aliasedReference(current);
      if (reference === undefined || reference.typeArguments !== undefined) return;
      const target = referencedSymbol(reference, this.checker);
      if (target === undefined || this.symbols.has(target)) return;
      this.symbols.set(target, wellKnown);
      current = target;
    }
  }

  /** A `declare global` variable of the file that declares the export of the same name. */
  private addGlobal(module: WellKnownModule, container: ts.Symbol, name: string): void {
    const exported = this.checker.tryGetMemberInModuleExports(name, container);
    if (exported === undefined) return;
    const target = resolveAlias(exported, this.checker);
    const wellKnown = this.symbols.get(target);
    const file = declarationOf(target)?.getSourceFile();
    if (wellKnown === undefined || file === undefined) return;
    const global = globalAugmentations(file, this.checker).get(name);
    if (global !== undefined) this.add(global, wellKnown);
  }

  /** The member sets of the well-known aliases of unions, which have no brand to recognise. */
  private unionAliases(): TypeIndex["unions"] {
    const out: TypeIndex["unions"][number][] = [];
    for (const [symbol, wellKnown] of this.symbols) {
      if (wellKnown.kind !== "type" || aliasDeclarationOf(symbol)?.typeParameters !== undefined) continue;
      const type = this.checker.getDeclaredTypeOfSymbol(symbol);
      if (type.isUnion()) out.push({ members: presentMembers(type, this.checker), wellKnown });
    }
    return out;
  }
}

/** Available once the session has its TS_PROGRAM. */
export const WELL_KNOWN = tableKey<WellKnownSymbols>(
  "well-known symbols",
  (session) => new WellKnownSymbols(session.table(TS_PROGRAM), session.app.entry),
);
