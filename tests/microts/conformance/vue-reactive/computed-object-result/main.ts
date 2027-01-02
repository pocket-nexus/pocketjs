// A computed value that builds an object gives a new object for every computation: its dependents
// run although the content is equal.
import { computed, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const width = ref<i32>(3);
const size = computed(() => ({ wide: width.value > 10, tall: false }));
const wide = computed(() => size.value.wide);

watchEffect(() => console.log("size effect", size.value.wide));
watch(size, (value, old) => console.log("size watch", value.wide, old.wide));
watchEffect(() => console.log("wide effect", wide.value));

export function case_equal_content(): void {
  width.value = 4;
}

export function case_other_content(): void {
  width.value = 20;
}

export function case_no_change(): boolean {
  width.value = 20;
  return size.value.wide;
}
