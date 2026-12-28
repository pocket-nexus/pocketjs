// @title City Cruise
import { mount } from "@pocketjs/framework";
import { Image, View, Text } from "@pocketjs/framework/components";
import { BTN } from "@pocketjs/framework/input";
import { onButtonPress } from "@pocketjs/framework/lifecycle";
import { connectOverlay } from "@pocketjs/framework/overlay-host";
import * as hot from "@pocketjs/framework/hot";
import { createSignal, Show } from "solid-js";
import { clock, distance, label, tenths, type Command, type Update } from "./cruise.ts";

type Node = Parameters<typeof hot.text>[0];

function Guide(props: { city: string; cities: number; language: string; camera: number }) {
  return <View class="absolute inset-0 bg-[#07132399] items-center justify-center">
    <View class="w-[376] h-[214] bg-[#142132] rounded-[14px] px-[18] py-[12] flex-col">
      <View class="h-[29] flex-row items-center justify-between">
        <Text class="text-lg text-white">City Cruise</Text>
        <Text class="text-[11px] text-[#9ec6ff]">SELECT   Close</Text>
      </View>
      <View class="h-[1] bg-[#354759] mt-[6] mb-[11]" />
      <View class="h-[119] flex-row">
        <View class="w-[172] flex-col gap-[6]">
          <Text class="text-xs text-white">×   Speed   1× / 4× / 12×</Text>
          <Text class="text-xs text-white">□   Route overview</Text>
          <Text class="text-xs text-white">△   Day / night</Text>
          <Text class="text-xs text-white">○   Map zoom</Text>
          <Text class="text-xs text-white">L / R   Previous / next stop</Text>
        </View>
        <View class="w-[168] flex-col gap-[6]">
          <Text class="text-xs text-white">↑   Map language</Text>
          <Text class="text-xs text-white">↓   Camera view</Text>
          <Text class="text-xs text-white">{props.cities > 1 ? "← / →   Switch city" : "One city installed"}</Text>
          <Text class="text-xs text-white">START   Pause / resume</Text>
          <Text class="text-xs text-[#93bdef]">Simulation only</Text>
        </View>
      </View>
      <View class="h-[1] bg-[#354759] mb-[8]" />
      <Text class="text-[11px] text-[#b9cae1]">{props.city + "    /    " + props.language + "    /    " + ["Chase", "Rear quarter", "Orbit"][props.camera]}</Text>
    </View>
  </View>;
}

