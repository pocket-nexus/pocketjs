import { createSignal } from "solid-js";
import { Screen, Text, View, useViewport, type NodeMirror } from "@pocketjs/framework/components";
import { createGesture } from "@pocketjs/framework/gesture";
import { BTN } from "@pocketjs/framework/input";
import { onButtonPress } from "@pocketjs/framework/lifecycle";
import { Canvas, useScene } from "@pocketjs/framework/mote";

export function OceanAtlas() {
  const { w, h } = useViewport()();
  const cx = w / 2, cy = h / 2;
  let viewport: NodeMirror | undefined;
  const [pitch, setPitch] = createSignal(0);
  const [yaw, setYaw] = createSignal(0);
  const reef = useScene("reef", { pitch, yaw });
  createGesture({
    region: { node: () => viewport },
    onPanMove({ fdx, fdy }) {
      setPitch((p) => Math.max(-1, Math.min(1, p + fdy * 0.009)));
      setYaw((y) => y + fdx * 0.009);
    },
    onTap() {
      setPitch(0);
      setYaw(0);
      reef.seek(0);
    },
  });
  const toggle = () => (reef.playing() ? reef.pause() : reef.play());
  onButtonPress(BTN.CROSS, toggle);
  return (
    <Screen class="relative w-full h-full overflow-hidden bg-[#06192a]">
      <View class="absolute flex-col items-center" style={{ insetL: 0, insetT: 18, width: w }}>
        <Text class="text-sm font-bold text-[#63e4d9]">OCEAN ATLAS</Text>
        <Text class="text-4xl font-bold text-white">Orca</Text>
      </View>
      <View
        ref={(node) => {
          viewport = node;
        }}
        class="absolute overflow-hidden"
        style={{ insetL: cx - 176, insetT: cy - 144, width: 352, height: 264 }}
      >
        {/* Source rows 40..232 at 256 px. Integral texel edges allow an EPIC blit. */}
        <Canvas scene={reef} class="absolute" style={{ insetL: 0, insetT: -55, width: 352, height: 352 }} />
        <View
          class="absolute flex-row items-center justify-center bg-[#072f50]"
          style={{ insetL: 15, insetT: 15, width: 82, height: 27, radius: 13 }}
        >
          <View class="w-2 h-2 mr-2 rounded-full bg-[#68f5d1]" />
          <Text class="text-sm font-bold text-white">{reef.playing() ? "Swim" : "Hold"}</Text>
        </View>
      </View>
      <View
        class="absolute items-center justify-center bg-[#68f5d1] active:bg-[#50cdb1]"
        focusable
        onPress={toggle}
        style={{ insetL: cx - 58, insetT: cy + 97, width: 116, height: 46, radius: 23 }}
      >
        <Text class="text-base font-bold text-[#051d2e]">{reef.playing() ? "Pause" : "Resume"}</Text>
      </View>
      <View class="absolute bg-[#28445a]" style={{ insetL: cx - 128, insetT: cy + 173, width: 256, height: 5 }}>
        <View
          class="bg-[#68f5d1]"
          style={{ width: Math.round((256 * reef.time()) / reef.duration), height: 5 }}
        />
      </View>
      <View class="absolute flex-col items-center" style={{ insetL: 0, insetT: cy + 189, width: w }}>
        <Text class="text-sm text-[#b1cbd5]">
          {reef.time().toFixed(1)} / {reef.duration.toFixed(1)} s
        </Text>
      </View>
    </Screen>
  );
}
