// tests/pocketui-sim.test.ts — the PocketUI gallery (apps/pocketui) on the
// simulation host, one build per kind of input: the PSP's buttons, the 3DS's
// touch screen, and a desktop window's pointer and wheel
// (tests/fixtures/pocketui-desktop). One application source; the surface
// decides what it is drawn on and what drives it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REST } from "../framework/src/pocketui/core/theme.ts";
import { themeById } from "../framework/src/pocketui/themes/index.ts";
import type { SimNode } from "../programs/sim/sim.ts";
import { bootSim, buildApp, GALLERY, type BuiltApp, type Sim } from "../tools/pocketui-sim.ts";

const ROOT = resolve(import.meta.dir, "..");
const DESKTOP = join(ROOT, "tests/fixtures/pocketui-desktop/pocket.host.config.ts");
const SYSTEM_FONT = join(ROOT, "tests/fixtures/pocketui-system-font/pocket.host.config.ts");
const OUT = mkdtempSync(join(tmpdir(), "pocketjs-pocketui-"));
const builds = new Map<string, BuiltApp>();

beforeAll(async () => {
  builds.set("psp", await buildApp(GALLERY, { target: "psp", outdir: join(OUT, "psp") }));
  builds.set("3ds-runtime", await buildApp(GALLERY, { target: "3ds-runtime", outdir: join(OUT, "3ds") }));
  builds.set("desktop", await buildApp(DESKTOP, { projectRoot: ROOT, outdir: join(OUT, "desktop") }));
  builds.set("system-font", await buildApp(SYSTEM_FONT, { projectRoot: ROOT, outdir: join(OUT, "system-font") }));
}, 240_000);

afterAll(() => rmSync(OUT, { recursive: true, force: true }));

async function boot(name: string): Promise<Sim> {
  const sim = await bootSim(builds.get(name)!);
  await sim.run(30);
  expect(sim.world.failure).toBeNull();
  return sim;
}

/** The pixels of a rectangle of the surface, for comparing two moments. */
function region(sim: Sim, x: number, y: number, w: number, h: number): Buffer {
  const pixels = sim.world.pixels(sim.surface);
  const density = pixels.width / (sim.surface === "auxiliary" ? sim.world.viewport.auxiliary![0] : sim.world.viewport.width);
  const rows: Buffer[] = [];
  for (let row = y * density; row < (y + h) * density; row++) {
    const start = (row * pixels.width + x * density) * 4;
    rows.push(Buffer.from(pixels.rgba.subarray(start, start + w * density * 4)));
  }
  return Buffer.concat(rows);
}

const status = (sim: Sim) => sim.texts().find((text) => / - (Pocket|Classic 98|XP|Aqua)$/.test(text));

/** The box of the view that holds the `Text` of `label` (a text node inside the Text's own view), as painted. */
function boxOf(sim: Sim, label: string): [number, number, number, number] {
  const find = (node: SimNode, chain: SimNode[]): SimNode | null => {
    if (node.type === "text" && node.text === label && !node.hidden) return chain[chain.length - 2] ?? null;
    for (const child of node.children) {
      const found = find(child, [...chain, node]);
      if (found) return found;
    }
    return null;
  };
  const view = find(sim.world.tree(sim.surface)!, []);
  if (!view?.rect) throw new Error(`no painted "${label}"`);
  return view.rect;
}

/** One logical pixel of the surface: its top-left physical pixel, as [r, g, b]. */
function pixel(sim: Sim, x: number, y: number): [number, number, number] {
  const pixels = sim.world.pixels(sim.surface);
  const density = pixels.width / sim.world.viewport.width;
  const at = (Math.floor(y * density) * pixels.width + Math.floor(x * density)) * 4;
  return [pixels.rgba[at]!, pixels.rgba[at + 1]!, pixels.rgba[at + 2]!];
}
const near = (a: readonly number[], b: readonly number[], by = 8) => a.every((v, i) => Math.abs(v - b[i]!) <= by);

