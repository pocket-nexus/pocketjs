// An effect that stops reading a ref and reads it again is the last of its dependents.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const active = ref(true);
watchEffect(() => console.log("conditional", active.value ? `${count.value}` : "off"));
watchEffect(() => console.log("steady", count.value));

export function case_created_first(): void {
  count.value = 1;
}

export function case_off(): void {
  active.value = false;
}

export function case_on(): void {
  active.value = true;
}

export function case_subscribed_last(): void {
  count.value = 2;
}
