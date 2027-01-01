// `toRaw` reads without a dependency and writes without a notification. `markRaw` keeps an object out of
// the reactive state.
import { markRaw, ref, toRaw, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  a: i32;
  b: i32;
}

interface Engine {
  ticks: i32;
}

const state = ref<State>({ a: 0, b: 0 });
const holder = ref({ engine: markRaw<Engine>({ ticks: 0 }) });
watchEffect(() => console.log("a", state.value.a, "b", toRaw(state.value).b));
watchEffect(() => console.log("ticks", holder.value.engine.ticks));

export function case_untracked_field(): void {
  state.value.b = 1;
}

export function case_tracked_field(): void {
  state.value.a = 1;
}

export function case_write_raw(): i32 {
  toRaw(state.value).a = 2;
  return state.value.a;
}

export function case_marked_object(): i32 {
  holder.value.engine.ticks += 1;
  return holder.value.engine.ticks;
}
