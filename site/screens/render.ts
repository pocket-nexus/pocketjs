// site/screens/render.ts — draws site/screens/hello.tsx at each screen's own
// pixels for the homepage's to-scale row.
//
//   bun site/screens/render.ts            # every screen in ROW
//   bun site/screens/render.ts psp vita   # some of them
//
// Output: site/assets/home/screens/<id>.webp (committed). The WebAssembly core
// draws the frame headlessly at the screen's logical viewport and density;
// cwebp encodes it. Each screen runs in its own process, because a bundle
// installs globals.

import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createWasmUi } from "../../platforms/web/wasm-ops.js";
import { ROW, screenById } from "./devices.ts";

const ROOT = new URL("../..", import.meta.url).pathname;
const CACHE = `${ROOT}site/.cache/screens/`;
const OUT = `${ROOT}site/assets/home/screens/`;
const WASM = `${ROOT}platforms/web/pocketjs.wasm`;
/** The row draws 58 CSS px to the inch; files hold two device pixels for each. */
const PX_PER_INCH = 58 * 2;

async function run(args: string[], env?: Record<string, string>) {
  const child = Bun.spawn(args, { cwd: ROOT, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`${args.join(" ")}\n${out}\n${err}`);
}

async function draw(id: string) {
  const screen = screenById(id);
  if (!screen.logical || !screen.density || !screen.px || !screen.inches) throw new Error(`screens: ${id} has no logical viewport`);
  const [w, h] = screen.logical;
  const g = globalThis as Record<string, unknown>;
  const wasm = await createWasmUi(await Bun.file(WASM).arrayBuffer(), { width: w, height: h, rasterDensity: screen.density });
  g.ui = wasm.ops;
  g.__pak = await Bun.file(`${CACHE}d${screen.density}/hello.pak`).arrayBuffer();
  g.frame = undefined;
  g.__screen = {
    name: screen.name, w, h, ink: screen.ink, round: screen.round,
    fill: Math.min(0.92, 0.25 + Math.log2(screen.px[0] * screen.px[1]) / 30),
    specs: [["Screen", `${screen.px[0]} × ${screen.px[1]}`], ...(screen.facts ?? [])],
  };
  (0, eval)(await Bun.file(`${CACHE}d${screen.density}/hello.js`).text());
  const frame = g.frame as (buttons: number) => void;
  for (let i = 0; i < 20; i++) {
    frame(0);
    wasm.tick();
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
  }
  const rgba = wasm.renderScaled(screen.density);
  const pw = w * screen.density, ph = h * screen.density;
  if (rgba.byteLength !== pw * ph * 4) throw new Error(`screens: ${id} drew ${rgba.byteLength} bytes, expected ${pw * ph * 4}`);
  // PAM carries RGBA into cwebp without another encoder.
  const header = new TextEncoder().encode(`P7\nWIDTH ${pw}\nHEIGHT ${ph}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`);
  const pam = new Uint8Array(header.length + rgba.byteLength);
  pam.set(header);
  pam.set(rgba, header.length);
  const raw = `${CACHE}${id}.pam`;
  await Bun.write(raw, pam);
  const scale = Math.min(1, (screen.inches * PX_PER_INCH) / Math.hypot(pw, ph));
  await run(["cwebp", "-quiet", "-q", "88", "-m", "6", "-resize", String(Math.round(pw * scale)), String(Math.round(ph * scale)), raw, "-o", `${OUT}${id}.webp`]);
  rmSync(raw);
  console.log(`screens: ${id}.webp ${Math.round(statSync(`${OUT}${id}.webp`).size / 1024)} KiB, drawn at ${pw}×${ph}`);
}

if (process.argv[2] === "--draw") {
  await draw(process.argv[3]!);
  process.exit(0);
}

const ids = process.argv.length > 2 ? process.argv.slice(2) : [...ROW];
mkdirSync(OUT, { recursive: true });
mkdirSync(CACHE, { recursive: true });
if (!existsSync(WASM)) await run(["bun", "tools/wasm.ts"]);
for (const density of new Set(ids.map((id) => screenById(id).density ?? 1))) {
  await run(["bun", "tools/build.ts", `${ROOT}site/screens/hello.tsx`, "--framework=solid", `--outdir=${CACHE}d${density}`, `--density=${density}`]);
}
for (const id of ids) await run(["bun", import.meta.path, "--draw", id]).then(() => console.log(`drew ${id}`));
