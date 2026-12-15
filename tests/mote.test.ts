import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { PAK_DTYPE, TEX_FORMAT } from "../contracts/spec/spec.ts";
import { pack } from "../framework/compiler/pak.ts";
import { BuildInputs } from "../framework/compiler/build-inputs.ts";
import { bakeMoteScenes } from "../framework/compiler/mote.ts";
import { render } from "../framework/src/index.ts";
import { Canvas, useScene, type MoteScene } from "../framework/src/mote.ts";
import { resetFrameHooks, runFrameHooks } from "../framework/src/frame.ts";
import { resetInput } from "../framework/src/input.ts";
import { resetRendererState } from "../framework/src/renderer-solid.ts";
import { loadPack, resetPack } from "../framework/src/pak.ts";
import type { HostOps } from "../framework/src/host.ts";

const globals = globalThis as { __pocketMote?: unknown };
let dispose: (() => void) | undefined;
beforeEach(() => {
  resetRendererState();
  resetInput();
  resetFrameHooks();
  const data = new Uint8Array(128);
  const header = new DataView(data.buffer);
  header.setUint32(0, 0x45544f4d, true);
  header.setUint16(4, 1, true);
  header.setUint16(18, 48, true);
  header.setFloat32(20, 4, true);
  loadPack(pack([{ key: "mote:fish", data, dtype: PAK_DTYPE.u8 }]).buffer as ArrayBuffer);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  resetPack();
  delete globals.__pocketMote;
});

function setup() {
  let next = 2;
  let now = 0;
  const log: string[] = [];
  const poses: number[][] = [];
  const noop = () => {};
  const ops = {
    createNode: () => next++,
    destroyNode: noop,
    insertBefore: noop,
    removeChild: noop,
    setStyle: noop,
    setProp: noop,
    setText: noop,
    replaceText: noop,
    setSprite: noop,
    animate: () => 1,
    cancelAnim: noop,
    setFocus: noop,
    measureText: () => 0,
    uploadTexture(bytes, w, h, format) {
      expect([bytes.length, w, h, format]).toEqual([131072, 256, 256, TEX_FORMAT.BGR565]);
      return 7;
    },
    freeTexture(id) {
      log.push("free " + id);
    },
    setImage(_node, id) {
      log.push("image " + id);
    },
  } as HostOps;
  const host = {
    size: 256,
    now: () => now,
    open(id: number, bytes: ArrayBuffer) {
      log.push("open " + id + " " + bytes.byteLength);
    },
    pose(...values: number[]) {
      poses.push(values);
    },
    close(id: number) {
      log.push("close " + id);
    },
  };
  globals.__pocketMote = host;
  return {
    ops,
    host,
    poses,
    log,
    tick(ms: number) {
      now = ms;
      runFrameHooks(0);
    },
  };
}

test("two canvases share a scene clock and texture, pause, seek and unmount", () => {
  const { ops, log, poses, tick } = setup();
  const [yaw, setYaw] = createSignal(0);
  let scene!: MoteScene;
  dispose = render(
    () => {
      scene = useScene("fish", { yaw });
      return [Canvas({ scene }), Canvas({ scene })];
    },
    { ops, styles: {} },
  );
  expect(log).toEqual(["open 7 128", "image 7", "image 7"]);
  tick(1000);
  expect(poses.at(-1)).toEqual([7, 0.25, 0, 0]);
  scene.pause();
  tick(3000);
  expect(scene.time()).toBe(1);
  scene.seek(-1);
  setYaw(0.5);
  expect(poses.at(-1)).toEqual([7, 0.75, 0, 0.5]);
  scene.play();
  tick(4500);
  expect(scene.time()).toBe(0.5);
  dispose();
  dispose = undefined;
  expect(log.slice(-4)).toEqual(["image -1", "image -1", "close 7", "free 7"]);
  const count = poses.length;
  tick(5000);
  expect(poses.length).toBe(count);
});

test("a rejected scene returns its texture to PocketJS", () => {
  const { ops, host, log } = setup();
  host.open = () => {
    throw new Error("invalid scene");
  };
  expect(() => render(() => Canvas({ scene: useScene("fish") }), { ops, styles: {} })).toThrow(
    "invalid scene",
  );
  expect(log).toEqual(["free 7"]);
});

test.skipIf(!process.env.POCKET_MOTE_ROOT)(
  "the orca manifest packs a binary clip and tracks its model",
  async () => {
    const inputs = new BuildInputs();
    const entries = await bakeMoteScenes("programs/sifli/mote/app", inputs);
    expect(entries.map((entry) => entry.key)).toEqual(["mote:reef"]);
    const bytes = entries[0].data;
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    expect(header.getUint32(0, true)).toBe(0x45544f4d);
    expect(header.getUint32(8, true)).toBe(bytes.length);
    expect(header.getUint16(18, true)).toBe(48);
    expect(header.getFloat32(20, true)).toBeCloseTo(3.2);
    expect(inputs.paths().some((path) => path.endsWith("/examples/orca.ts"))).toBe(true);
  },
);
