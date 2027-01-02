// `watchPostEffect` and `watchSyncEffect` are `watchEffect` with a flush option.
import { ref, watchEffect, watchPostEffect, watchSyncEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watchPostEffect(() => console.log("post", count.value));
watchSyncEffect(() => console.log("sync", count.value));
watchEffect(() => console.log("pre", count.value));
console.log("loaded");

export function case_write(): void {
  count.value = 1;
  console.log("handler");
}
