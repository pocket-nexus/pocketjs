// A ref of a union of literals, and a ref of a discriminated union that is replaced.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

type Mode = "idle" | "busy" | "done";
type Load = { kind: "empty" } | { kind: "loading"; progress: i32 } | { kind: "ready"; text: string };

const mode = ref<Mode>("idle");
const load = ref<Load>({ kind: "empty" });

const label = computed(() => {
  const state = load.value;
  switch (state.kind) {
    case "empty":
      return "nothing";
    case "loading":
      return `${state.progress}%`;
    case "ready":
      return state.text;
  }
});

watchEffect(() => console.log("mode", mode.value));
watchEffect(() => console.log("label", label.value));

export function case_next_mode(): Mode {
  mode.value = mode.value === "idle" ? "busy" : "done";
  return mode.value;
}

export function case_start(): string {
  load.value = { kind: "loading", progress: 0 };
  return label.value;
}

export function case_progress_in_place(): void {
  if (load.value.kind === "loading") load.value.progress += 40;
}

export function case_finish(): void {
  load.value = { kind: "ready", text: "hello" };
}

// A new object with the same content: the computed value is equal and the effect does not run.
export function case_same_content(): void {
  load.value = { kind: "ready", text: "hello" };
}
