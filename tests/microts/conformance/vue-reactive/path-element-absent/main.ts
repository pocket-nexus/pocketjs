// An effect that read an element outside the array runs when the array grows to it.
import { ref, watchEffect } from "vue";

const names = ref<string[]>(["a"]);
watchEffect(() => console.log("third", names.value[2] ?? "absent"));
watchEffect(() => console.log("last", names.value.at(-1)));

export function case_second(): void {
  names.value.push("b");
}

export function case_third(): void {
  names.value.push("c");
}

export function case_remove_it(): void {
  names.value.pop();
}
