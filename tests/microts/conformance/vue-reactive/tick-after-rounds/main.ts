// A `nextTick` callback runs after every round of the flush, also after the rounds that writes of `post`
// callbacks start.
import { nextTick, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const source = ref<i32>(0);
const derived = ref<i32>(0);
watch(
  source,
  (value) => {
    console.log("post source", value);
    derived.value = value * 2;
  },
  { flush: "post" },
);
watch(derived, (value) => console.log("pre derived", value));

export function case_write(): void {
  nextTick(() => console.log("tick", derived.value));
  source.value = 1;
}