describe("the gallery", () => {
  test("draws on the surface each host gives it", async () => {
    const psp = await boot("psp");
    expect(psp.surface).toBe("primary");
    expect(psp.world.viewport).toMatchObject({ width: 480, height: 272 });
    const ds = await boot("3ds-runtime");
    expect(ds.surface).toBe("auxiliary");
    for (const sim of [psp, ds]) expect(sim.texts()).toContain("Inbox");
    // the PSP's screen is wide enough for a status line; the 3DS's touch screen keeps its rows
    expect(status(psp)).toBe("Inbox - Pocket");
  }, 60_000);

  test("buttons alone reach every control: the d-pad moves a focus that a confirm presses", async () => {
    const sim = await boot("psp");
    const before = sim.world.pixels().rgba.slice();
    await sim.press("DOWN");
    // the focus ring shows once a button was used
    expect(Buffer.from(sim.world.pixels().rgba).equals(Buffer.from(before))).toBe(false);
    // the legend names what the buttons do now, in the PSP's own marks
    expect(sim.texts()).toContain("Select");
    await sim.press("DOWN");
    await sim.press("CIRCLE");
    expect(sim.texts()).toContain("The default button.");
  }, 60_000);

  test("a theme repaints the same tree, and what was typed stays", async () => {
    const sim = await boot("3ds-runtime");
    const field = sim.texts().indexOf("Type here: it stays through a change of theme");
    expect(field).toBeGreaterThan(-1);
    for (const id of ["classic", "luna", "aqua"]) {
      await sim.run(1);
      const set = (globalThis as { __pocketUISetTheme?: (id: string) => void }).__pocketUISetTheme!;
      set(id);
      await sim.run(20);
      expect(sim.world.failure).toBeNull();
      expect(status(sim)).toMatch(/^Inbox - (Classic 98|XP|Aqua)$/);
    }
  }, 60_000);

  test("what the engine hides is hidden on the native tree, from its first paint", async () => {
    // Found on a PSP: an element mounted hidden (the scroll strip of a theme
    // whose scroll bars are overlays) drew its grip at its parent's origin
    // until it had been shown once, because its first paint restored display.
    const sim = await boot("psp");
    type Live = { hidden: boolean; node: { id: number }; kids(): readonly Live[] };
    const ui = (globalThis as { __pocketUI?: { root: { layers: Live[] } } }).__pocketUI!;
    const shown = new Set<number>();
    const walk = (node: SimNode, parentShown: boolean) => {
      const visible = parentShown && !node.hidden;
      if (visible) shown.add(node.id);
      for (const child of node.children) walk(child, visible);
    };
    for (const id of ["pocket", "luna"]) {
      (globalThis as { __pocketUISetTheme?: (id: string) => void }).__pocketUISetTheme!(id);
      await sim.run(10);
      shown.clear();
      walk(sim.world.tree(sim.surface)!, true);
      const hidden: number[] = [];
      const visit = (instance: Live) => {
        if (instance.hidden) hidden.push(instance.node.id);
        else for (const kid of instance.kids()) visit(kid);
      };
      for (const layer of ui.root.layers) visit(layer);
      expect(hidden.length).toBeGreaterThan(0);
      expect(hidden.filter((node) => shown.has(node))).toEqual([]);
    }
  }, 60_000);

  test("a Segmented is one control in every theme: joined where it has no track, thumbs where it has one", async () => {
    const sim = await boot("psp");
    const set = (globalThis as { __pocketUISetTheme?: (id: string) => void }).__pocketUISetTheme!;
    const labels = ["Pocket", "Classic 98", "XP", "Aqua"];
    for (const id of ["luna", "aqua", "classic", "pocket"]) {
      set(id);
      await sim.run(20);
      const boxes = labels.map((label) => boxOf(sim, label));
      // the segments touch, in one row
      for (let i = 1; i < boxes.length; i++) {
        const [x0, y0, w0, h0] = boxes[i - 1]!;
        expect([boxes[i]![0], boxes[i]![1], boxes[i]![3]]).toEqual([x0 + w0, y0, h0]);
      }
      const [x, y, , h] = boxes[0]!;
      if (id === "pocket") {
        // a track: the selected thumb keeps its round corners, the track shows at them
        const track = pixel(sim, x + 8, y - 1);
        expect(near(pixel(sim, x, y), track)).toBe(true);
        expect(near(pixel(sim, x + 8, y + h / 2), track)).toBe(false);
        continue;
      }
      // joined: where two meet, the corners are square, and what is behind
      // the control does not show at the seam (where a theme rounds its
      // segments, each seam was a notch before the engine joined them)
      if (!themeById(id).paint("segment", REST).radius) continue;
      const behind = pixel(sim, x + 8, y - 3);
      for (let i = 1; i < boxes.length; i++) {
        const seam = boxes[i]![0];
        for (const [px, py] of [[seam - 1, y], [seam, y], [seam - 1, y + h - 1], [seam, y + h - 1]] as const) {
          expect({ id, seam: labels[i], at: [px - x, py - y], behind: near(pixel(sim, px, py), behind) }).toEqual({ id, seam: labels[i], at: [px - x, py - y], behind: false });
        }
      }
    }
  }, 60_000);
});

