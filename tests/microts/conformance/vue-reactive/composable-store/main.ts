// Two users of a store see one state.
import { watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";
import { useCart } from "./store.ts";

const shop = useCart();
const header = useCart();
watchEffect(() => console.log("header", header.total.value));
watchEffect(() => console.log("products", header.lines.value.map((line) => line.product).join()));

export function case_add(): i32 {
  shop.add("tea", 3);
  shop.add("cup", 10);
  return header.total.value;
}

export function case_add_again(): i32 {
  shop.add("tea", 3);
  return header.lines.value[0]!.amount;
}

export function case_remove(): i32 {
  header.remove("cup");
  return shop.total.value;
}
