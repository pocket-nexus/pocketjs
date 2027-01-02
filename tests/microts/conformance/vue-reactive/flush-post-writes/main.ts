// A `post` callback that writes starts another round: `pre` watchers run again before further `post`
// watchers.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const source = ref<i32>(0);
const derived = ref<i32>(0);
watch(source, (value) => console.log("pre source", value));
watch(derived, (value) => console.log("pre derived", value));
watch(
  source,
  (value) => {
    console.log("post source", value);
    derived.value = value * 2;
  },
  { flush: "post" },
);
watch(derived, (value) => console.log("post derived", value), { flush: "post" });
watch(source, (value) => console.log("post last", value), { flush: "post" });

export function case_write(): i32 {
  source.value = 1;
  return derived.value;
}

export function case_state(): i32 {
  return derived.value;
}
