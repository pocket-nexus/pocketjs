// State at the level of a module is shared by everything that imports it.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Line {
  product: string;
  amount: i32;
  price: i32;
}

const lines = ref<Line[]>([]);
const total = computed(() => lines.value.reduce((sum, line) => sum + line.amount * line.price, 0));

export function useCart() {
  function add(product: string, price: i32): void {
    const line = lines.value.find((candidate) => candidate.product === product);
    if (line) line.amount += 1;
    else lines.value.push({ product, amount: 1, price });
  }
  function remove(product: string): void {
    lines.value = lines.value.filter((line) => line.product !== product);
  }
  return { lines, total, add, remove };
}
