// Minimal 32-bit little-endian Mach-O reader and contract validator for armv7 executables.

export const MH_MAGIC = 0xfeedface;
export const CPU_TYPE_ARM = 12;
export const CPU_SUBTYPE_ARM_V7 = 9;
export const MH_EXECUTE = 2;
export const MH_NOUNDEFS = 0x1;
export const MH_DYLDLINK = 0x4;
export const MH_TWOLEVEL = 0x80;
export const MH_PIE = 0x200000;

export const LC = {
  SEGMENT: 0x1,
  SYMTAB: 0x2,
  UNIXTHREAD: 0x5,
  DYSYMTAB: 0xb,
  LOAD_DYLIB: 0xc,
  LOAD_DYLINKER: 0xe,
  UUID: 0x1b,
  CODE_SIGNATURE: 0x1d,
  ENCRYPTION_INFO: 0x21,
  DYLD_INFO_ONLY: 0x80000022,
  VERSION_MIN_IPHONEOS: 0x25,
  FUNCTION_STARTS: 0x26,
  DATA_IN_CODE: 0x29,
  SOURCE_VERSION: 0x2a,
  MAIN: 0x80000028,
  BUILD_VERSION: 0x32,
} as const;

export const LC_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(LC).map(([k, v]) => [v as number, `LC_${k}`])
);

export const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;

export interface MachO {
  cputype: number;
  cpusubtype: number;
  filetype: number;
  flags: number;
  commands: number[];
  dylibs: string[];
  sections: string[];
  versionMin: { version: string; sdk: string } | null;
  entryMain: boolean;
  unixThread: boolean;
  signed: boolean;
  signatureData: { dataoff: number; datasize: number; validMagic: boolean; lastCommand: boolean } | null;
  uuid: boolean;
  sizeofcmds: number;
  segments: { name: string; fileoff: number; filesize: number }[];
}

const cstr = (b: Uint8Array, start: number, end: number) => {
  let fin = start;
  while (fin < end && b[fin] !== 0) fin++;
  return new TextDecoder().decode(b.subarray(start, fin));
};

export const formatVersion = (v: number) => {
  const p = [(v >>> 16) & 0xffff, (v >>> 8) & 0xff, v & 0xff];
  return p[2] ? p.join(".") : `${p[0]}.${p[1]}`;
};

