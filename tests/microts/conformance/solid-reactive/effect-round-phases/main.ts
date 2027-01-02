// Every round has the same order: memos and computations, then render effects, then effects.
import { createEffect, createMemo, createRenderEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [source, setSource] = createSignal<i32>(1);
const [target, setTarget] = createSignal<i32>(10);
createEffect(() => console.log("effect", target()));
createEffect(() => {
  console.log("writer");
  setTarget(source() * 10);
});
createRenderEffect(() => console.log("render source", source()));
createRenderEffect(() => console.log("render target", target()));
const next = createMemo(() => {
  console.log("memo");
  return target() + 1;
});

export function case_two_rounds(): i32 {
  setSource(2);
  return next();
}
