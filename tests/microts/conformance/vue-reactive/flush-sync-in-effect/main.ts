// What a `sync` callback reads is a dependency of the effect whose write started it.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const input = ref<i32>(0);
const copy = ref<i32>(0);
const extra = ref<i32>(0);
watch(copy, () => console.log("sync reads", extra.value), { flush: "sync" });
watchEffect(() => {
  console.log("effect", input.value);
  copy.value = input.value;
});

export function case_extra_before(): void {
  extra.value = 1;
}

export function case_input(): void {
  input.value = 1;
}

// The last run of the effect started the callback, which read `extra`.
export function case_extra_after(): void {
  extra.value = 2;
}

// This run did not change `copy`, so the callback did not run and the dependency is gone.
export function case_extra_again(): void {
  extra.value = 3;
}
