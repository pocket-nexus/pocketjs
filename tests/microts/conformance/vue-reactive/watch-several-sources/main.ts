// `watch` over several sources calls back once per flush with the values of all of them.
import { computed, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const width = ref<i32>(1);
const name = ref("box");
const double = computed(() => width.value * 2);

watch([width, name, double, () => name.value.length], ([w, n, d, length], [oldW, oldN, oldD, oldLength]) => {
  console.log("now", w, n, d, length);
  console.log("old", oldW, oldN, oldD, oldLength);
});
watch([() => width.value > 5, () => name.value === ""], ([wide, empty]) => console.log("flags", wide, empty));

export function case_one_source(): void {
  width.value = 2;
}

export function case_all_sources(): void {
  width.value = 3;
  name.value = "crate";
}

export function case_second_watcher(): void {
  width.value = 6;
}
