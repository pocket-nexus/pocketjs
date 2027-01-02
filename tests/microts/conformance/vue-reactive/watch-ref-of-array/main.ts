// `watch` of a ref that holds an array does not see a write into the array. The length and the elements
// have to be read by the source function.
import { ref, watch } from "vue";

const names = ref<string[]>(["a"]);
watch(names, (value) => console.log("array", value.length));
watch(
  () => names.value,
  (value) => console.log("array of a getter", value.length),
);
watch(
  () => names.value.length,
  (length, old) => console.log("length", length, old),
);
watch(
  () => names.value[0],
  (first, old) => console.log("first", first, old),
);

export function case_append(): void {
  names.value.push("b");
}

export function case_write_an_element(): void {
  names.value[0] = "z";
}

export function case_replace_with_equal_content(): void {
  names.value = ["z", "b"];
}

export function case_clear(): void {
  names.value.length = 0;
}
