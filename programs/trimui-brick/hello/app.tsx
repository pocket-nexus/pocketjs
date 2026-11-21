import { createSignal, For } from "solid-js";
import { Text, View } from "@pocketjs/framework/components";
import { onFrame } from "@pocketjs/framework/lifecycle";
import { BTN } from "@pocketjs/framework/input";

// Button labels in the Brick's layout, one row each: D-pad, face buttons
// (positional, CIRCLE = printed A), shoulders and Select/Start.
const ROWS: readonly (readonly [string, number])[][] = [
  [["UP", BTN.UP], ["DOWN", BTN.DOWN], ["LEFT", BTN.LEFT], ["RIGHT", BTN.RIGHT]],
  [["CROSS", BTN.CROSS], ["CIRCLE", BTN.CIRCLE], ["SQUARE", BTN.SQUARE], ["TRIANGLE", BTN.TRIANGLE]],
  [["L1", BTN.LTRIGGER], ["R1", BTN.RTRIGGER], ["SELECT", BTN.SELECT], ["START", BTN.START]],
];

export default function App() {
  const [held, setHeld] = createSignal(0);
  // onFrame gets the held mask every frame, so a label clears on release.
  onFrame((buttons) => setHeld(buttons));
  return (
    <View class="w-full h-full flex-col bg-slate-950 items-center justify-center gap-4">
      <Text class="text-lg text-white font-bold">PocketJS on the Brick</Text>
      <Text class="text-sm text-slate-400">Hold a button. Menu quits.</Text>
      <For each={ROWS}>
        {(row) => (
          <View class="flex-row gap-2">
            <For each={row}>
              {([label, mask]) => (
                <View class={held() & mask ? "w-24 h-10 rounded-lg bg-blue-600 items-center justify-center" : "w-24 h-10 rounded-lg bg-slate-800 items-center justify-center"}>
                  <Text class="text-sm text-white">{label}</Text>
                </View>
              )}
            </For>
          </View>
        )}
      </For>
    </View>
  );
}
