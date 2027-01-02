// When the last watcher that read a computed value stops reading it, the cache is dropped: the next
// read computes again although no ref changed.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const show = ref(true);
const count = ref<i32>(1);
const double = computed(() => {
  console.log("compute");
  return count.value * 2;
});
watchEffect(() => console.log(show.value ? `double ${double.value}` : "hidden"));

export function case_read_while_watched(): i32 {
  return double.value;
}

export function case_hide(): void {
  show.value = false;
}

export function case_read_after_the_last_dependent(): i32 {
  return double.value;
}

export function case_read_again(): i32 {
  return double.value;
}
