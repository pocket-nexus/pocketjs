// A computed value that returns an element of a reactive array is a second name of the element. A
// write through it changes the array and runs the effects that read the field.
import { computed, ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Task {
  id: i32;
  label: string;
}

const tasks = ref<Task[]>([
  { id: 1, label: "one" },
  { id: 2, label: "two" },
]);
const selectedId = ref<i32>(1);
const selected = computed(() => tasks.value.find((task) => task.id === selectedId.value));

watchEffect(() => console.log("all", tasks.value.map((task) => task.label).join()));
watchEffect(() => console.log("label", selected.value?.label));
watch(selected, (task, old) => console.log("selected", task?.id, old?.id));

export function case_select(): string | undefined {
  selectedId.value = 2;
  return selected.value?.label;
}

// The element is the same object, so the watcher of `selected` does not run.
export function case_write_the_element(): string {
  tasks.value[1]!.label = "TWO";
  return selected.value!.label;
}

export function case_write_through_the_computed_value(): string {
  selected.value!.label = "zwei";
  return tasks.value[1]!.label;
}

export function case_remove_the_element(): boolean {
  tasks.value.splice(1, 1);
  return selected.value === undefined;
}
