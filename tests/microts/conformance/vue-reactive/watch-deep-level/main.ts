// `deep` with a number sees writes down to that level.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Node {
  value: i32;
  child: { value: i32; leaf: { value: i32 } };
}

const root = ref<Node>({ value: 0, child: { value: 0, leaf: { value: 0 } } });
watch(root, () => console.log("level 1"), { deep: 1 });
watch(root, () => console.log("level 2"), { deep: 2 });
watch(root, () => console.log("all levels"), { deep: true });

export function case_level_1(): void {
  root.value.value = 1;
}

export function case_level_2(): void {
  root.value.child.value = 1;
}

export function case_level_3(): void {
  root.value.child.leaf.value = 1;
}
