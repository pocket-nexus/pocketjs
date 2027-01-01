// An append runs its dependents by what they read: the new element, then the elements as a whole, then
// the length. The order of creation counts among effects that read the same.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const list = ref<i32[]>([1]);
watchEffect(() => console.log("1 length", list.value.length));
watchEffect(() => console.log("2 all", list.value.join()));
watchEffect(() => console.log("3 second", list.value[1]));
watchEffect(() => console.log("4 length", list.value.length));
watchEffect(() => console.log("5 all", list.value.join()));

export function case_append(): void {
  list.value.push(2);
}

export function case_write_an_element(): void {
  list.value[1] = 3;
}
