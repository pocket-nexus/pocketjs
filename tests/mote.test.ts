import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("the manifest passes the scene, camera and clip to the compiler and tracks imports", async () => {
  const root = mkdtempSync(join(tmpdir(), "pocket-mote-test-"));
  const previous = process.env.POCKET_MOTE_ROOT;
  try {
    process.env.POCKET_MOTE_ROOT = root;
    mkdirSync(join(root, "compiler"));
    writeFileSync(
      join(root, "compiler/scene.ts"),
      "export const compileAsset = (scene, camera, clip) => new Uint8Array([scene, camera, clip]);",
    );
    writeFileSync(join(root, "geometry.ts"), "export const mesh = 7;");
    writeFileSync(
      join(root, "scene.ts"),
      'export { mesh as default } from "./geometry.ts"; export const camera = 8, clip = 9;',
    );
    writeFileSync(join(root, "mote.json"), JSON.stringify({ sample: "mote:scene.ts" }));
    const inputs = new BuildInputs();
    const entries = await bakeMoteScenes(root, inputs);
    expect(entries).toEqual([{ key: "mote:sample", dtype: PAK_DTYPE.u8, data: new Uint8Array([7, 8, 9]) }]);
    expect(inputs.paths().some((path) => path.endsWith("/geometry.ts"))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.POCKET_MOTE_ROOT;
    else process.env.POCKET_MOTE_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
