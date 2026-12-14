// tools/diorama/pack.ts — check a baked diorama kit and write its build files.
//
//   bun tools/diorama/pack.ts <app>/kit/kit.json [--app <dir>] [--ts <file>] [--quantize]
//
// Reads the kit manifest (format pocket-diorama-kit/1, README.md), checks
// every image (8-bit PNG, power-of-two sides up to TEX_MAX_DIM, the canvas
// size the manifest names, opaque when psm 0), then writes:
//   - <app>/images.json: one { psm } entry per kit image, merged into the
//     entries already there (other images and fields are kept);
//   - the manifest again, normalised (key order, sizes);
//   - a TypeScript module of `export const` values (image names, canvas
//     sizes, anchors, frame lists, light direction, camera matrix) inside the
//     MicroTS model subset.
// Image paths in the manifest are relative to the app directory, the names
// the app's source and images.json use. `--app` defaults to the parent of the
// manifest's directory; `--ts` to kit.ts next to the manifest.
// `--quantize` reduces each psm 5 image with more than 256 RGBA colours to
// 256 with the median cut of tools/median-cut.ts, in place, so the PSM_T8
// encoding of the build is exact and the PNG shows the device's colours.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { PSM, TEX_MAX_DIM } from "../../contracts/spec/spec.ts";
import { medianCut, type Colour } from "../median-cut.ts";
import { decodePNG, encodePNG } from "../png.ts";

const FORMAT = "pocket-diorama-kit/1";
const ROLES = ["base", "over", "shadow", "frames", "lut", "overlay", "particle"] as const;
const PSMS: Record<number, string> = {
  [PSM.PSM_5650]: "RGB565, opaque",
  [PSM.PSM_4444]: "RGBA4444",
  [PSM.PSM_8888]: "RGBA8888",
  [PSM.PSM_T8]: "8-bit palette",
};

interface Piece {
  image: string;
  size: [number, number];
  anchor: [number, number];
  role: (typeof ROLES)[number];
  frames?: string[];
  /** Camera depth (clip w) of each size level of a projected frame set, in
   *  the order the frames are grouped. */
  depth?: number[];
  psm?: number;
  encoding?: string;
}

interface Kit {
  format: string;
  unit: string;
  light: { direction: [number, number, number] } & Record<string, unknown>;
  camera: string;
  pieces: Record<string, Piece>;
}

function fail(message: string): never {
  console.error(`pack: ${message}`);
  process.exit(1);
}

function parseArgs(argv: string[]) {
  const out = { kit: "", app: "", ts: "", quantize: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--app") out.app = argv[++i] ?? "";
    else if (a === "--ts") out.ts = argv[++i] ?? "";
    else if (a === "--quantize") out.quantize = true;
    else if (a.startsWith("-")) fail(`unknown option ${a}`);
    else if (!out.kit) out.kit = a;
    else fail(`unexpected argument ${a}`);
  }
  if (!out.kit) fail("usage: bun tools/diorama/pack.ts <kit.json> [--app <dir>] [--ts <file>] [--quantize]");
  out.kit = resolve(out.kit);
  out.app = resolve(out.app || dirname(dirname(out.kit)));
  out.ts = resolve(out.ts || join(dirname(out.kit), "kit.ts"));
  return out;
}

const pow2 = (n: number) => n > 0 && (n & (n - 1)) === 0;

/** Reduce RGBA pixels to at most 256 colours. Alpha values stay exact
 *  (rounded to multiples of 4 when an image has more than 128 of them);
 *  palette entries are shared out between the alpha values by pixel count
 *  and each alpha value's colours are cut with medianCut. Returns null when
 *  the image already has at most 256 colours. */
export function quantize(rgba: Uint8Array): Uint8Array | null {
  const distinct = new Set<number>();
  for (let i = 0; i < rgba.length; i += 4) {
    distinct.add(rgba[i + 3] === 0 ? 0 : ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3]) >>> 0);
    if (distinct.size > 256) break;
  }
  if (distinct.size <= 256) return null;
  const alphas = new Set<number>();
  for (let i = 3; i < rgba.length; i += 4) alphas.add(rgba[i]);
  const snap = alphas.size > 128 ? (a: number) => (a === 0 ? 0 : Math.min(255, Math.max(4, Math.round(a / 4) * 4))) : (a: number) => a;
  const groups = new Map<number, Map<number, Colour>>();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = snap(rgba[i + 3]);
    if (a === 0) continue;
    const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
    let group = groups.get(a);
    if (!group) groups.set(a, (group = new Map()));
    const c = group.get(key);
    if (c) c.count++;
    else group.set(key, { r: rgba[i], g: rgba[i + 1], b: rgba[i + 2], count: 1 });
  }
  const budget = 255 - groups.size; // one entry for transparent, one per alpha value
  if (budget < 0) fail("quantize: more than 255 alpha values after rounding");
  const weight = new Map<number, number>();
  let total = 0;
  for (const [a, g] of groups) {
    const w = g.size > 1 ? Math.sqrt([...g.values()].reduce((s, c) => s + c.count, 0)) : 0;
    weight.set(a, w);
    total += w;
  }
  const palettes = new Map<number, Colour[]>();
  for (const [a, g] of groups) {
    const extra = total > 0 ? Math.floor((budget * weight.get(a)!) / total) : 0;
    const boxes = medianCut([...g.values()], 1 + extra);
    palettes.set(a, boxes.map(box => {
      const n = box.reduce((s, c) => s + c.count, 0);
      return {
        r: Math.round(box.reduce((s, c) => s + c.r * c.count, 0) / n),
        g: Math.round(box.reduce((s, c) => s + c.g * c.count, 0) / n),
        b: Math.round(box.reduce((s, c) => s + c.b * c.count, 0) / n),
        count: n,
      };
    }));
  }
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = snap(rgba[i + 3]);
    if (a === 0) continue;
    let best = palettes.get(a)![0], distance = Infinity;
    for (const p of palettes.get(a)!) {
      const d = (p.r - rgba[i]) ** 2 + (p.g - rgba[i + 1]) ** 2 + (p.b - rgba[i + 2]) ** 2;
      if (d < distance) { distance = d; best = p; }
    }
    out[i] = best.r; out[i + 1] = best.g; out[i + 2] = best.b; out[i + 3] = a;
  }
  return out;
}

