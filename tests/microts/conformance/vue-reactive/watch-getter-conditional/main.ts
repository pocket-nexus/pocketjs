// The sources of `watch` are what the source function read in its last evaluation.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const live = ref(false);
const count = ref<i32>(0);
watch(
  () => {
    console.log("evaluate");
    return live.value ? count.value : -1;
  },
  (value, old) => console.log("value", value, old),
);

export function case_unread(): void {
  count.value = 1;
}

export function case_live(): void {
  live.value = true;
}

export function case_read(): void {
  count.value = 2;
}

export function case_not_live(): void {
  live.value = false;
}

export function case_unread_again(): void {
  count.value = 3;
}
