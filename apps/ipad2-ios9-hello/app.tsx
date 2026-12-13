import { createSignal } from "solid-js";
import { Text, View } from "@pocketjs/framework/components";
import { reportAppAction } from "@pocketjs/framework/host";

export default function App() {
  const [count, setCount] = createSignal(0);

  function increment() {
    const next = count() + 1;
    setCount(next);
    reportAppAction("hello.tap", next);
  }

  return (
    <View class="w-[1024] h-[768] flex-col items-center justify-center gap-6 bg-[#FAFAFA]">
      <View class="w-[520] p-8 rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] flex-col items-center gap-4">
        <Text class="text-2xl font-bold text-[#18181B]">PocketJS on iPad 2 (iOS 9.3.5)</Text>
        <Text class="text-base text-[#52525B]">
          1024x768 @1 landscape · GLES 1.1 · UIKit takeover
        </Text>
        <Text class="text-xl font-bold text-[#2563EB]">{`Taps: ${count()}`}</Text>
        <View
          debugName="HelloButton"
          class="w-[220] h-[48] rounded-lg items-center justify-center bg-[#2563EB] active:bg-[#1D4ED8]"
          focusable
          onPress={increment}
        >
          <Text class="text-base font-bold text-[#FFFFFF]">Tap me</Text>
        </View>
      </View>
    </View>
  );
}
