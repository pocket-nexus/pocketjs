import { type AnyId, IndexVec, type SymId } from "./ids.ts";

export interface KeyOps<K> {
  /** Equal keys must have equal hashes. Build it with the helpers below. */
  hash(key: K): number;
  equals(a: K, b: K): boolean;
}

/**
 * Hash-consing table: structurally equal keys get the same id, so equality of interned
 * values is `===` on ids. Ids are issued in first-seen order and do not depend on hash
 * values. Interned keys must not be mutated.
 */
export class Interner<K, I extends AnyId> {
  private readonly keys = new IndexVec<I, K>();
  private readonly buckets = new Map<number, I[]>();

  constructor(private readonly ops: KeyOps<K>) {}

  get size(): number {
    return this.keys.length;
  }

  intern(key: K): I {
    const hash = this.ops.hash(key);
    const bucket = this.buckets.get(hash);
    const known = this.find(bucket, key);
    if (known !== undefined) return known;
    const id = this.keys.push(key);
    if (bucket === undefined) this.buckets.set(hash, [id]);
    else bucket.push(id);
    return id;
  }

  /** The id of an equal key that was interned before. */
  lookup(key: K): I | undefined {
    return this.find(this.buckets.get(this.ops.hash(key)), key);
  }

  has(id: I): boolean {
    return this.keys.has(id);
  }

  get(id: I): K {
    return this.keys.get(id);
  }

  entries(): IterableIterator<[I, K]> {
    return this.keys.entries();
  }

  private find(bucket: readonly I[] | undefined, key: K): I | undefined {
    return bucket?.find((id) => this.ops.equals(this.keys.get(id), key));
  }
}

/** Strings as ids, in first-seen order. */
export class StringInterner {
  private readonly strings = new IndexVec<SymId, string>();
  private readonly ids = new Map<string, SymId>();

  get size(): number {
    return this.strings.length;
  }

  intern(text: string): SymId {
    const known = this.ids.get(text);
    if (known !== undefined) return known;
    const id = this.strings.push(text);
    this.ids.set(text, id);
    return id;
  }

  lookup(text: string): SymId | undefined {
    return this.ids.get(text);
  }

  get(id: SymId): string {
    return this.strings.get(id);
  }
}

export const HASH_SEED = 0x9747b28c;

/**
 * Mixes one 32-bit integer into a hash (the MurmurHash3 body step). Order matters. A
 * value outside 32 bits is reduced modulo 2^32 and a fraction is dropped, which can
 * only add collisions.
 */
export function hashCombine(hash: number, value: number): number {
  const k = Math.imul(rotateLeft(Math.imul(value, 0xcc9e2d51), 15), 0x1b873593);
  return (Math.imul(rotateLeft(hash ^ k, 13), 5) + 0xe6546b64) >>> 0;
}

/** The length is part of the hash, so sequences that are combined in turn stay apart. */
export function hashInts(values: readonly number[], seed = HASH_SEED): number {
  let hash = hashCombine(seed, values.length);
  for (const value of values) hash = hashCombine(hash, value);
  return hash;
}

export function hashString(text: string, seed = HASH_SEED): number {
  let hash = hashCombine(seed, text.length);
  for (let i = 0; i < text.length; i++) hash = hashCombine(hash, text.charCodeAt(i));
  return hash;
}

function rotateLeft(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}
