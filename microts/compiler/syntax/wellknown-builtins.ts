// The members of JavaScript's library, by the declaration the checker finds for them.
//
// The library is declared as interfaces in the global scope, which a program can extend
// and whose names a program can use for its own types. An entry is therefore the symbol of
// the global declaration, looked up once by its name, and a member belongs to the
// interface its declaration is written in.
import ts from "typescript";
import { tableKey } from "../driver/session.ts";
import { TS_PROGRAM, type TsProgram } from "./program.ts";
import { resolveAlias } from "./ts-util.ts";

/** Interfaces of values: `push` of `Array` is the method of an array. */
const INSTANCES = ["Array", "ReadonlyArray", "String", "Number", "Boolean", "Function", "CallableFunction", "NewableFunction", "Object", "Promise", "Map", "ReadonlyMap", "Set", "ReadonlySet"] as const;
/** Global objects: `sin` of `Math`, and `from` of the object `Array`. */
const OBJECTS = ["Array", "String", "Number", "Boolean", "Object", "Math", "Date", "JSON", "Promise", "console", "performance", "Error", "TypeError", "RangeError"] as const;
const GLOBALS = [
  ...(["parseInt", "parseFloat", "isNaN", "isFinite", "NaN", "Infinity", "eval"] as const),
  ...(["setTimeout", "setInterval", "clearTimeout", "clearInterval", "queueMicrotask", "structuredClone", "requestAnimationFrame", "fetch"] as const),
] as const;

export type BuiltinInstance = (typeof INSTANCES)[number];
export type BuiltinObject = (typeof OBJECTS)[number];
export type BuiltinGlobal = (typeof GLOBALS)[number];

export type Builtin =
  /** A property or method of a value. */
  | { readonly kind: "member"; readonly of: BuiltinInstance; readonly name: string }
  /** A property or method of a global object. */
  | { readonly kind: "static"; readonly of: BuiltinObject; readonly name: string }
  /** The global object itself: `String(x)`, `new Array(3)`. */
  | { readonly kind: "object"; readonly name: BuiltinObject }
  | { readonly kind: "global"; readonly name: BuiltinGlobal };

type Owner = { readonly kind: "member"; readonly of: BuiltinInstance } | { readonly kind: "static"; readonly of: BuiltinObject };

export class BuiltinSymbols {
  private readonly checker: ts.TypeChecker;
  private readonly globals = new Map<ts.Symbol, Builtin>();
  private readonly owners = new Map<ts.Symbol, Owner>();

  constructor(program: TsProgram) {
    this.checker = program.checker;
    for (const name of INSTANCES) {
      const symbol = this.global(name, ts.SymbolFlags.Interface);
      if (symbol !== undefined) this.owners.set(symbol, { kind: "member", of: name });
    }
    for (const name of OBJECTS) {
      const symbol = this.global(name, ts.SymbolFlags.Value);
      if (symbol === undefined) continue;
      this.globals.set(symbol, { kind: "object", name });
      // `Math` is a variable whose interface is also called `Math`; `Array` is one of type `ArrayConstructor`.
      const owner = this.checker.getTypeOfSymbol(symbol).getSymbol();
      if (owner !== undefined && !this.owners.has(owner)) this.owners.set(owner, { kind: "static", of: name });
    }
    for (const name of GLOBALS) {
      const symbol = this.global(name, ts.SymbolFlags.Value);
      if (symbol !== undefined) this.globals.set(symbol, { kind: "global", name });
    }
  }

  classify(found: ts.Symbol | undefined): Builtin | undefined {
    if (found === undefined) return undefined;
    const symbol = resolveAlias(found, this.checker);
    const known = this.globals.get(symbol);
    if (known !== undefined) return known;
    // A member of `Array<i32>` is a copy of the member that `Array<T>` declares.
    for (const declaration of symbol.declarations ?? []) {
      const { parent } = declaration;
      if (!ts.isInterfaceDeclaration(parent) && !ts.isClassDeclaration(parent)) continue;
      const owner = parent.name === undefined ? undefined : this.checker.getSymbolAtLocation(parent.name);
      const entry = owner === undefined ? undefined : this.owners.get(owner);
      if (entry !== undefined) return { ...entry, name: symbol.name };
    }
    return undefined;
  }

  private global(name: string, meaning: ts.SymbolFlags): ts.Symbol | undefined {
    return this.checker.resolveName(name, undefined, meaning, false);
  }
}

/** Available once the session has its TS_PROGRAM. */
export const BUILTINS = tableKey<BuiltinSymbols>("built-in symbols", (session) => new BuiltinSymbols(session.table(TS_PROGRAM)));
