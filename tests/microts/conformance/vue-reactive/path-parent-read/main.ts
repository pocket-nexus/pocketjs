// An effect that read an object and none of its fields does not run when a field is written.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface User {
  name: string;
  visits: i32;
}

const session = ref<{ user: User | undefined }>({ user: undefined });
const queue = ref<User[]>([]);
watchEffect(() => console.log("signed in", session.value.user !== undefined));
watchEffect(() => console.log("waiting", queue.value.length));

export function case_sign_in(): void {
  session.value.user = { name: "ada", visits: 0 };
}

export function case_write_below_the_object(): string {
  session.value.user!.name = "grace";
  session.value.user!.visits += 1;
  return session.value.user!.name;
}

export function case_replace_the_object(): void {
  session.value.user = { name: "alan", visits: 1 };
}

export function case_append(): void {
  queue.value.push({ name: "a", visits: 0 });
}

// The effect read the length only.
export function case_write_below_an_element(): i32 {
  queue.value[0]!.visits = 7;
  return queue.value[0]!.visits;
}
