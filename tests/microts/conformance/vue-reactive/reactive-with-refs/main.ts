// A ref in a reactive object is read and written without `.value`, and stays one state with the ref.
import { computed, reactive, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(1);
const double = computed(() => count.value * 2);
const store = reactive({ count, double, label: "x" });
watchEffect(() => console.log("store", store.count, store.double));

export function case_write_the_ref(): i32[] {
  count.value = 2;
  return [store.count, store.double];
}

export function case_write_the_field(): i32[] {
  store.count = 5;
  return [count.value, double.value];
}
