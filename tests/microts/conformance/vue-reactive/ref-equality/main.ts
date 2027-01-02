// A write of the same value notifies nobody. Values are compared as `Object.is` does.
import { ref, watchEffect } from "vue";
import type { f64, i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(1);
const text = ref("ab");
const flag = ref(false);
const level = ref<f64>(0);
const note = ref<string | undefined>(undefined);

watchEffect(() => console.log("count", count.value));
watchEffect(() => console.log("text", text.value));
watchEffect(() => console.log("flag", flag.value));
watchEffect(() => console.log("1 / level", 1 / level.value));
watchEffect(() => console.log("note", note.value));

export function case_same_number(): void {
  count.value = count.value;
}

export function case_same_text_from_parts(): void {
  const parts = ["a", "b"];
  text.value = parts.join("");
}

export function case_same_flag(): void {
  flag.value = count.value > 1;
}

// 0 and -0 are different values.
export function case_negative_zero(): void {
  level.value = -0;
}

export function case_to_nan(): void {
  level.value = NaN;
}

// NaN is equal to itself.
export function case_nan_again(): void {
  level.value = NaN;
}

export function case_same_absent_value(): void {
  note.value = undefined;
}

export function case_absent_to_empty(): void {
  note.value = "";
}
