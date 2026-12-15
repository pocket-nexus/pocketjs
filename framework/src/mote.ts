import { createRenderEffect, createSignal, onCleanup, untrack, type Accessor, type JSX } from "solid-js";
import { TEX_FORMAT } from "../../contracts/spec/spec.ts";
import { onFrame } from "./frame.ts";
import { getOps } from "./host.ts";
import { get } from "./pak.ts";
import { Image, type ImageProps } from "./primitives.ts";

interface MoteHost {
  readonly size: number;
  now(): number;
  open(handle: number, asset: ArrayBuffer): void;
  pose(handle: number, phase: number, pitch: number, yaw: number): void;
  close(handle: number): void;
}

export interface MoteScene {
  readonly playing: Accessor<boolean>;
  readonly time: Accessor<number>;
  readonly duration: number;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  /** @internal A single clock and native texture can feed several images. */
  acquire(): { handle: number; release(): void };
}

/** The named Three.js scene is baked from mote.json in the application directory. */
export function useScene(
  name: string,
  options: {
    autoplay?: boolean;
    pitch?: Accessor<number>;
    yaw?: Accessor<number>;
  } = {},
): MoteScene {
  const binding = (globalThis as { __pocketMote?: MoteHost }).__pocketMote;
  const ops = getOps();
  if (!binding || !ops.freeTexture) throw new Error("Mote requires a host with the native scene renderer");
  const host = binding;
  const asset = get("mote:" + name);
  const header = new DataView(asset.buffer, asset.byteOffset, asset.length);
  if (asset.length < 128 || header.getUint32(0, true) !== 0x45544f4d || header.getUint16(4, true) !== 1)
    throw new Error("Invalid Mote scene: " + name);
  const duration = header.getFloat32(20, true);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Invalid Mote duration: " + name);
  const [playing, setPlaying] = createSignal(options.autoplay ?? header.getUint16(18, true) > 1);
  const [time, setTime] = createSignal(0);
  const free = ops.freeTexture.bind(ops);
  const [texture, setTexture] = createSignal(-1);
  let users = 0,
    last = 0;
  function seek(seconds: number) {
    if (!Number.isFinite(seconds)) throw new RangeError("Mote seek expects seconds");
    last = host.now();
    setTime(((seconds % duration) + duration) % duration);
  }
  onFrame(() => {
    if (!users || !playing()) return;
    const now = host.now();
    const dt = (now - last) >>> 0;
    last = now;
    setTime((time() + dt / 1000) % duration);
  });
  createRenderEffect(() => {
    const id = texture();
    if (id >= 0) host.pose(id, time() / duration, options.pitch?.() ?? 0, options.yaw?.() ?? 0);
  });
  return {
    playing,
    time,
    duration,
    seek,
    play() {
      if (!playing()) {
        last = host.now();
        setPlaying(true);
      }
    },
    pause() {
      setPlaying(false);
    },
    acquire() {
      if (!users) {
        const n = host.size;
        const handle = ops.uploadTexture(new Uint8Array(n * n * 2), n, n, TEX_FORMAT.BGR565);
        if (handle < 0) throw new Error("Mote texture allocation failed");
        try {
          host.open(handle, asset.buffer as ArrayBuffer);
        } catch (error) {
          free(handle);
          throw error;
        }
        last = host.now();
        setTexture(handle);
      }
      ++users;
      const handle = texture();
      return {
        handle,
        release() {
          if (--users) return;
          setTexture(-1);
          host.close(handle);
          free(handle);
        },
      };
    },
  };
}

/** An ordinary PocketJS image in the surrounding layout, clipping and z order. */
export function Canvas(
  props: Omit<ImageProps, "src" | "ref" | "nodeRef"> & { scene: MoteScene },
): JSX.Element {
  const ops = getOps();
  let id = -1;
  const node = Image({
    ref: (n) => {
      id = n.id;
    },
    get class() {
      return props.class;
    },
    get style() {
      return props.style;
    },
    get debugName() {
      return props.debugName;
    },
  });
  createRenderEffect(() => {
    const scene = props.scene;
    const lease = untrack(() => scene.acquire());
    onCleanup(() => {
      ops.setImage(id, -1);
      lease.release();
    });
    ops.setImage(id, lease.handle);
  });
  return node;
}
