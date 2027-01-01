// A reactive array at the root has no `.value`. It is changed in place.
import { reactive, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const scores = reactive<i32[]>([1, 2]);
watchEffect(() => console.log("scores", scores.join()));

export function case_push(): i32 {
  scores.push(3);
  return scores.length;
}

export function case_index(): void {
  scores[0] = 10;
}

export function case_replace_the_content(): void {
  scores.splice(0, scores.length, 7, 8);
}

export function case_clear(): void {
  scores.length = 0;
}
