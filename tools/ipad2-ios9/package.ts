// Deterministic .app and .ipa packager for armv7 iOS 9 iPad 2 executables.
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import {
  unsignedAppFiles,
  CODE_RESOURCES,
  checkIpaLayout,
  ICONS,
  LAUNCH_IMAGE,
  infoPlist,
  PROFILE_ID,
  appBundlePath,
  type AppIdentity,
} from "../../hosts/ipad2-ios9-dev/contract.ts";
import { checkExecutable, HOST_DYLIBS, DYLIB_LIBGCC, type ExecutableExpectations } from "./macho.ts";
import { verifySignature } from "./codesign.ts";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array, crc = 0): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const u32be = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
};

const u16le = (n: number) => {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n & 0xffff, true);
  return b;
};

const u32le = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
};

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

const ascii = (t: string) => new TextEncoder().encode(t);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const t = ascii(type);
  const body = concat([t, data]);
  return concat([u32be(data.length), body, u32be(crc32(body))]);
}

function solidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const rowLen = 1 + width * 4;
  const raw = new Uint8Array(rowLen * height);
  for (let y = 0; y < height; y++) {
    const base = y * rowLen;
    raw[base] = 0;
    for (let x = 0; x < width; x++) {
      const p = base + 1 + x * 4;
      raw[p] = rgba[0];
      raw[p + 1] = rgba[1];
      raw[p + 2] = rgba[2];
      raw[p + 3] = rgba[3];
    }
  }
  const ihdr = concat([u32be(width), u32be(height), new Uint8Array([8, 6, 0, 0, 0])]);
  const idat = new Uint8Array(deflateSync(raw, { level: 9 }));
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

export const iconPng = (px: number) => solidPng(px, px, [37, 99, 235, 255]);
export const launchImagePng = () => solidPng(LAUNCH_IMAGE.width, LAUNCH_IMAGE.height, [250, 250, 250, 255]);

export interface LinkDecisions {
  pie: boolean;
  entry: "LC_MAIN" | "csu-start";
  versionMin: string;
  sdk: string;
  libgccS: boolean;
}

export function expectations(d: LinkDecisions, signed: boolean): ExecutableExpectations {
  return {
    pie: d.pie,
    entry: d.entry,
    versionMin: d.versionMin,
    sdk: d.sdk,
    embedded: true,
    signed,
    allowedDylibs: d.libgccS ? [...HOST_DYLIBS, DYLIB_LIBGCC] : [...HOST_DYLIBS],
    requiredDylibs: [...HOST_DYLIBS],
  };
}

export interface PreparedApp {
  app: string;
  receipt: Record<string, unknown>;
}

export function prepareApp(opts: {
  executable: string;
  bundle: string;
  output: string;
  identity: AppIdentity;
  decisions: LinkDecisions;
  buildId: string;
  hostAbi: number;
}): PreparedApp {
  const exe = new Uint8Array(readFileSync(opts.executable));
  const errors = checkExecutable(exe, expectations(opts.decisions, true));
  if (errors.length) throw new Error(`invalid armv7 executable:\n- ${errors.join("\n- ")}`);
  if (!/^[0-9a-f]{32}$/.test(opts.buildId)) throw new Error("buildId must be 32 hex chars");
  const f = opts.identity;
  const files = new Map<string, Uint8Array>();
  files.set(f.executable, exe);
  files.set("Info.plist", ascii(infoPlist(f)));
  files.set("PkgInfo", ascii("APPL????"));
  for (const i of ICONS) files.set(i.file, iconPng(i.px));
  files.set(LAUNCH_IMAGE.file, launchImagePng());
  files.set("app.pkb", new Uint8Array(readFileSync(opts.bundle)));
  const receipt = {
    schema: 2,
    buildId: opts.buildId,
    bundleId: f.id,
    target: PROFILE_ID,
    hostAbi: opts.hostAbi,
    deploymentTarget: opts.decisions.versionMin,
    sdk: opts.decisions.sdk,
    files: Object.fromEntries(
      [...files]
        .filter(([n]) => n !== f.executable)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([n, d]) => [n, sha256(d)])
    ),
    executableBeforeBundleSign: sha256(exe),
    signature: "ad-hoc bundle signature via codesign",
    viewport: { logical: [1024, 768], physical: [1024, 768], rasterDensity: 1 },
  };
  files.set("build-receipt.json", ascii(JSON.stringify(receipt, null, 2) + "\n"));
  const root = appBundlePath(f);
  const paths = [...files.keys()].map((n) => `${root}/${n}`).sort();
  if (JSON.stringify(paths) !== JSON.stringify(unsignedAppFiles(f))) {
    throw new Error(".app file list differs from unsignedAppFiles");
  }
  const app = join(opts.output, `${f.executable}.app`);
  rmSync(app, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });
  for (const [n, d] of files) writeFileSync(join(app, n), d);
  try {
    chmodSync(join(app, f.executable), 0o755);
  } catch {
    /* ignore on filesystems without POSIX modes */
  }
  return { app, receipt };
}

