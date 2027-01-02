// The right side of `&&`, `||`, `??` and the parts of an optional chain are dependencies only when
// they are evaluated.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const ready = ref(false);
const error = ref("");
const limit = ref<i32>();
const fallback = ref<i32>(10);

watchEffect(() => console.log("and", ready.value && error.value === ""));
watchEffect(() => console.log("or", error.value || (ready.value ? "ready" : "waiting")));
watchEffect(() => console.log("coalesce", limit.value ?? fallback.value));

// `error` is read by the second effect only.
export function case_right_of_and_unread(): void {
  error.value = "broken";
}

// `ready` is read by the first effect only.
export function case_right_of_or_unread(): void {
  ready.value = true;
}

export function case_fallback_is_read(): void {
  fallback.value = 20;
}

export function case_fallback_is_dropped(): void {
  limit.value = 5;
}

export function case_fallback_is_unread(): void {
  fallback.value = 30;
}
