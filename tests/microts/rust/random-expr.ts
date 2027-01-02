import type { Expr, Type } from "../../../microts/compiler/backend/rust/ast.ts";
import {
  binary, block, cast, field, lit, match, arm, method, neg, not, pat, ref, deref, select, tuple, ty,
} from "../../../microts/compiler/backend/rust/build.ts";

// Random constant expressions with their values. The value is computed while the tree is
// built, so a missing pair of parentheses in the printed text changes what rustc computes.

export interface Valued<V> {
  readonly expr: Expr;
  readonly value: V;
}
export interface Sample {
  readonly ty: Type;
  readonly expr: Expr;
  readonly expected: Expr;
}

/** mulberry32: the same seed gives the same samples on every run. */
export function generator(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % bound;
  };
}

export function samples(seed: number, count: number, depth: number): Sample[] {
  const random = generator(seed);

  const int = (level: number): Valued<bigint> => {
    if (level === 0) {
      const value = random(8);
      return { expr: lit.i64(value), value: BigInt(value) };
    }
    const sub = (): Valued<bigint> => int(level - 1);
    switch (random(15)) {
      case 0: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "+", r.expr), value: l.value + r.value };
      }
      case 1: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "-", r.expr), value: l.value - r.value };
      }
      case 2: {
        const [l, r] = [sub(), sub()];
        const small = l.value % 100n;
        return { expr: binary(binary(l.expr, "%", lit.i64(100)), "*", r.expr), value: small * r.value };
      }
      case 3: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "/", binary(r.expr, "|", lit.i64(1))), value: l.value / (r.value | 1n) };
      }
      case 4: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "%", binary(r.expr, "|", lit.i64(1))), value: l.value % (r.value | 1n) };
      }
      case 5: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "&", r.expr), value: l.value & r.value };
      }
      case 6: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "|", r.expr), value: l.value | r.value };
      }
      case 7: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, "^", r.expr), value: l.value ^ r.value };
      }
      case 8: {
        const [l, r] = [sub(), sub()];
        return { expr: binary(l.expr, ">>", binary(r.expr, "&", lit.i64(3))), value: l.value >> (r.value & 3n) };
      }
      case 9: {
        const inner = sub();
        return { expr: neg(inner.expr), value: -inner.value };
      }
      case 10: {
        const inner = sub();
        return { expr: not(inner.expr), value: ~inner.value };
      }
      case 11: {
        const inner = bool(level - 1);
        return { expr: cast(inner.expr, ty.i64), value: inner.value ? 1n : 0n };
      }
      case 12: {
        const [cond, l, r] = [bool(level - 1), sub(), sub()];
        return { expr: select(cond.expr, l.expr, r.expr), value: cond.value ? l.value : r.value };
      }
      case 13: {
        const inner = sub();
        const magnitude = inner.value < 0n ? -inner.value : inner.value;
        return { expr: method(inner.expr, "abs"), value: magnitude };
      }
      default: {
        const inner = sub();
        return { expr: wrap(inner.expr), value: inner.value };
      }
    }
  };

  /** Forms that leave the value unchanged and surround it with other syntax. */
  const wrap = (expr: Expr): Expr => {
    switch (random(5)) {
      case 0:
        return field(tuple(expr), 0);
      case 1:
        return deref(ref(expr));
      case 2:
        return block([], expr);
      case 3:
        return match(expr, [arm(pat.bind("n"), { kind: "path", path: nPath })]);
      default:
        return cast(expr, ty.i64);
    }
  };

  const bool = (level: number): Valued<boolean> => {
    if (level === 0) {
      const value = random(2) === 1;
      return { expr: lit.bool(value), value };
    }
    switch (random(8)) {
      case 0: {
        const [l, r] = [bool(level - 1), bool(level - 1)];
        return { expr: binary(l.expr, "&&", r.expr), value: l.value && r.value };
      }
      case 1: {
        const [l, r] = [bool(level - 1), bool(level - 1)];
        return { expr: binary(l.expr, "||", r.expr), value: l.value || r.value };
      }
      case 2: {
        const inner = bool(level - 1);
        return { expr: not(inner.expr), value: !inner.value };
      }
      case 3: {
        const [l, r] = [bool(level - 1), bool(level - 1)];
        return { expr: binary(l.expr, "==", r.expr), value: l.value === r.value };
      }
      case 4: {
        const [l, r] = [bool(level - 1), bool(level - 1)];
        return { expr: binary(l.expr, "^", r.expr), value: l.value !== r.value };
      }
      case 5: {
        const [l, r] = [int(level - 1), int(level - 1)];
        return { expr: binary(l.expr, ">=", r.expr), value: l.value >= r.value };
      }
      default: {
        const [l, r] = [int(level - 1), int(level - 1)];
        return { expr: binary(l.expr, "<", r.expr), value: l.value < r.value };
      }
    }
  };

  return Array.from({ length: count }, (_, i): Sample => {
    if (i % 3 === 0) {
      const { expr, value } = bool(depth);
      return { ty: ty.bool, expr, expected: lit.bool(value) };
    }
    const { expr, value } = int(depth);
    return { ty: ty.i64, expr, expected: lit.i64(value) };
  });
}

const nPath = { qself: null, global: false, segments: [{ name: "n", args: null }] };
