// `toValue` reads a ref, calls a function, and returns any other value.
import { computed, ref, toValue } from "vue";
import type { MaybeRefOrGetter } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

function useSum(a: MaybeRefOrGetter<i32>, b: MaybeRefOrGetter<i32>) {
  return computed(() => toValue(a) + toValue(b));
}

const count = ref<i32>(1);
const withValue = useSum(count, 10);
const withGetter = useSum(() => count.value * 100, count);

export function case_read(): i32[] {
  return [withValue.value, withGetter.value];
}

export function case_write(): i32[] {
  count.value = 2;
  return [withValue.value, withGetter.value];
}
