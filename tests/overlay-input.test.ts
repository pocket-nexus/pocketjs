// Compile both renderers so the real core resolves bounds, layout and retained
// down hits. A new guest realm isolates Vue's DOM shims and each frame pump.
import { afterEach, beforeAll, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { BTN } from "../contracts/spec/spec.ts";
import { createWasmUi, type WasmUi } from "../platforms/web/wasm-ops.js";

const dir = `.pocket-build/validation/overlay-input/${process.pid}`;
const wasm = Bun.file("platforms/web/pocketjs.wasm").arrayBuffer();
const frameworks = ["solid", "vue-vapor"] as const;
type Framework = typeof frameworks[number];
let ui: WasmUi;

beforeAll(() => {
  for (const framework of frameworks) {
    const entry = framework === "solid" ? "solid.tsx" : "vue.ts";
    const build = Bun.spawnSync([process.execPath, "tools/build.ts", `tests/fixtures/overlay-input/${entry}`,
      `--framework=${framework}`, `--outdir=${dir}`]);
    if (!build.success) throw new Error(build.stdout.toString() + build.stderr.toString());
  }
}, 30000);
afterEach(() => ui?.dispose());

async function boot(framework: Framework, scene: string, initial = false) {
  const base = dir + (framework === "solid" ? "/solid" : "/vue.vue-vapor");
  const events: string[] = [];
  const guest = { scene, initial, press: (name: string) => events.push(name) } as unknown as {
    toggle(value: boolean): void;
    keyboard: { isOpen(): boolean };
    __pocketResizeViewport(w: number, h: number): void;
  } & Record<string, unknown>;
  const aux = scene === "auxiliary";
  ui = await createWasmUi(await wasm, aux ? { width: 400, height: 240, auxiliary: [320, 240] } : {});
  const ops = ui.boot(await Bun.file(base + ".js").text(), {
    host: aux ? "3ds-runtime" : "web-app",
    global: guest, evaluate: (code: string) => runInNewContext(code, guest),
    pak: await Bun.file(base + ".pak").arrayBuffer(),
  });
  const frame = (input = {}) => { ui.advance(input); ui.present(); };
  const down = (x: number, y: number) => frame(aux
    ? { contacts: [{ x, y, id: 1, surface: 1 }] }
    : { pointer: { x, y, buttons: 1 } });
  const up = (x: number, y: number) => {
    frame(aux ? { contacts: [] } : { pointer: { x, y, buttons: 0 } });
    frame();
    return events.splice(0);
  };
  const tap = (x = 30, y = 15) => { down(x, y); return up(x, y); };
  const toggle = async (value: boolean) => { guest.toggle(value); await Promise.resolve(); };
  const show = async (value: boolean) => { await toggle(value); frame(); frame(); };
  const key = (buttons: number = BTN.CIRCLE) => { frame({ buttons }); frame(); return events.splice(0); };
  frame(); frame();
  return { ops, guest, frame, down, up, tap, toggle, show, key, events };
}

for (const framework of frameworks) {
  test(`${framework} Modal confines hits and focus only while open, including after resize`, async () => {
    const { ops, guest, frame, tap, show, key } = await boot(framework, "modal");
    expect(tap()).toEqual(["page"]);
    await show(true);
    expect(tap()).toEqual([]);
    expect(key()).toEqual(["dialog"]);
    expect(tap(105, 136)).toEqual(["dialog"]);
    ui.resizeViewport(800, 600);
    guest.__pocketResizeViewport(800, 600);
    frame(); frame();
    const scrim = ops.hitTestBounds!(30, 15);
    expect(scrim).toBeGreaterThan(0);
    expect(ops.hitTestBounds!(745, 575)).toBe(scrim);
    expect(tap(745, 575)).toEqual([]);
    await show(false);
    expect(key()).toEqual(["page"]);
    expect(tap(745, 575)).toEqual(["edge"]);
  });

  test(`${framework} a held press cannot outlive its modal scope`, async () => {
    const { down, up, toggle, show, key, tap } = await boot(framework, "modal", true);
    expect(key()).toEqual(["dialog"]);
    down(105, 136);
    await toggle(false);
    down(105, 136);
    expect(up(105, 136)).toEqual([]);
    expect(key()).toEqual(["page"]);
    down(30, 15);
    await toggle(true);
    down(30, 15);
    await toggle(false);
    expect(up(30, 15)).toEqual([]);
    await show(true);
    expect(tap(105, 136)).toEqual(["dialog"]);
  });

  test(`${framework} removing hitPass restores normal bounds hits`, async () => {
    const { show, tap } = await boot(framework, "style", true);
    expect(tap()).toEqual(["page"]);
    await show(false);
    expect(tap()).toEqual([]);
  });

  for (const scene of framework === "solid" ? ["show", "getter", "lazy", "auxiliary"] : ["lazy"]) {
    test(`${framework} Portal tracks a single conditional child (${scene})`, async () => {
      const { show, tap } = await boot(framework, scene);
      expect(tap()).toEqual(["page"]);
      await show(true);
      expect(tap()).toEqual([]);
      await show(false);
      expect(tap()).toEqual(["page"]);
    });
  }
}

test("Vue Lazy releases flex space when inactive", async () => {
  const { tap, show } = await boot("vue-vapor", "flow");
  expect(tap()).toEqual(["page"]);
  await show(true);
  expect(tap()).toEqual([]);
  await show(false);
  expect(tap()).toEqual(["page"]);
});

for (const scene of ["selection", "game"]) {
  test(`empty or decorative ${scene} layers pass hits to the page`, async () => {
    const { tap } = await boot("solid", scene, true);
    expect(tap(1, 15)).toEqual(["page"]);
    expect(tap()).toEqual(["page"]);
  });
}

test("a hidden node cancels its own gesture even when the modal reopens before release", async () => {
  const { down, up, tap, toggle } = await boot("solid", "classic");
  expect(tap(30, 75)).toEqual(["open"]);
  down(30, 75);
  await toggle(true);
  expect(up(30, 75)).toEqual([]);
  expect(tap(105, 136)).toEqual(["dialog"]);
  down(105, 136);
  await toggle(false);
  await toggle(true);
  expect(up(105, 136)).toEqual([]);
  expect(tap(105, 136)).toEqual(["dialog"]);
});

test("an open keyboard follows resize and restores the field's enclosing modal focus", async () => {
  const { guest, frame, tap, show, key } = await boot("solid", "field");
  expect(tap(450, 255)).toEqual(["edge"]);
  await show(true);
  key();
  for (let i = 0; i < 15; i++) frame(); // finish the keyboard slide
  ui.resizeViewport(800, 600);
  guest.__pocketResizeViewport(800, 600);
  frame(); frame();
  expect(tap(678, 520)).toEqual(["text"]); // P on the resized grid, beyond the initial viewport
  await show(false);
  expect(key()).toEqual(["edge"]);
});

for (const scene of ["field", "unmount"]) {
  test(`TextField ends keyboard capture when its owner disappears (${scene})`, async () => {
    const { guest, frame, tap, show, events, key } = await boot("solid", scene, true);
    if (scene === "unmount") {
      key(BTN.DOWN); key(BTN.DOWN); key(BTN.DOWN);
    }
    key();
    expect(guest.keyboard.isOpen()).toBe(true);
    await show(false);
    expect(guest.keyboard.isOpen()).toBe(false);
    frame({ text: [{ kind: "commit", text: "x" }] });
    expect(events).toEqual([]);
    expect(tap()).toEqual(["page"]);
  });
}
