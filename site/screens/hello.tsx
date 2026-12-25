// The component behind the homepage's to-scale row: one source, drawn by the
// WebAssembly core at every screen's own pixels (site/screens/render.ts).
// The renderer puts the screen's facts on globalThis before the bundle runs.
import { mount } from "@pocketjs/framework/solid";
import { Text, View } from "@pocketjs/framework/solid/components";
import { For, Show } from "solid-js";
interface Facts { name: string; w: number; h: number; specs: [string, string][]; ink?: boolean; round?: boolean; fill: number }
const d = (globalThis as unknown as { __screen: Facts }).__screen;
const tiny = d.w < 190 || d.h < 150, wide = !tiny && d.w > d.h * 1.25, small = !tiny && Math.min(d.w, d.h) < 250;
const ink = !!d.ink;
function Hello() {
  return (
    <View class="flex-col gap-1">
      <Text class={ink ? "text-sm text-[#333333]" : "text-sm text-[#ffffffcc]"}>Hello from</Text>
      <Text class={ink ? (small ? "text-2xl font-bold text-black" : "text-4xl font-bold text-black") : small ? "text-2xl font-bold text-white" : "text-4xl font-bold text-white"}>{d.name}</Text>
    </View>
  );
}
function Panel() {
  return (
    <View class={ink ? "flex-1 flex-col justify-between rounded-xl p-4 bg-white border border-slate-800" : "flex-1 flex-col justify-between rounded-xl p-4 bg-gradient-to-b from-[#ff5f9e] to-[#ff9a52]"}>
      <Hello />
      <View class={ink ? "w-full h-3 rounded-md bg-[#dddddd]" : "w-full h-3 rounded-md bg-[#ffffff44]"}>
        <View class={ink ? "h-3 rounded-md bg-[#222222]" : "h-3 rounded-md bg-[#ffd23f]"} style={{ width: Math.round(d.fill * (wide ? d.w * 0.4 : d.w - 56)) }} />
      </View>
    </View>
  );
}
function Rows() {
  return (
    <View class="flex-1 flex-col gap-2">
      <For each={d.specs.slice(0, small ? 2 : 4)}>{([k, v], i) => (
        <View class={ink ? "flex-1 rounded-xl px-3 flex-row items-center justify-between bg-white border border-slate-400" : "flex-1 rounded-xl px-3 flex-row items-center justify-between bg-[#211e2d]"}>
          <View class="flex-row items-center gap-2">
            <View class={ink ? "w-2 h-2 rounded-full bg-[#222222]" : i() === 0 ? "w-2 h-2 rounded-full bg-[#3fd0e8]" : i() === 1 ? "w-2 h-2 rounded-full bg-[#ffd23f]" : i() === 2 ? "w-2 h-2 rounded-full bg-[#ff5f9e]" : "w-2 h-2 rounded-full bg-[#a98bff]"} />
            <Text class={ink ? "text-sm text-[#444444]" : "text-sm text-[#a9a3b8]"}>{k}</Text>
          </View>
          <Text class={ink ? "text-sm font-bold text-black" : "text-sm font-bold text-white"}>{v}</Text>
        </View>)}</For>
    </View>
  );
}
function App() {
  return (
    <Show when={!tiny} fallback={
      <View class="w-full h-full flex-col items-center justify-center gap-1 bg-gradient-to-b from-[#ff5f9e] to-[#ff9a52]">
        <Text class="text-xs text-[#ffffffcc]">Hello from</Text>
        <Text class="text-lg font-bold text-white">{d.name}</Text>
      </View>}>
      <Show when={!d.round} fallback={
        <View class="w-full h-full flex-col items-center justify-center gap-1 bg-gradient-to-b from-[#ff5f9e] to-[#ff9a52]">
          <Text class="text-sm text-[#ffffffcc]">Hello from</Text>
          <Text class="text-2xl font-bold text-white">{d.name}</Text>
          <Text class="text-xs text-[#ffffffcc]">{d.specs[0]![1]}</Text>
        </View>}>
        <View class={wide ? (ink ? "w-full h-full flex-row gap-3 p-3 bg-[#f4f4f4]" : "w-full h-full flex-row gap-3 p-3 bg-[#100e17]") : ink ? "w-full h-full flex-col gap-3 p-3 bg-[#f4f4f4]" : "w-full h-full flex-col gap-3 p-3 bg-[#100e17]"}>
          <Panel />
          <Rows />
        </View>
      </Show>
    </Show>
  );
}
mount(() => <App />);
