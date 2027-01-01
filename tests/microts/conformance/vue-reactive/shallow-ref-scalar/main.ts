// A `shallowRef` of a scalar behaves as a `ref` for effects. The callback of `watch` runs also when the
// value was read, changed back, and is equal at the flush.
import { ref, shallowRef, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const shallow = shallowRef<i32>(0);
const deep = ref<i32>(0);
watchEffect(() => console.log("effect", shallow.value));
watch(shallow, (value, old) => console.log("watch shallow", value, old));
watch(deep, (value, old) => console.log("watch deep", value, old));

export function case_write(): void {
  shallow.value = 1;
  deep.value = 1;
}

export function case_same_value(): void {
  shallow.value = 1;
}

export function case_reverted(): void {
  shallow.value = 2;
  shallow.value = 1;
}

export function case_read_and_reverted(): i32 {
  shallow.value = 2;
  deep.value = 2;
  const between = shallow.value + deep.value;
  shallow.value = 1;
  deep.value = 1;
  return between;
}