export function readMachO(bytes: Uint8Array): MachO {
  if (bytes.length < 28) throw new Error(`not Mach-O: ${bytes.length} bytes`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  if (dv.getUint32(0, false) === 0xcafebabe) throw new Error("universal (fat) Mach-O; thin armv7 expected");
  if (magic === 0xfeedfacf) throw new Error("64-bit Mach-O; 32-bit armv7 expected");
  if (magic !== MH_MAGIC) throw new Error(`not 32-bit Mach-O (magic 0x${magic.toString(16)})`);
  const cputype = dv.getInt32(4, true);
  const cpusubtype = dv.getInt32(8, true) & 0x00ffffff;
  const filetype = dv.getUint32(12, true);
  const ncmds = dv.getUint32(16, true);
  const sizeofcmds = dv.getUint32(20, true);
  const flags = dv.getUint32(24, true);
  if (28 + sizeofcmds > bytes.length) throw new Error("load commands exceed file length");
  const r: MachO = {
    cputype,
    cpusubtype,
    filetype,
    flags,
    commands: [],
    dylibs: [],
    sections: [],
    versionMin: null,
    entryMain: false,
    unixThread: false,
    signed: false,
    signatureData: null,
    uuid: false,
    sizeofcmds,
    segments: [],
  };
  let off = 28;
  for (let i = 0; i < ncmds; i++) {
    if (off + 8 > 28 + sizeofcmds) throw new Error(`load command ${i} past sizeofcmds`);
    const cmd = dv.getUint32(off, true);
    const size = dv.getUint32(off + 4, true);
    if (size < 8 || off + size > 28 + sizeofcmds) throw new Error(`load command ${i} invalid cmdsize ${size}`);
    r.commands.push(cmd);
    if (cmd === LC.LOAD_DYLIB) r.dylibs.push(cstr(bytes, off + dv.getUint32(off + 8, true), off + size));
    else if (cmd === LC.SEGMENT) {
      const seg = cstr(bytes, off + 8, off + 24);
      r.segments.push({ name: seg, fileoff: dv.getUint32(off + 32, true), filesize: dv.getUint32(off + 36, true) });
      const nsects = dv.getUint32(off + 48, true);
      for (let s = 0; s < nsects; s++) {
        const so = off + 56 + s * 68;
        if (so + 68 > off + size) throw new Error(`segment ${seg}: section ${s} out of bounds`);
        r.sections.push(`${seg},${cstr(bytes, so, so + 16)}`);
      }
    } else if (cmd === LC.VERSION_MIN_IPHONEOS) {
      r.versionMin = { version: formatVersion(dv.getUint32(off + 8, true)), sdk: formatVersion(dv.getUint32(off + 12, true)) };
    } else if (cmd === LC.MAIN) r.entryMain = true;
    else if (cmd === LC.UNIXTHREAD) r.unixThread = true;
    else if (cmd === LC.CODE_SIGNATURE) {
      r.signed = true;
      const dataoff = dv.getUint32(off + 8, true);
      const datasize = dv.getUint32(off + 12, true);
      const validMagic =
        datasize >= 12 && dataoff + datasize <= bytes.length && dv.getUint32(dataoff, false) === CSMAGIC_EMBEDDED_SIGNATURE;
      r.signatureData = { dataoff, datasize, validMagic, lastCommand: i === ncmds - 1 };
    } else if (cmd === LC.UUID) r.uuid = true;
    off += size;
  }
  return r;
}

export interface ExecutableExpectations {
  pie: boolean;
  entry: "LC_MAIN" | "csu-start";
  versionMin: string;
  sdk: string;
  embedded: boolean;
  signed: boolean;
  allowedDylibs: readonly string[];
  requiredDylibs: readonly string[];
}

export const HOST_DYLIBS = [
  "/System/Library/Frameworks/UIKit.framework/UIKit",
  "/System/Library/Frameworks/Foundation.framework/Foundation",
  "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
  "/System/Library/Frameworks/OpenGLES.framework/OpenGLES",
  "/usr/lib/libobjc.A.dylib",
  "/usr/lib/libSystem.B.dylib",
] as const;
export const DYLIB_LIBGCC = "/usr/lib/libgcc_s.1.dylib";

export function checkExecutable(bytes: Uint8Array, x: ExecutableExpectations): string[] {
  let m: MachO;
  try {
    m = readMachO(bytes);
  } catch (err) {
    return [(err as Error).message];
  }
  const e: string[] = [];
  if (m.cputype !== CPU_TYPE_ARM || m.cpusubtype !== CPU_SUBTYPE_ARM_V7) {
    e.push(`CPU ${m.cputype}/${m.cpusubtype}; expected ARM/V7 (12/9)`);
  }
  if (m.filetype !== MH_EXECUTE) e.push(`filetype ${m.filetype}; expected MH_EXECUTE`);
  if (!(m.flags & MH_DYLDLINK)) e.push("missing MH_DYLDLINK");
  if (!(m.flags & MH_TWOLEVEL)) e.push("missing MH_TWOLEVEL");
  if (!(m.flags & MH_NOUNDEFS)) e.push("missing MH_NOUNDEFS");
  if (Boolean(m.flags & MH_PIE) !== x.pie) e.push(x.pie ? "missing MH_PIE" : "unexpected MH_PIE");
  if (x.entry === "LC_MAIN") {
    if (!m.entryMain) e.push("missing LC_MAIN");
    if (m.unixThread) e.push("unexpected LC_UNIXTHREAD with LC_MAIN");
  } else {
    if (!m.unixThread) e.push("missing LC_UNIXTHREAD");
    if (m.entryMain) e.push("unexpected LC_MAIN with csu-start");
  }
  if (!m.versionMin) e.push("missing LC_VERSION_MIN_IPHONEOS");
  else {
    if (m.versionMin.version !== x.versionMin) e.push(`LC_VERSION_MIN_IPHONEOS version ${m.versionMin.version}; expected ${x.versionMin}`);
    if (m.versionMin.sdk !== x.sdk) e.push(`LC_VERSION_MIN_IPHONEOS sdk ${m.versionMin.sdk}; expected ${x.sdk}`);
  }
  if (x.embedded) {
    for (const s of ["__DATA,__pocket_js", "__DATA,__pocket_pak"]) {
      if (!m.sections.includes(s)) e.push(`missing section ${s}`);
    }
  }
  if (x.signed) {
    if (!m.signed || !m.signatureData) e.push("missing LC_CODE_SIGNATURE");
    else {
      if (!m.signatureData.validMagic) e.push("LC_CODE_SIGNATURE lacks SuperBlob magic 0xfade0cc0");
      if (!m.signatureData.lastCommand) e.push("LC_CODE_SIGNATURE is not the last load command");
    }
  } else if (m.signed) {
    e.push("unexpected LC_CODE_SIGNATURE in unsigned binary");
  }
  for (const d of x.requiredDylibs) if (!m.dylibs.includes(d)) e.push(`missing required dylib ${d}`);
  for (const d of m.dylibs) if (!x.allowedDylibs.includes(d)) e.push(`disallowed dylib ${d}`);
  return e;
}

export function checkOtoolL(otool: string, x: { versionMin: string; sdk: string; entry: "LC_MAIN" | "csu-start"; signed: boolean }): string[] {
  const e: string[] = [];
  if (!/cmd LC_VERSION_MIN_IPHONEOS\s+cmdsize 16\s+version (\S+)\s+sdk (\S+)/.test(otool)) {
    e.push("otool -l missing LC_VERSION_MIN_IPHONEOS");
  } else {
    const m = /cmd LC_VERSION_MIN_IPHONEOS\s+cmdsize 16\s+version (\S+)\s+sdk (\S+)/.exec(otool)!;
    if (m[1] !== x.versionMin) e.push(`otool versionMin ${m[1]}; expected ${x.versionMin}`);
    if (m[2] !== x.sdk) e.push(`otool sdk ${m[2]}; expected ${x.sdk}`);
  }
  if (x.entry === "LC_MAIN" && !/cmd LC_MAIN\b/.test(otool)) e.push("otool -l missing LC_MAIN");
  const hasSig = /cmd LC_CODE_SIGNATURE\b/.test(otool);
  if (x.signed && !hasSig) e.push("otool -l missing LC_CODE_SIGNATURE");
  if (!x.signed && hasSig) e.push("otool -l reports unexpected LC_CODE_SIGNATURE");
  return e;
}

export function checkCodesignDv(output: string, x: { versionMin: string; sdk: string }): string[] {
  const e: string[] = [];
  if (!/Format=Mach-O thin \(armv7\)/.test(output)) e.push("codesign -d: expected Format=Mach-O thin (armv7)");
  if (!/Signature=adhoc/.test(output)) e.push("codesign -d: expected Signature=adhoc");
  if (!new RegExp(`VersionMin=${x.versionMin.replace(".", "\\.")}\\b`).test(output)) e.push(`codesign -d: expected VersionMin=${x.versionMin}`);
  if (!new RegExp(`VersionSDK=${x.sdk.replace(".", "\\.")}\\b`).test(output)) e.push(`codesign -d: expected VersionSDK=${x.sdk}`);
  return e;
}

export function compareBeforeAndAfterSigning(unsigned: Uint8Array, signed: Uint8Array): string[] {
  const a = readMachO(unsigned);
  const b = readMachO(signed);
  const e: string[] = [];
  if (a.signed) e.push("unsigned binary already had LC_CODE_SIGNATURE");
  if (!b.signed) e.push("signed binary lacks LC_CODE_SIGNATURE");
  if (b.commands.length !== a.commands.length + 1) e.push("signing changed more than one load command");
  if (a.dylibs.join("\n") !== b.dylibs.join("\n")) e.push("signing altered dylibs");
  if (a.sections.join("\n") !== b.sections.join("\n")) e.push("signing altered sections");
  return e;
}
