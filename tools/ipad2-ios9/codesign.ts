// Apple ad-hoc code signature parser and bundle verifier for armv7 Mach-O + Info.plist + CodeResources.
import { createHash } from "node:crypto";
import { readMachO } from "./macho.ts";

export const CSMAGIC = { SUPERBLOB: 0xfade0cc0, CODEDIRECTORY: 0xfade0c02, REQUIREMENTS: 0xfade0c01 } as const;
export const CSSLOT = { CODEDIRECTORY: 0, INFOSLOT: 1, REQUIREMENTS: 2, RESOURCEDIR: 3 } as const;
const CS_ADHOC = 0x2;
const ALGORITHMS: Record<number, { name: string; size: number; truncate?: number }> = {
  1: { name: "sha1", size: 20 },
  2: { name: "sha256", size: 32 },
  3: { name: "sha256", size: 20, truncate: 20 },
  4: { name: "sha384", size: 48 },
};

export interface CodeDirectory {
  slotType: number;
  version: number;
  flags: number;
  identifier: string;
  hashType: number;
  hashSize: number;
  pageSize: number;
  codeLimit: number;
  nSpecialSlots: number;
  nCodeSlots: number;
  special(n: number): Uint8Array | null;
  code(i: number): Uint8Array;
}

export interface EmbeddedSignature {
  dataoff: number;
  datasize: number;
  directories: CodeDirectory[];
  requirements: Uint8Array | null;
}

export function hashWith(type: number, data: Uint8Array): Uint8Array {
  const alg = ALGORITHMS[type];
  if (!alg) throw new Error(`unknown hashType ${type}`);
  const h = new Uint8Array(createHash(alg.name).update(data).digest());
  return alg.truncate ? h.subarray(0, alg.truncate) : h;
}

const cstr = (b: Uint8Array, start: number) => {
  let f = start;
  while (f < b.length && b[f] !== 0) f++;
  return new TextDecoder().decode(b.subarray(start, f));
};
const equalBytes = (a: Uint8Array | null, b: Uint8Array | null) =>
  !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
const allZero = (a: Uint8Array) => a.every((x) => x === 0);

export function readSignature(bytes: Uint8Array): EmbeddedSignature {
  const m = readMachO(bytes);
  if (!m.signatureData) throw new Error("missing LC_CODE_SIGNATURE");
  const { dataoff, datasize } = m.signatureData;
  if (dataoff + datasize > bytes.length || datasize < 12) throw new Error("LC_CODE_SIGNATURE out of bounds");
  const sb = bytes.subarray(dataoff, dataoff + datasize);
  const dv = new DataView(sb.buffer, sb.byteOffset, sb.byteLength);
  if (dv.getUint32(0, false) !== CSMAGIC.SUPERBLOB) throw new Error("signature missing SuperBlob 0xfade0cc0");
  const len = dv.getUint32(4, false);
  const count = dv.getUint32(8, false);
  if (len > datasize || 12 + count * 8 > len) throw new Error("SuperBlob invalid length or index");
  const directories: CodeDirectory[] = [];
  let requirements: Uint8Array | null = null;
  for (let i = 0; i < count; i++) {
    const type = dv.getUint32(12 + i * 8, false);
    const off = dv.getUint32(16 + i * 8, false);
    if (off + 8 > len) throw new Error(`blob ${i} outside SuperBlob`);
    const magic = dv.getUint32(off, false);
    const blen = dv.getUint32(off + 4, false);
    if (off + blen > len) throw new Error(`blob ${i} exceeds SuperBlob`);
    const blob = sb.subarray(off, off + blen);
    if (type === CSSLOT.REQUIREMENTS) {
      if (magic !== CSMAGIC.REQUIREMENTS) throw new Error("requirements slot missing magic 0xfade0c01");
      requirements = blob;
    } else if (type === CSSLOT.CODEDIRECTORY || (type >= 0x1000 && type < 0x1005)) {
      if (magic !== CSMAGIC.CODEDIRECTORY) throw new Error(`blob ${type} is not a CodeDirectory`);
      directories.push(parseDirectory(type, blob));
    }
  }
  if (!directories.length) throw new Error("signature has no CodeDirectory");
  return { dataoff, datasize, directories, requirements };
}

