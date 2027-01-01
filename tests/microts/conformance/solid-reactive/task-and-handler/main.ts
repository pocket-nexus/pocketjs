// A task resumes before the handlers of its frame and in one batch with them: the effect runs once.
import { createEffect, createSignal } from "solid-js";
import { frames, type i32 } from "@pocketjs/framework/solid/std";

const [fromTask, setFromTask] = createSignal<i32>(0);
const [fromHandler, setFromHandler] = createSignal<i32>(0);
createEffect(() => console.log("effect", fromTask(), fromHandler()));

async function later(): Promise<void> {
  await frames(1);
  console.log("task");
  setFromTask(1);
}

export function case_start(): void {
  later();
}
export function case_both_write(): i32 {
  console.log("handler");
  setFromHandler(fromTask() + 10);
  return fromTask();
}
