// `toRef` of an object in a ref keeps that object. After the ref is replaced it names the old object.
import { ref, toRef, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const state = ref<{ count: i32 }>({ count: 1 });
const count = toRef(state.value, "count");
const live = toRef(() => state.value.count);
watchEffect(() => console.log("count", count.value));
watchEffect(() => console.log("live", live.value));

export function case_write_in_place(): i32[] {
  state.value.count = 2;
  return [count.value, live.value];
}

export function case_replace(): i32[] {
  state.value = { count: 10 };
  return [count.value, live.value];
}
