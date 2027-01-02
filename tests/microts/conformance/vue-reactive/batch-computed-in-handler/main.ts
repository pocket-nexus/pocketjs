// A computed value read after a write is up to date, although no watcher has run.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const price = ref<i32>(10);
const amount = ref<i32>(2);
const total = computed(() => price.value * amount.value);
export let shown: i32 = 0;
export const probes = ["shown"];
watchEffect(() => {
  shown = total.value;
});

export function case_between_writes(): i32[] {
  const seen: i32[] = [total.value];
  price.value = 20;
  seen.push(total.value);
  amount.value = 3;
  seen.push(total.value, shown);
  return seen;
}

export function case_write_from_computed(): i32 {
  price.value = total.value + 1;
  return total.value;
}
