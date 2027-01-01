// `watch` of a ref sees the replacement of the object. With `deep` it sees every write below it.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Settings {
  volume: i32;
  display: { bright: boolean };
  tags: string[];
}

const settings = ref<Settings>({ volume: 1, display: { bright: false }, tags: [] });
watch(settings, (value) => console.log("replaced", value.volume));
watch(settings, (value) => console.log("deep", value.volume, value.display.bright, value.tags.length), { deep: true });

export function case_write_a_field(): void {
  settings.value.volume = 2;
}

export function case_write_a_nested_field(): void {
  settings.value.display.bright = true;
}

export function case_append(): void {
  settings.value.tags.push("a");
}

export function case_same_value(): void {
  settings.value.volume = 2;
}

export function case_several_writes(): void {
  settings.value.volume = 3;
  settings.value.display = { bright: false };
  settings.value.tags[0] = "b";
}

export function case_replace(): void {
  settings.value = { volume: 9, display: { bright: true }, tags: ["x", "y"] };
}
