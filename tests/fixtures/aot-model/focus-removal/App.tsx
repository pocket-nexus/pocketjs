import { Show } from "solid-js";
import { ActionHandler, Text, View } from "@pocketjs/framework/solid/components";
import { BTN } from "@pocketjs/framework/input";
import { next, page, reset, toolbar } from "./App";
import Card from "./Card.tsx";

// The pressed node is removed with its page, below one or more elements.
export default function App() {
  return <View>
    <ActionHandler button={BTN.SELECT} onPress={reset} />
    <Show when={page() === 0}><View><View focusable onPress={next}><Text>plain</Text></View></View></Show>
    <Show when={page() === 1}><View><Card label="card" onDone={next} /></View></Show>
    <Show when={page() === 2}><View><Show when={page() < 3}><View focusable onPress={next}><Text>nested</Text></View></Show></View></Show>
    <View focusable onPress={toolbar}><Text>toolbar</Text></View>
  </View>;
}
