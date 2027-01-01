// `triggerRef` runs the dependents of a ref whose content was changed in place.
import { computed, ref, shallowRef, triggerRef, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const buffer = shallowRef<i32[]>([1, 2]);
const sum = computed(() => {
  console.log("compute sum");
  return buffer.value.reduce((total, value) => total + value, 0);
});
const size = computed(() => buffer.value.length);
const deep = ref<i32>(0);

watchEffect(() => console.log("buffer", buffer.value.join()));
watch(buffer, (value, old) => console.log("watch", value.length, old.length));
watchEffect(() => console.log("sum", sum.value));
watchEffect(() => console.log("size", size.value));
watchEffect(() => console.log("deep effect", deep.value));
watch(deep, (value, old) => console.log("deep watch", value, old));

// A computed value keeps its cache.
export function case_in_place(): i32 {
  buffer.value[0] = 10;
  return sum.value;
}

export function case_trigger(): i32 {
  triggerRef(buffer);
  return sum.value;
}

export function case_write_and_trigger_twice(): void {
  buffer.value.push(3);
  triggerRef(buffer);
  buffer.value.push(4);
  triggerRef(buffer);
}

// The value is equal: the effect runs, and the callback of `watch` on a deep ref does not.
export function case_trigger_a_deep_ref(): void {
  triggerRef(deep);
}
