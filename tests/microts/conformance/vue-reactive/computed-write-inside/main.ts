// A computation may write another ref. The write happens when the value is computed, and the watchers
// of that ref run in the flush.
import { computed, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const query = ref("");
const searches = ref<i32>(0);
const attempts = ref<i32>(0);
const result = computed(() => {
  searches.value = query.value.length;
  return `result of ${query.value}`;
});
// The computation reads the ref it writes.
const counted = computed(() => {
  attempts.value += 1;
  return query.value.length;
});
watch(searches, (value, old) => console.log("searches", value, old));
watch(attempts, (value, old) => console.log("attempts", value, old));

export function case_read(): string {
  query.value = "abc";
  const text = result.value;
  return `${text}: ${searches.value}`;
}

export function case_not_read(): i32 {
  query.value = "abcdef";
  return searches.value;
}

export function case_writes_what_it_reads(): i32[] {
  const length = counted.value;
  return [length, attempts.value];
}

export function case_read_again(): i32[] {
  const length = counted.value;
  return [length, attempts.value];
}
