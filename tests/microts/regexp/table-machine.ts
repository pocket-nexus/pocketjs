// A machine for pattern tables, written from the format alone. The one of the runtime crate
// runs over bytes of UTF-8; this one runs over an array of characters.

import { unreachable } from "../../../microts/compiler/support/assert.ts";
import { BACKWARD, HeaderFlag, LoopMode, namedSets, NO_BOUND, Op, RunMode, SetFlag } from "../../../microts/compiler/regexp/table-format.ts";
import { type CharSet, complement, has, LINE_ENDS, MAX_POINT, MAX_UNIT, union, WORD_CHARS } from "../../../microts/compiler/regexp/sets.ts";
import type { GroupPositions } from "../../../microts/compiler/regexp/spec-matcher.ts";

const UNSET = -1;

type Entry =
  | { readonly kind: "choice"; readonly pc: number; readonly at: number }
  /** A choice that `commit` finds; `pc` is 0 when a failure passes it over. */
  | { readonly kind: "bar"; readonly pc: number; readonly at: number }
  | { readonly kind: "undo"; readonly register: number; readonly value: number }
  /** A run that can take `left` more steps of `step` characters before it goes on at `pc`. */
  | { readonly kind: "run"; readonly pc: number; readonly at: number; readonly step: number; readonly left: number; readonly set: CharSet | undefined }
  /** The bottom of a lookaround. */
  | { readonly kind: "look"; readonly negated: boolean; readonly to: number; readonly at: number };

export interface MachineOptions {
  readonly holes?: readonly string[];
  /** Whether the flag i makes the characters equal. */
  readonly equal: (a: number, b: number) => boolean;
  readonly maxRetries: number;
}

export class TableMachine {
  retries = 0;
  /** Instructions, and characters read by runs and comparisons. */
  steps = 0;
  /** The most entries that the stack had. */
  peak = 0;
  private readonly code: Uint8Array;
  private readonly options: MachineOptions;
  private readonly points: boolean;
  private readonly start: CharSet | undefined;
  private readonly entry: number;
  private readonly sets = new Map<number, readonly [set: CharSet, next: number]>();
  private chars: readonly number[] = [];
  private registers: number[] = [];
  private stack: Entry[] = [];

  constructor(code: Uint8Array, options: MachineOptions) {
    this.code = code;
    this.options = options;
    const flags = this.byte(0);
    this.points = (flags & HeaderFlag.points) !== 0;
    [this.start, this.entry] = (flags & HeaderFlag.start) !== 0 ? this.setAt(2) : [undefined, 2];
  }

  /** "limit" above the allowed number of retries. Of `groups` groups, those of `kept` have registers, in this order. */
  match(text: string, from: number, groups: number, kept: readonly number[]): readonly GroupPositions[] | undefined | "limit" {
    const offsets: number[] = [];
    const chars: number[] = [];
    for (let at = 0; at < text.length; ) {
      const char = (this.points ? text.codePointAt(at) : text.charCodeAt(at)) ?? 0;
      offsets.push(at);
      chars.push(char);
      at += char > 0xffff ? 2 : 1;
    }
    offsets.push(text.length);
    this.chars = chars;
    this.retries = 0;
    this.steps = 0;
    this.peak = 0;
    const anchored = (this.byte(0) & HeaderFlag.anchored) !== 0;
    for (let start = offsets.findLastIndex((offset) => offset <= from); start <= chars.length; start++) {
      if (anchored && start > 0) return undefined;
      if (this.start !== undefined && !has(this.start, this.char(start))) continue;
      const end = this.run(start);
      if (end === "limit") return "limit";
      if (end === undefined) continue;
      const found: GroupPositions[] = [[offsets[start] ?? 0, offsets[end] ?? 0]];
      for (let index = 1; index <= groups; index++) {
        const slot = kept.indexOf(index) + 1;
        const [first, last] = [this.registers[2 * slot] ?? UNSET, this.registers[2 * slot + 1] ?? UNSET];
        found.push(slot === 0 || first < 0 || last < 0 ? undefined : [offsets[first] ?? 0, offsets[last] ?? 0]);
      }
      return found;
    }
    return undefined;
  }

  private byte(at: number): number {
    const byte = this.code[at];
    if (byte === undefined) throw new Error(`the table has no byte ${at}`);
    return byte;
  }

  private word(at: number): number {
    return this.byte(at) | (this.byte(at + 1) << 8);
  }

  private bound(at: number): number {
    const value = this.word(at);
    return value === NO_BOUND ? Infinity : value;
  }

  private char(at: number): number {
    return this.chars[at] ?? UNSET;
  }