export function readApp(app: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (rel: string) => {
    for (const n of readdirSync(join(app, rel)).sort()) {
      const r = rel ? `${rel}/${n}` : n;
      const st = lstatSync(join(app, r));
      if (st.isSymbolicLink()) throw new Error(`bundle contains symlink: ${r}`);
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) out.set(r, new Uint8Array(readFileSync(join(app, r))));
      else throw new Error(`unexpected non-regular entry in bundle: ${r}`);
    }
  };
  walk("");
  return out;
}

const isMachO = (d: Uint8Array) =>
  d.length >= 4 &&
  [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(
    new DataView(d.buffer, d.byteOffset, 4).getUint32(0, false)
  );

export function checkSignedApp(files: ReadonlyMap<string, Uint8Array>, f: AppIdentity, d: LinkDecisions): string[] {
  const e: string[] = [];
  const root = appBundlePath(f);
  e.push(...checkIpaLayout([...files.keys()].map((n) => `${root}/${n}`).sort(), f));
  const exe = files.get(f.executable);
  if (!exe) return [...e, `missing executable ${f.executable}`];
  for (const [n, data] of files) {
    if (n !== f.executable && isMachO(data)) e.push(`unexpected nested Mach-O ${n}`);
  }
  e.push(...checkExecutable(exe, expectations(d, true)));
  const info = files.get("Info.plist");
  if (!info) return [...e, "missing Info.plist"];
  if (new TextDecoder().decode(info) !== infoPlist(f)) e.push("Info.plist does not match contract");
  const cr = files.get(CODE_RESOURCES) ?? null;
  e.push(...verifySignature(exe, { identifier: f.id, bundle: { infoPlist: info, codeResources: cr } }));
  return e;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  mode: number;
}

export function buildZip(entries: readonly ZipEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBytes = ascii(entry.name);
    const crc = entry.data.length ? crc32(entry.data) : 0;
    const len = entry.data.length;
    const local = concat([
      u32le(0x04034b50),
      u16le(20),
      u16le(0),
      u16le(0),
      u16le(0),
      u16le(0x5421),
      u32le(crc),
      u32le(len),
      u32le(len),
      u16le(nameBytes.length),
      u16le(0),
      nameBytes,
      entry.data,
    ]);
    locals.push(local);
    centrals.push(
      concat([
        u32le(0x02014b50),
        u16le(0x031e),
        u16le(20),
        u16le(0),
        u16le(0),
        u16le(0),
        u16le(0x5421),
        u32le(crc),
        u32le(len),
        u32le(len),
        u16le(nameBytes.length),
        u16le(0),
        u16le(0),
        u16le(0),
        u16le(0),
        u32le((entry.mode & 0xffff) << 16),
        u32le(offset),
        nameBytes,
      ])
    );
    offset += local.length;
  }

  const centralBlock = concat(centrals);
  const eocd = concat([
    u32le(0x06054b50),
    u16le(0),
    u16le(0),
    u16le(sorted.length),
    u16le(sorted.length),
    u32le(centralBlock.length),
    u32le(offset),
    u16le(0),
  ]);
  return concat([...locals, centralBlock, eocd]);
}

export interface PackagedIpa {
  ipa: string;
  ipaSha256: string;
  executableSha256: string;
  codeResourcesSha256: string;
  entries: string[];
}

export function packIpa(opts: {
  app: string;
  output: string;
  identity: AppIdentity;
  decisions: LinkDecisions;
}): PackagedIpa {
  const f = opts.identity;
  const files = readApp(opts.app);
  const errors = checkSignedApp(files, f, opts.decisions);
  if (errors.length) throw new Error(`.app is not a valid signed bundle:\n- ${errors.join("\n- ")}`);
  const root = appBundlePath(f);
  const dirs = new Set<string>(["Payload/", `${root}/`]);
  for (const n of files.keys()) {
    const parts = n.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(`${root}/${parts.slice(0, i).join("/")}/`);
  }
  const entries: ZipEntry[] = [
    ...[...dirs].map((name) => ({ name, data: new Uint8Array(), mode: 0o040755 })),
    ...[...files].map(([n, data]) => ({
      name: `${root}/${n}`,
      data,
      mode: n === f.executable ? 0o100755 : 0o100644,
    })),
  ];
  const bytes = buildZip(entries);
  mkdirSync(opts.output, { recursive: true });
  const ipa = join(opts.output, `${f.executable}.ipa`);
  writeFileSync(ipa, bytes);
  return {
    ipa,
    ipaSha256: sha256(bytes),
    executableSha256: sha256(files.get(f.executable)!),
    codeResourcesSha256: sha256(files.get(CODE_RESOURCES)!),
    entries: entries.map((e) => e.name).sort(),
  };
}
