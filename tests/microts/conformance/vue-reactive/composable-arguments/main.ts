// A composable takes a ref, or a function that reads one, and follows its changes.
import { computed, ref, watch } from "vue";
import type { Ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

function useDouble(source: Ref<i32>) {
  return computed(() => source.value * 2);
}

function useLast(read: () => string, size: i32) {
  const entries = ref<string[]>([]);
  watch(
    read,
    (value) => {
      entries.value.push(value);
      if (entries.value.length > size) entries.value.shift();
    },
    { immediate: true },
  );
  return entries;
}

const count = ref<i32>(1);
const name = ref("a");
const double = useDouble(count);
const last = useLast(() => `${name.value}${double.value}`, 2);

export function case_ref(): i32 {
  count.value = 4;
  return double.value;
}

export function case_state_after_it(): string {
  return last.value.join();
}

export function case_both(): i32 {
  count.value = 5;
  name.value = "b";
  return last.value.length;
}

export function case_state(): string {
  return last.value.join();
}
