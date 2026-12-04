import { Text, View } from "@pocketjs/framework/solid/components";
import { onCleanup, onMount } from "@pocketjs/framework/solid/lifecycle";
import { createCard } from "./Card";

export default function Card(props: { label: string; onDone: () => void }) {
  const { load, release } = createCard(props.label);
  onMount(() => load());
  onCleanup(() => release());
  return <View><View focusable onPress={() => props.onDone()}><Text>{props.label}</Text></View></View>;
}