function parseDirectory(slotType: number, b: Uint8Array): CodeDirectory {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 44) throw new Error("CodeDirectory too short");
  const version = dv.getUint32(8, false);
  const flags = dv.getUint32(12, false);
  const hashOffset = dv.getUint32(16, false);
  const identOffset = dv.getUint32(20, false);
  const nSpecialSlots = dv.getUint32(24, false);
  const nCodeSlots = dv.getUint32(28, false);
  const codeLimit = dv.getUint32(32, false);
  const hashSize = b[36]!;
  const hashType = b[37]!;
  const pageSize = b[39]! ? 1 << b[39]! : 0;
  if (!ALGORITHMS[hashType] || ALGORITHMS[hashType]!.size !== hashSize) {
    throw new Error(`CodeDirectory inconsistent hashType ${hashType} and hashSize ${hashSize}`);
  }
  if (hashOffset < nSpecialSlots * hashSize || hashOffset + nCodeSlots * hashSize > b.length) {
    throw new Error("CodeDirectory hashes out of bounds");
  }
  if (identOffset >= b.length) throw new Error("CodeDirectory identifier out of bounds");
  return {
    slotType,
    version,
    flags,
    identifier: cstr(b, identOffset),
    hashType,
    hashSize,
    pageSize,
    codeLimit,
    nSpecialSlots,
    nCodeSlots,
    special: (n) => (n < 1 || n > nSpecialSlots ? null : b.subarray(hashOffset - n * hashSize, hashOffset - (n - 1) * hashSize)),
    code: (i) => b.subarray(hashOffset + i * hashSize, hashOffset + (i + 1) * hashSize),
  };
}

export function verifySignature(
  bytes: Uint8Array,
  opts: { identifier?: string; bundle?: { infoPlist: Uint8Array; codeResources: Uint8Array | null } }
): string[] {
  let sig: EmbeddedSignature;
  try {
    sig = readSignature(bytes);
  } catch (err) {
    return [(err as Error).message];
  }
  const e: string[] = [];
  for (const cd of sig.directories) {
    const label = `CodeDirectory 0x${cd.slotType.toString(16)}`;
    if (!(cd.flags & CS_ADHOC)) e.push(`${label}: not ad-hoc`);
    if (opts.identifier !== undefined && cd.identifier !== opts.identifier) {
      e.push(`${label}: identifier ${cd.identifier}; expected ${opts.identifier}`);
    }
    if (cd.codeLimit !== sig.dataoff) e.push(`${label}: codeLimit ${cd.codeLimit} != dataoff ${sig.dataoff}`);
    if (!cd.pageSize) e.push(`${label}: unexpected pageSize 0`);
    else {
      const pages = Math.ceil(cd.codeLimit / cd.pageSize);
      if (pages !== cd.nCodeSlots) e.push(`${label}: ${cd.nCodeSlots} slots for ${pages} pages`);
      let bad = 0;
      for (let i = 0; i < Math.min(pages, cd.nCodeSlots); i++) {
        const slice = bytes.subarray(i * cd.pageSize, Math.min((i + 1) * cd.pageSize, cd.codeLimit));
        if (!equalBytes(cd.code(i), hashWith(cd.hashType, slice))) bad++;
      }
      if (bad) e.push(`${label}: ${bad} code page hashes mismatch`);
    }
    if (sig.requirements && !equalBytes(cd.special(CSSLOT.REQUIREMENTS), hashWith(cd.hashType, sig.requirements))) {
      e.push(`${label}: requirements slot mismatch`);
    }
    if (opts.bundle) {
      const info = cd.special(CSSLOT.INFOSLOT);
      if (!info || allZero(info)) e.push(`${label}: Info.plist not bound (slot 1 empty)`);
      else if (!equalBytes(info, hashWith(cd.hashType, opts.bundle.infoPlist))) {
        e.push(`${label}: Info.plist slot 1 hash mismatch`);
      }
      const res = cd.special(CSSLOT.RESOURCEDIR);
      if (!opts.bundle.codeResources) e.push("missing _CodeSignature/CodeResources");
      else if (!res || allZero(res)) e.push(`${label}: CodeResources not bound (slot 3 empty)`);
      else if (!equalBytes(res, hashWith(cd.hashType, opts.bundle.codeResources))) {
        e.push(`${label}: CodeResources slot 3 hash mismatch`);
      }
    }
  }
  return e;
}

export function checkCodesignDvBundle(output: string, opts: { identifier: string }): string[] {
  const e: string[] = [];
  if (!/Format=app bundle with Mach-O thin \(armv7\)/.test(output)) {
    e.push("codesign -d bundle: expected Format=app bundle with Mach-O thin (armv7)");
  }
  if (!output.includes(`Identifier=${opts.identifier}`)) {
    e.push(`codesign -d bundle: expected Identifier=${opts.identifier}`);
  }
  if (!/Sealed Resources version=2/.test(output)) e.push("codesign -d bundle: expected Sealed Resources version=2");
  return e;
}
