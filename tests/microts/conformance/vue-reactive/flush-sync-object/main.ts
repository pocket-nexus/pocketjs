// A `sync` watcher of fields runs inside each field write, also when a function writes its parameter.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Player {
  x: i32;
  y: i32;
}

const player = ref<Player>({ x: 0, y: 0 });
watch(
  () => player.value.x + player.value.y,
  (value) => console.log("sum", value),
  { flush: "sync" },
);

function move(target: Player, by: i32): void {
  target.x += by;
  console.log("between");
  target.y += by;
  console.log("end of move");
}

export function case_parameter(): void {
  move(player.value, 1);
}

export function case_replace(): void {
  player.value = { x: 10, y: 10 };
}
