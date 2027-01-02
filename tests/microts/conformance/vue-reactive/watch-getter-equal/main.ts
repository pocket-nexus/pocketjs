// The source function runs when something it read changed. The callback runs only when its result
// differs.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const x = ref<i32>(0);
watch(
  () => {
    console.log("evaluate", x.value);
    return x.value >= 10;
  },
  (value, old) => console.log("crossed", value, old),
);

export function case_below(): void {
  x.value = 5;
}

export function case_above(): void {
  x.value = 15;
}

export function case_still_above(): void {
  x.value = 20;
}

export function case_idle(): void {}
