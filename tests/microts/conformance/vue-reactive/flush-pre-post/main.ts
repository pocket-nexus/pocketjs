// `pre` watchers run before `post` watchers, whatever their order of creation.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(count, (value) => console.log("post 1", value), { flush: "post" });
watchEffect(() => console.log("post effect", count.value), { flush: "post" });
watch(count, (value) => console.log("pre 1", value));
watch(count, (value) => console.log("sync", value), { flush: "sync" });
watch(count, (value) => console.log("pre 2", value), { flush: "pre" });

export function case_write(): void {
  count.value = 1;
  console.log("handler");
}

export function case_two_writes(): void {
  count.value = 2;
  count.value = 3;
}
