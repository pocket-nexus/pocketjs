// The comparison is `Object.is` in every place: a field, an element, the result of a computed value and
// of the source function of `watch`. NaN is equal to itself, and 0 and -0 differ.
import { computed, ref, watch, watchEffect } from "vue";
import type { f64 } from "@pocketjs/framework/vue-vapor/std";

const input = ref<f64>(1);
const state = ref<{ level: f64 }>({ level: 0 });
const samples = ref<f64[]>([NaN, 0]);
const root = computed(() => Math.sqrt(input.value));
const signed = computed(() => (input.value > 0 ? 0 : -0));
watchEffect(() => console.log("root", root.value));
watchEffect(() => console.log("1 / signed", 1 / signed.value));
watchEffect(() => console.log("1 / level", 1 / state.value.level));
watchEffect(() => console.log("1 / samples", samples.value.map((sample) => 1 / sample).join()));
watch(
  () => state.value.level * 1,
  (value, old) => console.log("watch", 1 / value, 1 / old),
);

export function case_computed_nan_and_negative_zero(): void {
  input.value = -4;
}

export function case_computed_nan_again(): void {
  input.value = -9;
}

export function case_field_negative_zero(): void {
  state.value.level = -0;
}

export function case_field_nan(): void {
  state.value.level = NaN;
}

export function case_field_nan_again(): void {
  state.value.level = NaN;
}

export function case_element_nan_again(): void {
  samples.value[0] = NaN;
}

export function case_element_negative_zero(): void {
  samples.value[1] = -0;
}
