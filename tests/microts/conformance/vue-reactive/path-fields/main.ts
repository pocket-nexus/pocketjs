// An effect depends on the fields it read. A write to another field does not run it.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Player {
  name: string;
  score: i32;
  position: { x: i32; y: i32 };
}

const player = ref<Player>({ name: "ada", score: 0, position: { x: 0, y: 0 } });
watchEffect(() => console.log("name", player.value.name));
watchEffect(() => console.log("score", player.value.score));
watchEffect(() => console.log("x", player.value.position.x));

export function case_one_field(): void {
  player.value.score += 10;
}

export function case_unread_field(): i32 {
  player.value.position.y = 5;
  return player.value.position.y;
}

export function case_nested_field(): void {
  player.value.position.x = 1;
}

// The effect of `x` read `position`, which is another object now. The value of `x` is equal.
export function case_replace_the_nested_object(): void {
  player.value.position = { x: 1, y: 9 };
}

// Every effect read `player.value`.
export function case_replace_the_root(): void {
  player.value = { name: "ada", score: 10, position: { x: 1, y: 9 } };
}
