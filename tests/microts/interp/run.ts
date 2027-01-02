// What the tests of the interpreter share.

import { expect } from "bun:test";
import { type InterpHost, type InterpOptions, Interpreter, MirTrap, type InterpTrapReason } from "../../../microts/compiler/mir/interp.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { fnNamed } from "../mir/verify-kit.ts";

export class RecordingHost implements InterpHost {
  readonly logs: string[] = [];
  private readonly randoms: number[];

  constructor({ randoms = [], clock = 0 }: { readonly randoms?: readonly number[]; readonly clock?: number } = {}) {
    this.randoms = [...randoms];
    this.clock = clock;
  }

  readonly clock: number;

  log(text: string): void {
    this.logs.push(text);
  }

  random(): number {
    return this.randoms.shift() ?? 0;
  }

  now(): number {
    return this.clock;
  }
}

/** A program with a way to call its functions on canonical text. At "built", each read is compared with what JavaScript has there. */
export class Run {
  readonly host: RecordingHost;
  readonly interp: Interpreter;

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
    { host = new RecordingHost(), ...options }: InterpOptions & { readonly host?: RecordingHost } = {},
  ) {
    this.host = host;
    this.interp = new Interpreter(program, types, host, { checkIdentity: program.phase === "built", ...options });
  }

  /** Calls the function `name`; arguments and result are canonical text. */
  call(name: string, ...args: readonly string[]): string {
    const fn = fnNamed(this.program, name);
    const values = args.map((text, i) => {
      const param = fn.params[i];
      if (param === undefined) throw new Error(`"${name}" has no parameter ${i}`);
      return this.interp.parse(text, fn.locals.get(param).ty);
    });
    return this.interp.text({ value: this.interp.call(fn.id, values), ty: fn.ret });
  }
}

/** For a program that shows how MIR copies a value where JavaScript shares the object. The alias analysis rejects the source of such a program. */
export const COPIES_SHOW = { checkIdentity: false } as const satisfies InterpOptions;

/** A run of a program the verifier accepts. */
export function runValid(program: MirProgram, types: TypeInterner, options: ConstructorParameters<typeof Run>[2] = {}): Run {
  expect(verifyMir(program, types).map(({ rule, message }) => `${rule}: ${message}`)).toEqual([]);
  return new Run(program, types, options);
}

export function trapOf(run: () => unknown): MirTrap {
  const caught = thrownBy(run);
  if (!(caught instanceof MirTrap)) throw caught instanceof Error ? caught : new Error("the program does not trap");
  return caught;
}

export function expectTrap(reason: InterpTrapReason, run: () => unknown): void {
  expect(trapOf(run).reason).toBe(reason);
}

/** The message of the CompilerBug that `run` ends in. */
export function bugOf(run: () => unknown): string {
  const caught = thrownBy(run);
  if (!(caught instanceof CompilerBug)) throw caught instanceof Error ? caught : new Error("the interpreter reports no bug");
  return caught.message;
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (caught) {
    return caught;
  }
  return undefined;
}
