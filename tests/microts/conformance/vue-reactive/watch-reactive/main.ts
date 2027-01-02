// `watch` of a reactive object is deep without the option. The old and the new value are the object.
import { reactive, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  count: i32;
  nested: { value: i32 };
}

const state = reactive<State>({ count: 0, nested: { value: 0 } });
watch(state, (value, old) => console.log("object", value.count, old.count, value.nested.value));
watch(
  () => state.nested,
  (value) => console.log("nested of a getter", value.value),
);
watch(
  () => state.nested,
  (value) => console.log("nested of a deep getter", value.value),
  { deep: true },
);
watch(state.nested, (value) => console.log("nested object", value.value));

export function case_field(): void {
  state.count = 1;
}

export function case_nested_field(): void {
  state.nested.value = 1;
}

// The last watcher holds the object that was there at its creation.
export function case_replace_nested(): void {
  state.nested = { value: 5 };
}

export function case_write_below_the_new_object(): void {
  state.nested.value = 6;
}
