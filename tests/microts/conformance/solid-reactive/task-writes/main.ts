// The writes of a task before and after a wait are writes of the frame in which they happen.
import { createEffect, createMemo, createSignal } from "solid-js";
import { frames, type i32 } from "@pocketjs/framework/solid/std";

const [stage, setStage] = createSignal<i32>(0);
const [detail, setDetail] = createSignal("none");
const text = createMemo(() => `${stage()} ${detail()}`);
createEffect(() => console.log("effect", text()));

async function load(): Promise<void> {
  setStage(1);
  setDetail("begin");
  await frames(1);
  setStage(2);
  setDetail("middle");
  console.log("task sees", text());
  await frames(2);
  setStage(3);
}

export function case_start(): string {
  load();
  return text();
}
export function case_frame_1(): string {
  return text();
}
export function case_frame_2(): string {
  return text();
}
export function case_frame_3(): string {
  return text();
}
export function case_frame_4(): void {}
