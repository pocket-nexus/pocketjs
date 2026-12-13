// @title Shenzhen Cruise
import { mount } from "@pocketjs/framework";
import { Image, View, Text } from "@pocketjs/framework/components";
import { BTN } from "@pocketjs/framework/input";
import { onButtonPress, onFrame } from "@pocketjs/framework/lifecycle";
import { createSignal, Show } from "solid-js";
import { clock, command, distance, initial, metres, reading, tenths } from "./cruise.ts";

declare function shenzhenStep(command: number, instruments: ArrayBuffer): void;
declare function shenzhenName(id: number): string;

// One clipped, translated strip per digit. A large font page holds only two
// speed glyphs, so ordinary speed changes used to evict CJK text pages.
function Digit(props: { value: number; night: boolean }) {
  return <View class="w-[25] h-[40] overflow-hidden">
    <Image class="absolute left-0 top-0 w-[256] h-[64]"
      src={props.night ? "../target/generated/digits-night.png" : "../target/generated/digits-day.png"}
      style={{ translateX: -25 * (props.value % 10) }} />
  </View>;
}

function Guide() {
  return <View class="absolute inset-0 bg-[#06112196] items-center justify-center">
    <View class="w-[346] h-[186] rounded-[12px] bg-[#142132] px-[18] pt-[13] flex-col">
      <View class="h-[32] flex-row justify-between items-center">
        <Text class="text-lg text-white">深圳全城巡航</Text>
        <Text class="text-[11px] text-[#91b9ea]">SELECT  返回</Text>
      </View>
      <View class="h-[1] bg-[#344456] mt-[6] mb-[10]" />
      <View class="flex-row">
        <View class="w-[156] flex-col gap-[7]">
          <Text class="text-xs text-white">×    切换 1 / 4 / 12 倍速</Text>
          <Text class="text-xs text-white">□    全市总览 / 导航</Text>
          <Text class="text-xs text-white">△    白天 / 夜间</Text>
          <Text class="text-xs text-white">○    地图缩放</Text>
        </View>
        <View class="flex-col gap-[7]">
          <Text class="text-xs text-white">L / R    上一站 / 下一站</Text>
          <Text class="text-xs text-white">START    暂停 / 继续</Text>
          <Text class="text-xs text-[#94abca]">22 站 · 237 km · 循环模拟</Text>
          <Text class="text-xs text-[#94abca]">仅供演示</Text>
        </View>
      </View>
    </View>
  </View>;
}

