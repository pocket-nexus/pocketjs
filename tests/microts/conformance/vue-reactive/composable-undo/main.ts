// An undo stack: a watcher stores the old value of every change, and a handler puts it back.
import { computed, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const value = ref<i32>(0);
const past = ref<i32[]>([]);
const canUndo = computed(() => past.value.length > 0);
let restoring = false;
watch(value, (_now, old) => {
  if (restoring) restoring = false;
  else past.value.push(old);
});
watch(canUndo, (can) => console.log("can undo", can));

export function case_first_change(): void {
  value.value = 1;
}

export function case_second_change(): void {
  value.value = 2;
  value.value = 3;
}

export function case_undo(): i32 {
  const old = past.value.pop();
  if (old !== undefined) {
    restoring = true;
    value.value = old;
  }
  return value.value;
}

export function case_undo_again(): i32 {
  const old = past.value.pop();
  if (old !== undefined) {
    restoring = true;
    value.value = old;
  }
  return value.value;
}

export function case_nothing_left(): string {
  return `${canUndo.value} ${past.value.length}`;
}
