// A write of a smaller length runs the effects of the length, of the elements as a whole and of the
// removed elements in the order in which they were first read. An append and `pop` have another order,
// see `order-array-dependencies`.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const list = ref<i32[]>([1, 2, 3]);
watchEffect(() => console.log("1 length", list.value.length));
watchEffect(() => console.log("2 all", list.value.join()));
watchEffect(() => console.log("3 third", list.value[2]));

export function case_length(): void {
  list.value.length = 1;
}

export function case_append(): void {
  list.value.push(8, 9);
}

export function case_pop(): void {
  list.value.pop();
}
