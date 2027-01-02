// The order in which stock Solid runs memos. A memo whose sources are not up to date when its
// turn comes brings them up to date, and runs after the memos that were waiting behind it.
import { createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
const positive = createMemo(() => {
  console.log("positive");
  return n() >= 0;
});
const double = createMemo(() => {
  console.log("double");
  return n() * 2;
});
createMemo(() => {
  console.log("text");
  return `${positive()} ${double()}`;
});
createMemo(() => {
  console.log("next");
  return n() + 1;
});

const [s, setS] = createSignal<i32>(0);
const a = createMemo(() => {
  console.log("a");
  return s();
});
const b = createMemo(() => {
  console.log("b");
  return a();
});
const c = createMemo(() => {
  console.log("c");
  return s();
});
const d = createMemo(() => {
  console.log("d");
  return b() + c();
});

// `positive` stays true, so `text` waits only for `double`: it runs after `next`.
export function case_flush(): void {
  setN(1);
}
// A read runs the memos next to the source first, and then the memos behind them.
export function case_read(): i32 {
  setS(1);
  const value = d();
  console.log("end of handler");
  return value;
}
