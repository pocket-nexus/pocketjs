// In a root an effect first reads its signals after the setup, when every memo of the setup has
// read them. So the effect behind a memo is reached first, although the memo and that effect
// were created last. At module level the order is the order of creation.
import { createEffect, createMemo, createRoot, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [inRoot, setInRoot] = createSignal<i32>(1);
createRoot(() => {
  createEffect(() => console.log("root, direct", inRoot()));
  const double = createMemo(() => inRoot() * 2);
  createEffect(() => console.log("root, behind a memo", double()));
});

const [inModule, setInModule] = createSignal<i32>(1);
createEffect(() => console.log("module, direct", inModule()));
const triple = createMemo(() => inModule() * 3);
createEffect(() => console.log("module, behind a memo", triple()));

export function case_root(): void {
  setInRoot(2);
}
export function case_module(): void {
  setInModule(2);
}
