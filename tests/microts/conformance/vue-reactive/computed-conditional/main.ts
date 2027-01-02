// A computed value depends on what its last computation read.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const useFirst = ref(true);
const first = ref<i32>(1);
const second = ref<i32>(100);
const chosen = computed(() => {
  console.log("compute");
  return useFirst.value ? first.value : second.value;
});

export function case_read(): i32 {
  return chosen.value;
}

export function case_write_of_the_unread_branch(): i32 {
  second.value = 200;
  return chosen.value;
}

export function case_switch(): i32 {
  useFirst.value = false;
  return chosen.value;
}

export function case_write_of_the_old_branch(): i32 {
  first.value = 2;
  return chosen.value;
}

export function case_write_of_the_new_branch(): i32 {
  second.value = 300;
  return chosen.value;
}
