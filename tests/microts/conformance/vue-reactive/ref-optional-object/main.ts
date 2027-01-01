// A ref holds an object or nothing. An effect reads it through an optional chain.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Track {
  title: string;
  plays: i32;
}

const current = ref<Track>();
watchEffect(() => console.log("title", current.value?.title ?? "none"));

export function case_set(): void {
  current.value = { title: "one", plays: 0 };
}

// The effect did not read `plays`.
export function case_write_other_field(): i32 {
  current.value!.plays += 1;
  return current.value!.plays;
}

export function case_write_read_field(): void {
  if (current.value) current.value.title = "uno";
}

export function case_replace(): void {
  current.value = { title: "two", plays: 5 };
}

export function case_clear(): void {
  current.value = undefined;
}

export function case_clear_again(): void {
  current.value = undefined;
}