function Dashboard() {
  const [city, setCity] = createSignal("");
  const [cities, setCities] = createSignal(1);
  const [language, setLanguage] = createSignal("");
  const [total, setTotal] = createSignal(0);
  const [count, setCount] = createSignal(0);
  const [english, setEnglish] = createSignal(false);
  const [night, setNight] = createSignal(false);
  const [overview, setOverview] = createSignal(false);
  const [help, setHelp] = createSignal(false);
  const [paused, setPaused] = createSignal(false);
  const [camera, setCamera] = createSignal(0);
  const [rate, setRate] = createSignal(1);
  const [limit, setLimit] = createSignal(0);
  const [battery, setBattery] = createSignal(0);
  const [wait, setWait] = createSignal(0);
  const [turn, setTurn] = createSignal("");
  const [turnDist, setTurnDist] = createSignal(0);
  const [stop, setStop] = createSignal("");
  const [remaining, setRemaining] = createSignal(0);
  const [minutes, setMinutes] = createSignal(0);
  const [district, setDistrict] = createSignal("");
  const [road, setRoad] = createSignal("");
  const [odometer, setOdometer] = createSignal(0);
  const [elapsed, setElapsed] = createSignal(0);
  const [lap, setLap] = createSignal(1);
  const [percent, setPercent] = createSignal(0);
  const [degrees, setDegrees] = createSignal(0);
  let regen: Node, power: Node;
  const [places, setPlaces] = createSignal(1);
  const digits: Node[] = [];
  function Digit(props: { i: number }) {
    return <View class="w-[25] h-[40] overflow-hidden">
      <Image class="absolute left-0 top-0 w-[256] h-[64]"
        nodeRef={(n) => { digits[props.i] = n; }}
        src={night() ? "../target/generated/digits-night.png" : "../target/generated/digits-day.png"} />
    </View>;
  }
  const channel = connectOverlay<Update,Command>((s) => {
    if (s.city !== undefined) {
      setCity(s.city);
      setCities(s.cities!);
      setLanguage(s.language!);
      setTotal(s.km!);
      setCount(s.stops!);
    }
    if (s.rate !== undefined) {
      setRate(s.rate);
      setNight(s.night!);
      setOverview(s.overview!);
      setPaused(s.paused!);
      setHelp(s.help!);
      setEnglish(s.english!);
      setCamera(s.camera!);
    }
    if (s.turn !== undefined) setTurn(label(s.turn, 21));
    if (s.destination !== undefined) setStop(label(s.destination, 16));
    if (s.district !== undefined) setDistrict(label(s.district, 9));
    if (s.road !== undefined) setRoad(label(s.road, 15));
    const t = s.t;
    const speed = t[0];
    setPlaces(speed >= 100 ? 3 : speed >= 10 ? 2 : 1);
    hot.prop(digits[0], "translateX", -25 * (speed % 10));
    if (speed >= 10) hot.prop(digits[1], "translateX", -25 * (((speed / 10) | 0) % 10));
    if (speed >= 100) hot.prop(digits[2], "translateX", -25 * ((speed / 100) | 0));
    setLimit(t[1]);
    setBattery(t[2]);
    setWait(t[3]);
    setTurnDist(t[4]);
    setRemaining(t[5]);
    setMinutes(t[6]);
    setOdometer(t[7]);
    setElapsed(t[8]);
    setLap(t[9]);
    setPercent(t[10]);
    setDegrees(t[11]);
    hot.prop(regen, "scaleX", Math.max(0, -2 * t[12]));
    hot.prop(regen, "translateX", Math.min(0, t[12]));
    hot.prop(power, "scaleX", Math.max(0, 2 * t[12]));
    hot.prop(power, "translateX", Math.max(0, t[12]));
  });
  const bind = (key: number, command: Command) => onButtonPress(key, () => channel.send(command));
  bind(BTN.TRIANGLE, "theme");
  bind(BTN.SQUARE, "map");
  bind(BTN.CIRCLE, "zoom");
  bind(BTN.CROSS, "rate");
  bind(BTN.START, "pause");
  bind(BTN.SELECT, "help");
  bind(BTN.RTRIGGER, "next");
  bind(BTN.LTRIGGER, "previous");
  bind(BTN.UP, "language");
  bind(BTN.DOWN, "camera");
  bind(BTN.LEFT, "cityBack");
  bind(BTN.RIGHT, "cityNext");
  const locale = () => english() ? "EN" : language().toUpperCase();
  const angle = () => Math.abs(degrees());

  return <View class="w-full h-full" debugName="CityCruise">
    <Image class="absolute left-0 top-0 w-[256] h-[128]"
      src={night() ? "../target/generated/dial-night.png" : "../target/generated/dial-day.png"} />
    <Text class={night() ? "absolute left-[118] top-[5] w-[40] text-right text-[11px] text-white"
      : "absolute left-[118] top-[5] w-[40] text-right text-[11px] text-[#111822]"}>{battery()}%</Text>
    <View class="absolute left-[165] top-[10] h-[5] bg-[#0cb87b]" style={{ width: Math.round(battery() * 0.13) }} />
    <View class="absolute left-[97] top-[22] w-[1] h-[1] bg-[#0aaf83]" nodeRef={(n) => { regen = n; }} />
    <View class="absolute left-[97] top-[22] w-[1] h-[1] bg-[#7499c4]" nodeRef={(n) => { power = n; }} />
    <View class="absolute left-[51] top-[24] w-[92] h-[40] flex-row justify-center">
      <Show when={places() >= 3}><Digit i={2} /></Show>
      <Show when={places() >= 2}><Digit i={1} /></Show>
      <Digit i={0} />
    </View>
    <Text class="absolute left-[16] top-[41] w-[30] text-center text-sm text-[#161d25]">{limit()}</Text>
    <Show when={wait() > 0}>
      <Text class="absolute left-[62] top-[77] w-[70] text-center text-xs text-[#ef4341]">{wait()} s</Text>
    </Show>
    <View class="absolute left-[194] top-0 w-[1] h-[242] bg-[#182c431a]" />
    <Show when={overview()} fallback={
      <View class="absolute left-[202] top-[7] w-[183] h-[53]">
        <Image class="absolute left-[-6] top-[-5] w-[256] h-[64]"
          src={night() ? "../target/generated/guide-night.png" : "../target/generated/guide-day.png"} />
        <Image class="absolute left-[7] top-[13] w-[27] h-[27]" src={angle() < 8 ? "../target/generated/ahead.png"
          : angle() < 48 ? (degrees() < 0 ? "../target/generated/exit-left.png" : "../target/generated/exit.png")
          : angle() < 126 ? (degrees() < 0 ? "../target/generated/turn-left.png" : "../target/generated/turn.png")
          : (degrees() < 0 ? "../target/generated/back-left.png" : "../target/generated/back.png")} />
        <Text class={night() ? "absolute left-[39] top-[3] text-lg text-white"
          : "absolute left-[39] top-[3] text-lg text-[#131b26]"}>{distance(turnDist())}</Text>
        <View class="absolute left-[39] top-[28] w-[139] h-[21] overflow-hidden">
          <Text class={night() ? "text-xs text-[#d0ddeb]" : "text-xs text-[#394957]"}>{turn()}</Text>
        </View>
      </View>
    }>
      <Text class={night() ? "absolute left-[205] top-[7] text-sm text-white"
        : "absolute left-[205] top-[7] text-sm text-[#111b27]"}>{city()} Cruise</Text>
      <Text class={night() ? "absolute left-[205] top-[26] text-[11px] text-[#c4d4e6]"
        : "absolute left-[205] top-[26] text-[11px] text-[#415367]"}>{"Lap " + lap() + "   ·   " + count() + " stops   ·   " + total() + " km"}</Text>
      <Text class={night() ? "absolute left-[369] top-[12] w-[57] text-right text-lg text-white"
        : "absolute left-[369] top-[12] w-[57] text-right text-lg text-[#111b27]"}>{percent()}%</Text>
    </Show>
    <View class="absolute left-[202] top-[189] w-[146] h-[46]">
      <Image class="absolute left-[-6] top-[-5] w-[256] h-[64]"
        src={night() ? "../target/generated/arrival-night.png" : "../target/generated/arrival-day.png"} />
      <Image class="absolute left-[8] top-[6] w-[16] h-[16]" src="../target/generated/pin.png" />
      <View class="absolute left-[27] top-[4] w-[114] h-[20] overflow-hidden">
        <Text class={night() ? "text-xs text-white" : "text-xs text-[#131b26]"}>{stop()}</Text>
      </View>
      <Text class={night() ? "absolute left-[10] top-[25] text-[11px] text-[#cddbec]"
        : "absolute left-[10] top-[25] text-[11px] text-[#415062]"}>{distance(remaining()) + "    ·    " + minutes() + " min"}</Text>
    </View>
    <View class={night() ? "absolute left-[442] top-[46] w-[26] h-[15] rounded-[4px] bg-[#222e3e]"
      : "absolute left-[442] top-[46] w-[26] h-[15] rounded-[4px] bg-white"}>
      <Text class={night() ? "w-[26] text-center text-[11px] text-[#b4d7ff]" : "w-[26] text-center text-[11px] text-[#415771]"}>{locale()}</Text>
    </View>
    <Image class="absolute left-[352] top-[226] w-[128] h-[16]"
      src={night() ? "../target/generated/credit-night.png" : "../target/generated/credit-day.png"} />
    <View class="absolute left-0 top-[242] w-[480] h-[30] bg-[#10151d]">
      <Image class="absolute left-[6] top-[4] w-[21] h-[21]" src="../target/generated/ev.png" />
      <View class="absolute left-[34] top-[7] h-[16] w-[1] bg-[#384450]" />
      <Text class="absolute left-[41] top-[8] w-[54] text-[11px] text-[#b9cbd9]">{district()}</Text>
      <Text class="absolute left-[98] top-[8] w-[91] text-right text-[11px] text-white">{road()}</Text>
      <View class="absolute left-[194] top-[7] h-[16] w-[1] bg-[#384450]" />
      <Image class="absolute left-[202] top-[7] w-[16] h-[16]" src="../target/generated/loop.png" />
      <Text class="absolute left-[220] top-[8] text-[11px] text-white">{city()}</Text>
      <View class="absolute left-[275] top-[14] h-[2] w-[27] bg-[#495563]" />
      <View class="absolute left-[275] top-[14] h-[2] bg-[#248bff]" style={{ width: Math.max(1, percent() * 0.27) }} />
      <Text class="absolute left-[305] top-[9] w-[79] text-center text-[11px] text-[#d0dbea]">{tenths(odometer()) + " / " + total() + " km"}</Text>
      <View class="absolute left-[388] top-[7] h-[16] w-[1] bg-[#384450]" />
      <Text class="absolute left-[391] top-[8] w-[44] text-center text-[11px] text-[#bbcee3]">{paused() ? "Paused" : rate() + "×"}</Text>
      <Text class="absolute left-[436] top-[6] w-[40] text-center text-sm text-white">{clock(elapsed())}</Text>
    </View>
    <Show when={help()}><Guide city={city()} cities={cities()} language={locale()} camera={camera()} /></Show>
  </View>;
}

mount(Dashboard);
