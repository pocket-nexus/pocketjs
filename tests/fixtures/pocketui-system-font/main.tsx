import { createSignal, Show } from "solid-js";
import { mountPocketUI, RichText, Text, VStack } from "@pocketjs/framework/ui";

// Spelled out, so that no literal of the source holds the characters.
const han = String.fromCodePoint(0x4e2d, 0x6587);

function App() {
  const [shown, show] = createSignal(false);
  (globalThis as { __show?: () => void }).__show = () => show(true);
  return (
    <VStack padding={16}>
      <Text>Before</Text>
      <Show when={shown()}>
        <Text>{`${han} text`}</Text>
        <RichText spans={[{ text: `${han} plain ` }, { text: han, role: "strong" }, { text: ` ${han}`, ground: "code" }]} />
      </Show>
    </VStack>
  );
}

mountPocketUI({ children: () => <App /> });