function Dashboard() {
  const state = initial();
  const data = new Uint32Array(16);
  const [night, setNight] = createSignal(false);
  const [overview, setOverview] = createSignal(false);
  const [help, setHelp] = createSignal(false);
  const [paused, setPaused] = createSignal(false);
  const [rate, setRate] = createSignal(1);
  const [speed, setSpeed] = createSignal(0);
  const [limit, setLimit] = createSignal(0);
  const [battery, setBattery] = createSignal(0);
  const [red, setRed] = createSignal(0);
  const [turnRoad, setTurnRoad] = createSignal("");
  const [turnDistance, setTurnDistance] = createSignal(0);
  const [destination, setDestination] = createSignal("");
  const [remaining, setRemaining] = createSignal(0);
  const [minutes, setMinutes] = createSignal(0);
  const [district, setDistrict] = createSignal("");
  const [road, setRoad] = createSignal("");
  const [odometer, setOdometer] = createSignal(0);
  const [elapsed, setElapsed] = createSignal(0);
  const [lap, setLap] = createSignal(1);
  const [percent, setPercent] = createSignal(0);

  onButtonPress(BTN.TRIANGLE, () => { if (!state.help) setNight(state.night = !state.night); });
  onButtonPress(BTN.SQUARE, () => { if (!state.help) setOverview(state.overview = !state.overview); });
  onButtonPress(BTN.CIRCLE, () => {
    if (state.help) return;
    if (state.overview) setOverview(state.overview = false);
    else state.zoom = (state.zoom + 1) % 3;
  });
  onButtonPress(BTN.START, () => { if (!state.help) setPaused(state.paused = !state.paused); });
  onButtonPress(BTN.SELECT, () => setHelp(state.help = !state.help));
  onButtonPress(BTN.CROSS, () => {
    if (!state.help) setRate(state.rate = state.rate === 1 ? 4 : state.rate === 4 ? 12 : 1);
  });
  onButtonPress(BTN.RTRIGGER, () => { if (!state.help) state.jump = 1; });
  onButtonPress(BTN.LTRIGGER, () => { if (!state.help) state.jump = 2; });

  // Read UTF-8 names on change. Distance text and the other components
  // keep their nodes as the native scene scrolls beneath them.
  function update() {
    const oldTurn = data[4], oldStop = data[6], oldDistrict = data[9], oldRoad = data[10];
    shenzhenStep(command(state), data.buffer);
    state.jump = 0;
    setSpeed(data[0]!);
    setLimit(data[1]!);
    setBattery(data[2]!);
    setRed(data[3]!);
    if (oldTurn !== data[4]) setTurnRoad(shenzhenName(data[4]!));
    setTurnDistance(reading(data[5]!));
    if (oldStop !== data[6]) setDestination(shenzhenName(data[6]!));
    setRemaining(reading(data[7]!));
    setMinutes(data[8]!);
    if (oldDistrict !== data[9]) setDistrict(shenzhenName(data[9]!));
    if (oldRoad !== data[10]) setRoad(shenzhenName(data[10]!));
    setOdometer(((data[11]! + 50) / 100) | 0);
    setElapsed(data[13]!);
    setLap(data[14]!);
    setPercent((data[11]! * 100 / data[12]!) | 0);
  }
  data.fill(0xffffffff);
  update();
  onFrame(update);
  const total = ((data[12]! + 500) / 1000) | 0;
  const count = data[15]!;

  return <View class="w-full h-full" debugName="Shenzhen">
    <Text class={night() ? "absolute left-[119] top-[5] w-[40] text-right text-2xs text-white"
      : "absolute left-[119] top-[5] w-[40] text-right text-2xs text-[#111822]"}>{battery()}%</Text>
    <View class="absolute left-[51] top-[24] w-[92] h-[40] flex-row justify-center">
      <Show when={speed() >= 100}><Digit value={(speed() / 100) | 0} night={night()} /></Show>
      <Show when={speed() >= 10}><Digit value={(speed() / 10) | 0} night={night()} /></Show>
      <Digit value={speed()} night={night()} />
    </View>
    <Text class="absolute left-[16] top-[41] w-[30] text-center text-sm text-[#161d25]">{limit()}</Text>
    <Text class={night() ? "absolute left-[133] top-[61] w-[56] text-center text-2xs text-[#59a7ff]"
      : "absolute left-[133] top-[61] w-[56] text-center text-2xs text-[#006bfa]"}>{paused() ? "已暂停" : "自动驾驶"}</Text>
    <Show when={red() > 0}>
      <Text class="absolute left-[62] top-[77] w-[70] text-center text-xs text-[#ef4341]">{red()} s</Text>
    </Show>

    <Show when={overview()} fallback={
      <View class="absolute left-[238] top-[10] w-[103] h-[46] flex-col overflow-hidden">
        <View class="h-[24] flex-row items-center gap-[4]">
          <Text class={night() ? "text-lg text-white" : "text-lg text-[#131b26]"}>{turnDistance() < 995
            ? metres(turnDistance()) : tenths(((turnDistance() + 50) / 100) | 0)}</Text>
          <Text class={night() ? "text-[11px] text-white" : "text-[11px] text-[#131b26]"}>
            {turnDistance() < 995 ? "米" : "公里"}
          </Text>
        </View>
        <Text class={night() ? "text-xs text-[#d0ddeb]" : "text-xs text-[#394957]"}>{turnRoad()}</Text>
      </View>
    }>
      <Text class={night() ? "absolute left-[205] top-[7] text-sm text-white"
        : "absolute left-[205] top-[7] text-sm text-[#111b27]"}>深圳全城巡航</Text>
      <Text class={night() ? "absolute left-[205] top-[26] text-[11px] text-[#c4d4e6]"
        : "absolute left-[205] top-[26] text-[11px] text-[#415367]"}>{`第 ${lap()} 圈  ·  ${count} 站  ·  ${total} km`}</Text>
      <Text class={night() ? "absolute left-[369] top-[12] w-[57] text-right text-lg text-white"
        : "absolute left-[369] top-[12] w-[57] text-right text-lg text-[#111b27]"}>{percent()}%</Text>
    </Show>
    <Text class={night() ? "absolute left-[229] top-[196] w-[107] text-sm text-white"
      : "absolute left-[229] top-[196] w-[107] text-sm text-[#131b26]"}>{destination()}</Text>
    <Text class={night() ? "absolute left-[212] top-[216] text-[11px] text-[#cddbec]"
      : "absolute left-[212] top-[216] text-[11px] text-[#415062]"}>{`${distance(remaining())}   ·   约 ${minutes()} 分钟`}</Text>
    <Text class="absolute left-[42] top-[250] text-[11px] text-[#c0cad7]">{road().length > 7 ? district() : `深圳 · ${district()}`}</Text>
    <Text class="absolute left-[87] top-[250] w-[99] text-right text-[11px] text-white">{road()}</Text>
    <Text class="absolute left-[219] top-[250] text-[11px] text-white">全城巡航</Text>
    <Text class="absolute left-[305] top-[251] w-[79] text-center text-2xs text-[#d0dbea]">{`${tenths(odometer())} / ${total} km`}</Text>
    <Text class="absolute left-[391] top-[250] w-[46] text-center text-[11px] text-[#bbcee3]">{paused() ? "暂停" : `模拟 ${rate()}×`}</Text>
    <Text class="absolute left-[436] top-[248] w-[40] text-center text-sm text-white">{clock(elapsed())}</Text>
    <Show when={help()}><Guide /></Show>
  </View>;
}

mount(Dashboard);