describe("a desktop window", () => {
  test("a resting pointer is hover: the row under it lights and goes dark when it leaves", async () => {
    const sim = await boot("desktop");
    const row = () => region(sim, 0, 102, 160, 22);
    const rest = row();
    sim.hoverAt = [80, 113];
    await sim.run(4);
    const lit = row();
    expect(lit.equals(rest)).toBe(false);
    sim.hoverAt = null;
    await sim.run(4);
    expect(row().equals(rest)).toBe(true);
  }, 60_000);

  test("a click is a press: it selects the row", async () => {
    const sim = await boot("desktop");
    expect(status(sim)).toBe("Inbox - Pocket");
    await sim.click(80, 113);
    expect(status(sim)).toBe("Drafts - Pocket");
  }, 60_000);

  test("the wheel scrolls the view under the pointer", async () => {
    const sim = await boot("desktop");
    const page = () => region(sim, 200, 100, 400, 260);
    const top = page();
    for (let i = 0; i < 6; i++) await sim.wheel(450, 300, 40);
    await sim.run(30);
    expect(page().equals(top)).toBe(false);
    // the list beside it did not move
    expect(sim.texts()).toContain("Places");
  }, 60_000);

  test("a window made narrow stacks the panes, and wide again splits them, with the selection kept", async () => {
    const sim = await boot("desktop");
    await sim.click(80, 144);
    const chosen = status(sim);
    expect(chosen).toBe("Sent - Pocket");
    await sim.resize(420, 560);
    await sim.run(10);
    expect(sim.texts()).toContain("Back");
    await sim.resize(640, 400);
    await sim.run(10);
    expect(sim.texts()).toContain("Places");
    expect(status(sim)).toBe(chosen);
  }, 60_000);
});

describe("text no build saw", () => {
  const show = () => (globalThis as { __show?: () => void }).__show!();
  const lines = (sim: Sim) => sim.texts().filter((text) => text !== "Before");

  test("a system font draws it whole in the frame that shows it", async () => {
    const systemFont = new Uint8Array(readFileSync(join(ROOT, "engine/core/tests/data/system-font.pack")));
    const sim = await bootSim(builds.get("system-font")!, { systemFont });
    await sim.run(10);
    const before = region(sim, 0, 0, 640, 400);
    show();
    await sim.run(1);
    expect(sim.world.failure).toBeNull();
    const first = region(sim, 0, 0, 640, 400);
    expect(Buffer.compare(first, before)).not.toBe(0);
    expect(lines(sim)).toEqual(["\u4e2d\u6587 text", "\u4e2d\u6587 plain ", "\u4e2d\u6587", " \u4e2d\u6587"]);
    for (let frame = 0; frame < 30; frame++) {
      await sim.run(1);
      expect(Buffer.compare(region(sim, 0, 0, 640, 400), first), `frame ${frame + 2} differs from the first`).toBe(0);
    }
  });

  test("without one a character the pack lacks is a question mark", async () => {
    const sim = await bootSim(builds.get("system-font")!);
    await sim.run(10);
    show();
    await sim.run(2);
    expect(lines(sim)).toEqual(["?? text", "?? plain ", "??", " ??"]);
  });
});
