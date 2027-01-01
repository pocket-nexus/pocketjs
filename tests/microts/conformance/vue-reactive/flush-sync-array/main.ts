// `push`, `pop`, `shift`, `unshift` and `splice` run a `sync` watcher once, after the call changed the
// whole array. `sort`, `reverse` and `fill` run it for every element they write.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const list = ref<i32[]>([3, 1, 2]);
export let calls: i32 = 0;
export const probes = ["calls"];
watch(
  () => list.value.join(),
  (text) => {
    calls += 1;
    console.log("list", text);
  },
  { flush: "sync" },
);

export function case_push_two(): void {
  list.value.push(5, 4);
}

export function case_splice(): void {
  list.value.splice(0, 2, 9, 8, 7);
}

export function case_unshift(): void {
  list.value.unshift(0);
}

export function case_shift(): void {
  list.value.shift();
}

export function case_sort(): void {
  list.value.sort((a, b) => a - b);
}

export function case_reverse(): void {
  list.value.reverse();
}

export function case_fill(): void {
  list.value.fill(1);
}
