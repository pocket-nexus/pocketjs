// A `pre` callback writes the source of a `post` watcher. The `post` watcher runs once.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(0);
const b = ref<i32>(0);
watch([a, b], ([x, y]) => console.log("post", x, y), { flush: "post" });
watch(a, (value) => {
  b.value = value + 1;
  console.log("pre", value);
});

export function case_write(): void {
  a.value = 1;
}

export function case_write_of_b(): void {
  b.value = 5;
}
