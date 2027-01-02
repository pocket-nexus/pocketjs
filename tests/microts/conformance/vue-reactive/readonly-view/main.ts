// `readonly` gives a view that is read and tracked as the source. Only the owner writes.
import { reactive, readonly, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  lives: i32;
  log: string[];
}

function useScore() {
  const score = ref<i32>(0);
  const state = reactive<State>({ lives: 3, log: [] });
  const win = (points: i32): void => {
    score.value += points;
    state.log.push(`+${points}`);
  };
  return { score: readonly(score), state: readonly(state), win };
}

const { score, state, win } = useScore();
watchEffect(() => console.log("score", score.value));
watchEffect(() => console.log("log", state.log.length));

export function case_win(): i32 {
  win(5);
  win(7);
  return score.value;
}

export function case_read(): string {
  return `${state.lives} ${state.log.join()}`;
}
