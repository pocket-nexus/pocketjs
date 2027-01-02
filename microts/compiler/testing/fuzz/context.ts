// What a generator knows at one point of a program: the names in scope, the functions it can
// call, and the places TypeScript has narrowed.

import { bug } from "../../support/assert.ts";
import { Choices } from "./choices.ts";
import type { Profile } from "./profiles.ts";
import { type Expr, expr, type Stmt, stmt } from "./tree.ts";
import { optionOf, text, type Ty, Universe } from "./types.ts";

export interface Variable {
  /** The expression that names it: an identifier, `this`, or a narrowed place. */
  readonly expr: Expr;
  /** The text TypeScript compares places by. */
  readonly path: string;
  readonly ty: Ty;
  readonly assignable: boolean;
  /** The number of functions around the declaration inside the module. */
  readonly level: number;
  /** A counter of a loop: a likely index. */
  readonly isIndex: boolean;
  /** Names a place by a type that holds after a test only. */
  readonly narrowed: boolean;
}

export interface Param {
  readonly name: string;
  readonly ty: Ty;
  /** `optional`: declared with `?`. `defaulted`: declared with a default value. */
  readonly form: "plain" | "optional" | "defaulted";
}

export interface Callable {
  readonly name: string;
  /** The class of a method. */
  readonly receiver: string | null;
  readonly params: readonly Param[];
  readonly ret: Ty;
  /** Has the last parameter `d`, which bounds the depth of recursive calls. */
  readonly recursive: boolean;
  /** A function calls only functions before it, except with a smaller depth. */
  readonly order: number;
}

/** Below this nesting every object is a small literal. */
export const MOST_NESTING = 2;

interface FunctionState {
  level: number;
  /** Null: no `return` statement is generated below the end of the body. */
  ret: Ty | null;
  loops: number;
}

export class Context {
  readonly choices: Choices;
  readonly universe = new Universe();
  readonly callables: Callable[] = [];
  /** Types of variables, parameters and results, with their weights. */
  readonly pool: (readonly [Ty, number])[] = [];
  /** Function types that occur in the program. */
  readonly fnTypes: Ty[] = [];
  /** Declarations a generated expression needs. */
  readonly helpers: Stmt[] = [];
  /** The order of the function whose body is generated. Infinity in a case function. */
  order = 0;
  /** The body can read the depth parameter `d`. */
  hasDepth = false;
  blockDepth = 0;
  /** The expressions around the one that is generated, through the bodies of lambdas. It bounds the size of an expression. */
  private depth = 0;
  fn: FunctionState = { level: 0, ret: null, loops: 0 };
  private variables: readonly Variable[] = [];
  private pins: readonly string[] = [];
  private readonly consumed = new Set<Variable>();
  private readonly absent = new Map<string, string>();
  private names = 0;

  constructor(
    seed: number,
    readonly profile: Profile,
  ) {
    this.choices = new Choices(seed);
  }

  name(prefix: string): string {
    return `${prefix}${this.names++}`;
  }

  declare(name: string, ty: Ty, { assignable = false, isIndex = false }: { readonly assignable?: boolean; readonly isIndex?: boolean } = {}): Variable {
    return this.add({ expr: expr(text(ty), name), path: name, ty, assignable, level: this.fn.level, isIndex, narrowed: false });
  }

  /** The variables that can still be named, the innermost last. */
  visible(): readonly Variable[] {
    return this.variables.filter((variable) => !this.consumed.has(variable));
  }

  consume(variable: Variable): void {
    this.consumed.add(variable);
  }

  /** Generates a region whose declarations end with it. */
  nested<T>(generate: () => T): T {
    const { variables, pins } = this;
    this.blockDepth++;
    try {
      return generate();
    } finally {
      this.blockDepth--;
      this.variables = variables;
      this.pins = pins;
    }
  }

  /**
   * Generates the body of a function. TypeScript keeps a narrowing inside a function only for
   * a `const` and not for a place below one.
   */
  inFunction<T>(ret: Ty | null, generate: () => T): T {
    const outer = this.fn;
    return this.nested(() => {
      this.variables = this.variables.filter(({ narrowed, path, level }) => !narrowed || (level === -1 && isIdentifier(path)));
      this.fn = { level: outer.level + 1, ret, loops: 0 };
      try {
        return generate();
      } finally {
        this.fn = outer;
      }
    });
  }

  /** `nesting` or the depth of the expressions around, whichever is more. */
  within<T>(nesting: number, generate: (nesting: number) => T): T {
    const around = Math.max(nesting, this.depth);
    const before = this.depth;
    this.depth = around + 1;
    try {
      return generate(around);
    } finally {
      this.depth = before;
    }
  }

  /** Whether the next expression has to be a small one. */
  get isDeep(): boolean {
    return this.depth >= MOST_NESTING;
  }

  inLoop<T>(generate: () => T): T {
    return this.nested(() => {
      this.fn.loops++;
      try {
        return generate();
      } finally {
        this.fn.loops--;
      }
    });
  }

  /**
   * In the rest of the region the place has the type. `source` is the variable when the
   * place is a whole variable; it has the declared type and is hidden.
   */
  narrow(place: Expr, path: string, ty: Ty, source: Variable | null): void {
    if (source !== null) this.variables = this.variables.filter((variable) => variable !== source);
    this.pins = [...this.pins, path];
    const level = source !== null && !source.assignable ? -1 : this.fn.level;
    this.add({ expr: expr(text(ty), ...place.parts), path, ty, assignable: false, level, isIndex: false, narrowed: true });
  }

  /** An assignment to the place would end a narrowing that the region relies on. */
  isPinned(path: string): boolean {
    return this.pins.some((pin) => pin === path || pin.startsWith(`${path}.`) || pin.startsWith(`${path}[`));
  }

  /**
   * An absent value. TypeScript narrows a variable to the type of the assigned value, and a
   * later use after `undefined` would be an error, so the value comes from a function.
   */
  none(inner: Ty): Expr {
    const ty = text(optionOf(inner));
    let name = this.absent.get(ty);
    if (name === undefined) {
      name = `none${this.absent.size}`;
      this.absent.set(ty, name);
      this.helpers.push(stmt(`const ${name} = (): ${ty} => undefined;`));
    }
    return expr(ty, `${name}()`);
  }

  /** A variable that is assigned and serves as a position. */
  counter(): Variable | null {
    const found = this.visible().filter(({ isIndex, assignable }) => isIndex && assignable);
    return found.length === 0 ? null : this.choices.pick(found);
  }

  poolType(): Ty {
    return this.choices.weighted(this.pool);
  }

  private add(variable: Variable): Variable {
    if (variable.path === "") bug("a variable without a name");
    this.variables = [...this.variables, variable];
    return variable;
  }
}

function isIdentifier(path: string): boolean {
  return path !== "this" && !path.includes(".") && !path.includes("[");
}
