// What runs while the modules load: a `watchEffect` and an `immediate` callback run at creation, a
// `watch` reads its source and does not call back, and a `post` effect runs first in the first flush.
import { computed, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(1);
const double = computed(() => {
  console.log("compute");
  return count.value * 2;
});

console.log("before");
watchEffect(() => console.log("post effect", count.value), { flush: "post" });
watchEffect(() => console.log("pre effect", count.value));
watchEffect(() => console.log("sync effect", count.value), { flush: "sync" });
watch(count, (value) => console.log("watch", value));
watch(count, (value, old) => console.log("immediate", value, old), { immediate: true });
watch(count, (value, old) => console.log("immediate post", value, old), { immediate: true, flush: "post" });
watch(
  () => {
    console.log("source");
    return count.value;
  },
  (value) => console.log("getter watch", value),
);
console.log("after");

export function case_idle(): void {}

export function case_write(): i32 {
  count.value = 2;
  return double.value;
}
