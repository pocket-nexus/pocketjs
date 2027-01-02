// An instance of a class in a ref is reactive: a method reads and writes the fields as the state.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

class Timer {
  seconds: i32 = 0;
  running = false;
  laps: i32[] = [];

  get text(): string {
    return `${Math.floor(this.seconds / 60)}:${this.seconds % 60}`;
  }

  start(): void {
    this.running = true;
  }

  tick(by: i32): void {
    if (this.running) this.seconds += by;
  }

  lap(): void {
    this.laps.push(this.seconds);
  }
}

const timer = ref(new Timer());
watchEffect(() => console.log("text", timer.value.text));
watchEffect(() => console.log("laps", timer.value.laps.join()));

export function case_not_running(): i32 {
  timer.value.tick(5);
  return timer.value.seconds;
}

// The effects did not read `running`.
export function case_start(): boolean {
  timer.value.start();
  return timer.value.running;
}

export function case_tick(): string {
  timer.value.tick(50);
  timer.value.tick(15);
  return timer.value.text;
}

export function case_lap(): void {
  timer.value.lap();
}

export function case_replace(): void {
  timer.value = new Timer();
}
