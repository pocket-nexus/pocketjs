// A computed value with a setter. A write calls the setter, and the value follows from the refs the
// setter wrote.
import { computed, ref, watch } from "vue";
import { idiv, type i32 } from "@pocketjs/framework/vue-vapor/std";

const celsius = ref<i32>(0);
const fahrenheit = computed({
  get: () => idiv(celsius.value * 9, 5) + 32,
  set: (value: i32) => {
    console.log("set", value);
    celsius.value = idiv((value - 32) * 5, 9);
  },
});
const first = ref("ada");
const last = ref("lovelace");
const full = computed<string>({
  get: () => `${first.value} ${last.value}`,
  set(text) {
    const parts = text.split(" ");
    first.value = parts[0] ?? "";
    last.value = parts[1] ?? "";
  },
});
const limited = computed<i32>({
  get: () => celsius.value,
  set: (value) => {
    celsius.value = Math.min(value, 50);
  },
});

watch(fahrenheit, (value, old) => console.log("fahrenheit", value, old));
watch(full, (value, old) => console.log("full", value, old));

export function case_write(): i32[] {
  fahrenheit.value = 212;
  return [celsius.value, fahrenheit.value];
}

// The setter runs for an equal value too. The ref it writes is unchanged.
export function case_write_of_the_same_value(): void {
  fahrenheit.value = 212;
}

export function case_setter_writes_two_refs(): string {
  full.value = "grace hopper";
  return `${last.value}, ${first.value}`;
}

// A write returns no value: the read gives what the getter computes.
export function case_setter_changes_the_value(): i32 {
  limited.value = 80;
  return limited.value;
}

export function case_compound_assignment(): i32 {
  limited.value -= 20;
  return celsius.value;
}
