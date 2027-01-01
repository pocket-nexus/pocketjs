import { createEffect, createMemo } from "solid-js";
import { names, total } from "./cart.ts";

export const summary = createMemo(() => `[${names()}] ${total()}`);
createEffect(() => console.log("summary", summary()));
