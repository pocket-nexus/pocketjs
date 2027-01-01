// An effect reads an optional field that is absent, and runs when the field is added or removed.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Form {
  name: string;
  error?: string;
  retries?: i32;
}

const form = ref<Form>({ name: "a" });
watchEffect(() => console.log("error", form.value.error ?? "none"));

export function case_add(): void {
  form.value.error = "too short";
}

export function case_add_an_unread_field(): i32 {
  form.value.retries = (form.value.retries ?? 0) + 1;
  return form.value.retries;
}

export function case_set_absent(): void {
  form.value.error = undefined;
}

export function case_replace_without_it(): boolean {
  form.value = { name: "b" };
  return form.value.error === undefined;
}
