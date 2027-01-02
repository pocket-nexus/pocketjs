// `toRef` makes a ref of one property of a reactive object: reads and writes go to the object.
import { reactive, ref, toRef, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Config {
  volume: i32;
  name: string;
  limit?: i32;
}

const config = reactive<Config>({ volume: 5, name: "a" });
const volume = toRef(config, "volume");
const limit = toRef(config, "limit", 100);
const count = ref<i32>(1);
const doubled = toRef(() => count.value * 2);
watchEffect(() => console.log("volume", volume.value));
watchEffect(() => console.log("object", config.volume));
watchEffect(() => console.log("doubled", doubled.value));

export function case_write_the_ref(): i32 {
  volume.value = 6;
  return config.volume;
}

export function case_write_the_object(): i32 {
  config.volume = 7;
  return volume.value;
}

export function case_write_another_property(): void {
  config.name = "b";
}

// A `toRef` of a function is a getter without a cache.
export function case_getter(): i32 {
  count.value = 4;
  return doubled.value;
}

export function case_default_value(): i32[] {
  const absent = limit.value;
  config.limit = 3;
  return [absent, limit.value];
}