  private setAt(at: number): readonly [set: CharSet, next: number] {
    const known = this.sets.get(at);
    if (known !== undefined) return known;
    const head = this.byte(at);
    const width = head & 3;
    let result: readonly [CharSet, number];
    if (width === 0) {
      const named = namedSets(this.points)[head >> 2];
      if (named === undefined) throw new Error(`no named set ${head >> 2}`);
      result = [named, at + 1];
    } else {
      const long = (head & SetFlag.longCount) !== 0;
      const count = long ? this.word(at + 1) : this.byte(at + 1);
      let next = at + (long ? 3 : 2);
      const bounds = Array.from({ length: 2 * count }, () => {
        let bound = 0;
        for (let i = 0; i < width; i++) bound |= this.byte(next++) << (8 * i);
        return bound;
      });
      result = [(head & SetFlag.complement) !== 0 ? complement(bounds, this.points ? MAX_POINT : MAX_UNIT) : bounds, next];
    }
    this.sets.set(at, result);
    return result;
  }

  private store(register: number, value: number): void {
    this.remember(register, this.registers[register] ?? UNSET);
    this.registers[register] = value;
  }

  /** Keeps an old value for the newest choice, unless it has an older one or there is no choice. */
  private remember(register: number, value: number): void {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const entry = this.stack[i];
      if (entry?.kind !== "undo") {
        this.stack.push({ kind: "undo", register, value });
        return;
      }
      if (entry.register === register) return;
    }
  }

  /** Drops the newest entry of this kind and the choices above it; their old values stay for what is below. */
  private dropTo(kind: "bar" | "look"): void {
    const bottom = this.stack.findLastIndex((entry) => entry.kind === kind);
    if (bottom < 0) throw new Error(`no ${kind} on the stack`);
    for (const entry of this.stack.splice(bottom)) if (entry.kind === "undo") this.remember(entry.register, entry.value);
  }

  private run(start: number): number | undefined | "limit" {
    this.registers = Array.from({ length: this.byte(1) }, () => UNSET);
    this.stack = [];
    let state: readonly [pc: number, at: number] | undefined | "limit" = [this.entry, start];
    for (;;) {
      if (state === undefined) state = this.fail();
      if (state === undefined || state === "limit") return state;
      const [pc, at] = state;
      if (this.byte(pc) === Op.match) return at;
      this.steps++;
      this.peak = Math.max(this.peak, this.stack.length);
      state = this.step(pc, at);
    }
  }

  /** Goes back to the newest choice. */
  private fail(): readonly [pc: number, at: number] | undefined | "limit" {
    if (this.retries++ >= this.options.maxRetries) return "limit";
    for (let entry = this.stack.pop(); entry !== undefined; entry = this.stack.pop()) {
      switch (entry.kind) {
        case "undo":
          this.registers[entry.register] = entry.value;
          break;
        case "choice":
          return [entry.pc, entry.at];
        case "bar":
          if (entry.pc !== 0) return [entry.pc, entry.at];
          break;
        case "look":
          if (entry.negated) return [entry.to, entry.at];
          break;
        case "run": {
          const { pc, at, step, left, set } = entry;
          // A lazy run reads the character it takes.
          if (set !== undefined && !has(set, this.char(step > 0 ? at : at - 1))) break;
          if (left > 1) this.stack.push({ ...entry, at: at + step, left: left - 1 });
          return [pc, at + step];
        }
        default:
          return unreachable(entry, "stack entry");
      }
    }
    return undefined;
  }

  private step(pc: number, at: number): readonly [pc: number, at: number] | undefined {
    const code = this.byte(pc);
    const backward = (code & BACKWARD) !== 0;
    const step = backward ? -1 : 1;
    const beside = (position: number): number => this.char(backward ? position - 1 : position);
    switch (code & ~BACKWARD) {
      case Op.char:
        return beside(at) === this.byte(pc + 1) ? [pc + 2, at + step] : undefined;
      case Op.set: {
        const [set, next] = this.setAt(pc + 1);
        return has(set, beside(at)) ? [next, at + step] : undefined;
      }
      case Op.run: {
        const [mode, min, max] = [this.byte(pc + 1), this.word(pc + 2), this.bound(pc + 4)];
        const [set, next] = this.setAt(pc + 6);
        const most = mode === RunMode.lazy ? min : max;
        let count = 0;
        for (; count < most && has(set, beside(at)); count++) at += step;
        this.steps += count;
        if (count < min) return undefined;
        if (mode === RunMode.giveBack && count > min) this.stack.push({ kind: "run", pc: next, at, step: -step, left: count - min, set: undefined });
        if (mode === RunMode.lazy && max > min) this.stack.push({ kind: "run", pc: next, at, step, left: max - min, set });
        return [next, at];
      }
      case Op.split:
        this.stack.push({ kind: "choice", pc: this.word(pc + 1), at });
        return [pc + 3, at];
      case Op.splitLazy:
        this.stack.push({ kind: "choice", pc: pc + 3, at });
        return [this.word(pc + 1), at];
      case Op.jump:
        return [this.word(pc + 1), at];
      case Op.save:
        this.store(this.byte(pc + 1), at);
        return [pc + 2, at];
      case Op.clear:
        for (let register = this.byte(pc + 1); register <= this.byte(pc + 2); register++) this.store(register, UNSET);
        return [pc + 3, at];
      case Op.textStart:
        return at === 0 ? [pc + 1, at] : undefined;
      case Op.lineStart:
        return at === 0 || has(LINE_ENDS, this.char(at - 1)) ? [pc + 1, at] : undefined;
      case Op.textEnd:
        return at === this.chars.length ? [pc + 1, at] : undefined;
      case Op.lineEnd:
        return at === this.chars.length || has(LINE_ENDS, this.char(at)) ? [pc + 1, at] : undefined;
      case Op.wordBoundary:
      case Op.noWordBoundary: {
        const words = this.byte(pc + 1) === 1 ? union(WORD_CHARS, [0x17f, 0x17f, 0x212a, 0x212a]) : WORD_CHARS;
        const boundary = has(words, this.char(at - 1)) !== has(words, this.char(at));
        return boundary === (code === Op.wordBoundary) ? [pc + 2, at] : undefined;
      }
      case Op.look:
      case Op.lookNot:
        this.stack.push({ kind: "look", negated: code === Op.lookNot, to: this.word(pc + 1), at });
        return [pc + 3, at];
      case Op.lookEnd:
        return this.leaveLook();
      case Op.reference: {
        const groups = Array.from({ length: this.byte(pc + 2) }, (_, i) => this.byte(pc + 3 + i));
        const next = pc + 3 + groups.length;
        const group = groups.find((index) => (this.registers[2 * index] ?? UNSET) >= 0 && (this.registers[2 * index + 1] ?? UNSET) >= 0);
        if (group === undefined) return [next, at];
        return this.literal(this.chars.slice(this.registers[2 * group], this.registers[2 * group + 1]), this.byte(pc + 1) === 1, backward, next, at);
      }
      case Op.hole: {
        const text = this.options.holes?.[this.byte(pc + 2)] ?? "";
        const chars = this.points ? [...text].map((char) => char.codePointAt(0) ?? 0) : Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
        return this.literal(chars, this.byte(pc + 1) === 1, backward, pc + 3, at);
      }
      case Op.zero:
        this.store(this.byte(pc + 1), 0);
        return [pc + 2, at];
      case Op.loop: {
        const count = this.registers[this.byte(pc + 1)] ?? 0;
        const [mode, min, max, exit] = [this.byte(pc + 2), this.word(pc + 3), this.bound(pc + 5), this.word(pc + 7)];
        if (count >= max) return [exit, at];
        if (mode === LoopMode.final) this.stack.push({ kind: "bar", pc: count < min ? 0 : exit, at });
        if (count < min || mode === LoopMode.final) return [pc + 9, at];
        const lazy = mode === LoopMode.lazy;
        this.stack.push({ kind: "choice", pc: lazy ? pc + 9 : exit, at });
        return [lazy ? exit : pc + 9, at];
      }
      case Op.enter:
        this.store(this.byte(pc + 1), (this.registers[this.byte(pc + 1)] ?? 0) + 1);
        return [pc + 2, at];
      case Op.notEmpty: {
        const empty = this.registers[this.byte(pc + 1)] === at && (this.registers[this.byte(pc + 2)] ?? 0) > this.word(pc + 3);
        return empty ? undefined : [pc + 5, at];
      }
      case Op.moved:
        return this.registers[this.byte(pc + 1)] === at ? undefined : [pc + 2, at];
      case Op.bar:
        this.stack.push({ kind: "bar", pc: this.word(pc + 1), at });
        return [pc + 3, at];
      case Op.commit:
        this.dropTo("bar");
        return [this.word(pc + 1), at];
      case Op.again:
        this.dropTo("bar");
        this.stack.push({ kind: "bar", pc: pc + 3, at });
        return [this.word(pc + 1), at];
      case Op.giveBack: {
        const left = (this.registers[this.byte(pc + 1)] ?? 0) - this.word(pc + 2);
        if (left > 0) this.stack.push({ kind: "run", pc: pc + 6, at, step: -this.word(pc + 4), left, set: undefined });
        return [pc + 6, at];
      }
      default:
        throw new Error(`no instruction ${code} at ${pc}`);
    }
  }

  /** Drops the choices of a lookaround that has succeeded; the old values of its registers stay. */
  private leaveLook(): readonly [pc: number, at: number] | undefined {
    const bottom = this.stack.findLastIndex((entry) => entry.kind === "look");
    const look = this.stack[bottom];
    if (look?.kind !== "look") throw new Error("lookEnd outside a lookaround");
    if (!look.negated) {
      this.dropTo("look");
      return [look.to, look.at];
    }
    for (const entry of this.stack.splice(bottom).reverse()) if (entry.kind === "undo") this.registers[entry.register] = entry.value;
    return undefined;
  }

  private literal(expected: readonly number[], folded: boolean, backward: boolean, next: number, at: number): readonly [pc: number, at: number] | undefined {
    const start = backward ? at - expected.length : at;
    this.steps += expected.length;
    if (start < 0 || start + expected.length > this.chars.length) return undefined;
    const same = (a: number, b: number): boolean => a === b || (folded && this.options.equal(a, b));
    if (!expected.every((char, i) => same(char, this.char(start + i)))) return undefined;
    return [next, backward ? start : start + expected.length];
  }
}