function constName(piece: string, field: string): string {
  return `${piece.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}_${field}`;
}

function numbers(values: number[]): { type: string; text: string } {
  const integral = values.every(Number.isInteger);
  return { type: integral ? "i32" : "f64", text: values.map(v => (integral ? String(v) : String(Number(v.toFixed(6))))).join(", ") };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(args.kit)) fail(`no manifest at ${args.kit}`);
  const kit = JSON.parse(readFileSync(args.kit, "utf8")) as Kit;
  if (kit.format !== FORMAT) fail(`${args.kit}: format is ${kit.format}, expected ${FORMAT}`);
  // "px" for kits drawn 1:1 from a top-down camera; "m" (or another length)
  // for kits seen through a perspective camera in world units.
  if (typeof kit.unit !== "string" || kit.unit.length === 0) fail(`${args.kit}: unit must name a length ("px", "m")`);
  const dir = kit.light?.direction;
  if (!Array.isArray(dir) || dir.length !== 3) fail("light.direction must be [x, y, z]");

  const imagesJson = join(args.app, "images.json");
  const images: Record<string, Record<string, unknown>> = existsSync(imagesJson) ? JSON.parse(readFileSync(imagesJson, "utf8")) : {};
  const rows: string[][] = [];
  let bytes = 0;
  const pieces: Record<string, Piece> = {};

  for (const [name, p] of Object.entries(kit.pieces)) {
    if (!ROLES.includes(p.role)) fail(`${name}: role ${p.role} is not one of ${ROLES.join(", ")}`);
    const psm = p.psm ?? PSM.PSM_8888;
    if (!(psm in PSMS)) fail(`${name}: psm ${psm} is not one of ${Object.keys(PSMS).join(", ")}`);
    if (p.role === "frames" && !(p.frames && p.frames.length > 0)) fail(`${name}: role "frames" needs a frames list`);
    const files = p.frames && p.frames.length > 0 ? p.frames : [p.image];
    if (!files.includes(p.image)) fail(`${name}: image ${p.image} is not in its frames`);
    let size: [number, number] | undefined;
    for (const file of files) {
      const path = join(args.app, file);
      if (!existsSync(path)) fail(`${name}: missing ${path}`);
      let png = decodePNG(new Uint8Array(readFileSync(path)));
      const { w, h } = png;
      if (!pow2(w) || !pow2(h) || w > TEX_MAX_DIM || h > TEX_MAX_DIM) fail(`${file}: ${w}x${h}; sides must be powers of two up to ${TEX_MAX_DIM}`);
      if (size && (size[0] !== w || size[1] !== h)) fail(`${name}: frame ${file} is ${w}x${h}, the first frame ${size[0]}x${size[1]}`);
      size = [w, h];
      if (psm === PSM.PSM_5650) {
        for (let i = 3; i < png.rgba.length; i += 4) if (png.rgba[i] !== 255) fail(`${file}: psm 0 (RGB565) needs an opaque image`);
      }
      if (psm === PSM.PSM_T8 && args.quantize) {
        const reduced = quantize(png.rgba);
        if (reduced) {
          writeFileSync(path, encodePNG(reduced, w, h));
          png = { rgba: reduced, w, h };
          console.log(`  quantized ${file} to 256 colours`);
        }
      }
      images[file] = { ...(images[file] ?? {}), psm };
      const n = statSync(path).size;
      bytes += n;
      rows.push([file, `${w}x${h}`, String(psm), String(n)]);
    }
    if (p.size && (p.size[0] !== size![0] || p.size[1] !== size![1])) fail(`${name}: manifest size ${p.size.join("x")}, image ${size!.join("x")}`);
    const anchor = p.anchor ?? [0, 0];
    const entry: Piece = { image: p.image, size: size!, anchor, role: p.role };
    if (p.frames) entry.frames = p.frames;
    entry.psm = psm;
    if (p.encoding) entry.encoding = p.encoding;
    if (p.depth) {
      if (!p.depth.every(d => typeof d === "number" && d > 0)) fail(`${name}: depth must list positive camera depths`);
      if (files.length % p.depth.length !== 0) fail(`${name}: ${files.length} frames do not split into ${p.depth.length} depth levels`);
      entry.depth = p.depth;
    }
    pieces[name] = entry;
  }

  const sortedImages = Object.fromEntries(Object.entries(images).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(imagesJson, JSON.stringify(sortedImages, null, 2) + "\n");
  const manifest = { format: FORMAT, unit: kit.unit, light: kit.light, camera: kit.camera, pieces };
  writeFileSync(args.kit, JSON.stringify(manifest, null, 2) + "\n");

  // The TypeScript constants.
  let camera: { projection: string; viewport: number[]; screenFromWorld: number[]; viewProjection?: number[] } | undefined;
  if (kit.camera) {
    const cameraPath = join(args.app, kit.camera);
    if (!existsSync(cameraPath)) fail(`camera ${cameraPath} is missing`);
    camera = JSON.parse(readFileSync(cameraPath, "utf8"));
  }
  const used = new Set<string>(["f64"]);
  const lines: string[] = [];
  const emit = (name: string, type: string, value: string) => lines.push(`export const ${name}: ${type} = ${value};`);
  const length = Math.hypot(dir[0], dir[1], dir[2]);
  emit("KIT_LIGHT_DIRECTION", "f64[]", `[${dir.map(v => Number((v / length).toFixed(6))).join(", ")}]`);
  if (camera) {
    emit("KIT_CAMERA_PROJECTION", "string", JSON.stringify(camera.projection));
    emit("KIT_CAMERA_VIEWPORT", "i32[]", `[${camera.viewport.join(", ")}]`);
    emit("KIT_CAMERA_SCREEN_FROM_WORLD", "f64[]", `[${camera.screenFromWorld.map(v => Number(v.toFixed(9))).join(", ")}]`);
    if (camera.viewProjection) {
      emit("KIT_CAMERA_VIEW_PROJECTION", "f64[]", `[${camera.viewProjection.map(v => Number(v.toFixed(9))).join(", ")}]`);
    }
    used.add("i32");
  }
  for (const [name, p] of Object.entries(pieces)) {
    lines.push("");
    emit(constName(name, "IMAGE"), "string", JSON.stringify(p.image));
    emit(constName(name, "ROLE"), "string", JSON.stringify(p.role));
    emit(constName(name, "SIZE"), "i32[]", `[${p.size.join(", ")}]`);
    const anchor = numbers(p.anchor);
    emit(constName(name, "ANCHOR"), `${anchor.type}[]`, `[${anchor.text}]`);
    used.add("i32").add(anchor.type);
    if (p.frames) {
      emit(constName(name, "FRAMES"), "string[]", `[\n  ${p.frames.map(f => JSON.stringify(f)).join(",\n  ")},\n]`);
      emit(constName(name, "FRAME_COUNT"), "i32", String(p.frames.length));
    }
    if (p.depth) {
      emit(constName(name, "DEPTH"), "f64[]", `[${p.depth.map(v => Number(v.toFixed(6))).join(", ")}]`);
    }
  }
  const source = relative(dirname(args.ts), args.kit) || basename(args.kit);
  const header = [
    `// Generated by tools/diorama/pack.ts from ${source}; re-run the bake to change it.`,
    `// Kit space: 1 unit = 1 ${kit.unit}, x right, y down, z up toward the viewer.`,
    "// <PIECE>_ANCHOR is the canvas point (px from the canvas's top-left",
    "// corner) drawn at the piece's position; KIT_LIGHT_DIRECTION points",
    "// toward the key light; KIT_CAMERA_SCREEN_FROM_WORLD is row-major and",
    "// maps (x, y, z, 1) to homogeneous screen pixels; KIT_CAMERA_VIEW_PROJECTION",
    "// maps it to clip space (the diorama camera's matrix); <PIECE>_DEPTH lists",
    "// the camera depth of each size level of a projected frame set.",
    `import type { ${[...used].sort().join(", ")} } from "@pocketjs/framework/solid/std";`,
    "",
  ];
  writeFileSync(args.ts, header.concat(lines).join("\n") + "\n");

  const widths = [0, 1, 2, 3].map(i => Math.max(...rows.map(r => r[i].length), ["image", "size", "psm", "bytes"][i].length));
  const fmt = (r: string[]) => r.map((c, i) => (i === 3 ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ");
  console.log(fmt(["image", "size", "psm", "bytes"]));
  for (const r of rows) console.log(fmt(r));
  console.log(`${rows.length} images, ${bytes} bytes; wrote ${relative(process.cwd(), imagesJson)}, ${relative(process.cwd(), args.kit)}, ${relative(process.cwd(), args.ts)}`);
}

if (import.meta.main) main();
