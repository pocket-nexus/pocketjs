// A write adds a field the object does not have, also when the value is `undefined`. The second write
// of `undefined` finds the field and changes nothing.
import { ref, watchEffect } from "vue";

interface Form {
  name: string;
  error?: string | undefined;
}
const form = ref<Form>({ name: "a" });
watchEffect(() => console.log("error", form.value.error ?? "none"));

// @differs: the guest tells a field that is absent from one that is undefined and runs the effect; native value undefined, without a log
export function case_add_undefined(): void {
  form.value.error = undefined;
}

export function case_undefined_again(): void {
  form.value.error = undefined;
}

export function case_value(): void {
  form.value.error = "short";
}
