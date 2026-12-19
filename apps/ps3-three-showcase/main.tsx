// PlayStation 3 Three.js r187 Showcase:
// Full hardware NV40 RSX PBR + 6x Cell SPU Compute + Quarter-Res HDR Bloom + PocketJS 3x Retina HUD.
import "./dist/ps3-three-showcase.styles.ts";
import * as THREE from "three";
import { createSignal, For, Show } from "solid-js";
import { mount } from "@pocketjs/framework";
import { Text, View } from "@pocketjs/framework/components";
import { BTN } from "@pocketjs/framework/input";
import {
  analogX,
  analogY,
  onFrame,
  rightAnalogX,
  rightAnalogY,
} from "@pocketjs/framework/lifecycle";
import { RSXRenderer } from "../../platforms/ps3/three-rsx-renderer.ts";
import { createHdriPresets, createShowcaseDemos } from "./demos.ts";

function App() {
  const renderer = new RSXRenderer();
  renderer.toneMappingExposure = 1.06;

  const hdriPresets = createHdriPresets();
  const demos = createShowcaseDemos(renderer, hdriPresets);
  const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.15, 95);

  const [demoIndex, setDemoIndex] = createSignal(0);
  const [hdriIndex, setHdriIndex] = createSignal(0);
  const [hudVisible, setHudVisible] = createSignal(true);
  const [autoRotate, setAutoRotate] = createSignal(true);
  const [bloomOn, setBloomOn] = createSignal(true);
  const [mirrorOn, setMirrorOn] = createSignal(true);

  const [fps, setFps] = createSignal(30);
  const [triangles, setTriangles] = createSignal(0);
  const [points, setPoints] = createSignal(0);
  const [draws, setDraws] = createSignal(0);
  const [vramMb, setVramMb] = createSignal("0.0");
  const [spuMs, setSpuMs] = createSignal("0.0");
  const [activeSpus, setActiveSpus] = createSignal(0);

  let activeIdx = 0;
  let activeHdri = 0;
  let yaw = demos[0]!.defaultYaw;
  let pitch = demos[0]!.defaultPitch;
  let distance = demos[0]!.defaultDistance;
  let targetY = demos[0]!.targetY;
  let simTime = 0;
  let prevButtons = 0;
  let lastMs = renderer.nowMs();
  let fpsFrames = 0;
  let fpsTimerMs = lastMs;

  const selectDemo = (next: number) => {
    activeIdx = ((next % demos.length) + demos.length) % demos.length;
    setDemoIndex(activeIdx);
    const d = demos[activeIdx]!;
    yaw = d.defaultYaw;
    pitch = d.defaultPitch;
    distance = d.defaultDistance;
    targetY = d.targetY;
    if (d.id === "mercury") {
      activeHdri = 1;
      setHdriIndex(1);
      d.applyHdri?.(hdriPresets[1]!);
    } else if (d.id === "helmet") {
      activeHdri = 0;
      setHdriIndex(0);
      d.applyHdri?.(hdriPresets[0]!);
    }
  };

  onFrame((buttons: number) => {
    const now = renderer.nowMs();
    const rawDtMs = now - lastMs;
    lastMs = now;
    const dt = rawDtMs > 0 && rawDtMs < 150 ? rawDtMs / 1000 : 1 / 60;

    const pressed = buttons & ~prevButtons;
    prevButtons = buttons;

    if (pressed & (BTN.RTRIGGER | BTN.RIGHT)) selectDemo(activeIdx + 1);
    if (pressed & (BTN.LTRIGGER | BTN.LEFT)) selectDemo(activeIdx - 1);

    if (pressed & BTN.SQUARE) {
      setAutoRotate((v) => !v);
    }
    if (pressed & BTN.TRIANGLE) {
      const next = !bloomOn();
      setBloomOn(next);
      renderer.bloomEnabled = next;
    }
    if (pressed & BTN.CIRCLE) {
      const d = demos[activeIdx]!;
      if (d.supportsHdri && d.applyHdri) {
        activeHdri = (activeHdri + 1) % hdriPresets.length;
        setHdriIndex(activeHdri);
        d.applyHdri(hdriPresets[activeHdri]!);
      } else {
        const next = !mirrorOn();
        setMirrorOn(next);
        renderer.mirrorEnabled = next;
      }
    }
    if (pressed & BTN.SELECT) {
      setHudVisible((v) => !v);
    }
    if (pressed & BTN.CROSS) {
      const d = demos[activeIdx]!;
      yaw = d.defaultYaw;
      pitch = d.defaultPitch;
      distance = d.defaultDistance;
    }

    if (buttons & BTN.UP) distance = Math.max(3.2, distance - dt * 3.5);
    if (buttons & BTN.DOWN) distance = Math.min(16.0, distance + dt * 3.5);

    const lx = analogX();
    const ly = analogY();
    const rx = rightAnalogX();
    const ry = rightAnalogY();
    if (Math.abs(lx) > 0.12) yaw += lx * dt * 1.9;
    if (Math.abs(ly) > 0.12) pitch = Math.max(-0.25, Math.min(1.25, pitch + ly * dt * 1.3));
    if (Math.abs(rx) > 0.12) yaw += rx * dt * 1.2;
    if (Math.abs(ry) > 0.12) distance = Math.max(3.2, Math.min(16.0, distance + ry * dt * 4.5));

    if (autoRotate()) {
      yaw += dt * 0.28;
    }

    simTime += dt;
    const demo = demos[activeIdx]!;
    demo.update(simTime, dt);

    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    camera.position.set(
      Math.sin(yaw) * cp * distance,
      targetY + sp * distance,
      Math.cos(yaw) * cp * distance,
    );
    camera.lookAt(0, targetY, 0);

    renderer.setSky(demo.sky);
    renderer.setMirror(demo.mirror);
    renderer.setBloom(demo.bloom);
    renderer.render(demo.scene, camera);

    fpsFrames++;
    const elapsed = now - fpsTimerMs;
    if (elapsed >= 400) {
      setFps(Math.max(1, Math.round((fpsFrames * 1000) / elapsed)));
      fpsFrames = 0;
      fpsTimerMs = now;
      const st = renderer.getNativeStats();
      const spu = renderer.getSpuStats();
      setTriangles(st.triangles);
      setPoints(st.points);
      setDraws(st.drawCalls);
      setVramMb((st.vramBytes / (1024 * 1024)).toFixed(1));
      setSpuMs(spu.lastMs.toFixed(1));
      setActiveSpus(spu.activeSpus);
    }
  });

  const currentDemo = () => demos[demoIndex()]!;
  const currentHdri = () => hdriPresets[hdriIndex()]!;

  return (
    <View class="w-full h-full flex-col justify-between p-[12px]">
      <Show when={hudVisible()}>
        <View class="flex-row justify-between items-start">
          <View class="bg-[#0b1324d4] border border-[#38bdf866] rounded-[8px] px-[10px] py-[7px] flex-col gap-[3px]">
            <View class="flex-row items-center gap-[6px]">
              <View class="bg-[#38bdf8] rounded-[4px] px-[5px] py-[1px]">
                <Text class="text-[10px] font-bold text-[#04101f]">THREE.JS r187</Text>
              </View>
              <View class="bg-[#f59e0be6] rounded-[4px] px-[5px] py-[1px]">
                <Text class="text-[10px] font-bold text-[#140d02]">{currentDemo().badge}</Text>
              </View>
              <Text class="text-[10px] font-bold text-[#cbd5e1]">PS3 CELL + RSX | 1080p</Text>
            </View>

            <Text class="text-[16px] font-bold text-white">{currentDemo().title}</Text>
            <Text class="text-[10px] text-[#94a3b8]">{currentDemo().subtitle}</Text>

            <View class="flex-row gap-[5px] mt-[2px]">
              <For each={demos}>
                {(d, i) => (
                  <View
                    class={
                      i() === demoIndex()
                        ? "bg-[#38bdf8] rounded-[4px] px-[6px] py-[1px]"
                        : "bg-[#1e293bd9] border border-[#47556980] rounded-[4px] px-[6px] py-[1px]"
                    }
                  >
                    <Text
                      class={
                        i() === demoIndex()
                          ? "text-[10px] font-bold text-[#03111f]"
                          : "text-[10px] text-[#cbd5e1]"
                      }
                    >
                      {d.shortName}
                    </Text>
                  </View>
                )}
              </For>
            </View>
          </View>

          <View class="bg-[#0b1324d4] border border-[#34d39966] rounded-[8px] px-[10px] py-[7px] flex-col gap-[2px] items-end">
            <View class="flex-row gap-[10px] items-center">
              <View class="flex-col items-end">
                <Text class="text-[16px] font-bold text-[#34d399]">{fps()}</Text>
                <Text class="text-[10px] text-[#94a3b8]">FPS</Text>
              </View>
              <View class="flex-col items-end">
                <Text class="text-[16px] font-bold text-[#38bdf8]">
                  {points() > 1000 ? `${(points() / 1000).toFixed(1)}K` : triangles()}
                </Text>
                <Text class="text-[10px] text-[#94a3b8]">
                  {points() > 1000 ? "PTS" : "TRIS"}
                </Text>
              </View>
              <View class="flex-col items-end">
                <Text class="text-[16px] font-bold text-[#fbbf24]">{draws()}</Text>
                <Text class="text-[10px] text-[#94a3b8]">DRAWS</Text>
              </View>
            </View>
            <View class="flex-row gap-[7px]">
              <Show
                when={currentDemo().usesSpu}
                fallback={<Text class="text-[10px] text-[#cbd5e1]">BLOOM {bloomOn() ? "ON" : "OFF"}</Text>}
              >
                <Text class="text-[10px] font-bold text-[#f59e0b]">
                  {activeSpus()}xSPU {spuMs()}ms
                </Text>
              </Show>
              <Text class="text-[10px] text-[#94a3b8]">VRAM {vramMb()}MB</Text>
            </View>
          </View>
        </View>

        <View class="bg-[#0b1324cc] border border-[#47556980] rounded-[7px] px-[10px] py-[5px] flex-row justify-between items-center">
          <View class="flex-row gap-[9px]">
            <View class="flex-row gap-[3px]">
              <Text class="text-[10px] font-bold text-[#38bdf8]">L1/R1</Text>
              <Text class="text-[10px] text-[#cbd5e1]">Scene</Text>
            </View>
            <View class="flex-row gap-[3px]">
              <Text class="text-[10px] font-bold text-[#38bdf8]">Sticks</Text>
              <Text class="text-[10px] text-[#cbd5e1]">Orbit/Zoom</Text>
            </View>
            <View class="flex-row gap-[3px]">
              <Text class="text-[10px] font-bold text-[#38bdf8]">SELECT</Text>
              <Text class="text-[10px] text-[#cbd5e1]">HUD</Text>
            </View>
          </View>

          <View class="flex-row gap-[6px]">
            <View
              class={
                autoRotate()
                  ? "bg-[#34d39940] border border-[#34d39999] rounded-[4px] px-[5px] py-[1px]"
                  : "bg-[#1e293bb3] border border-[#47556966] rounded-[4px] px-[5px] py-[1px]"
              }
            >
              <Text class={autoRotate() ? "text-[10px] font-bold text-[#6ee7b7]" : "text-[10px] text-[#94a3b8]"}>
                [SQR] ORBIT
              </Text>
            </View>
            <View
              class={
                bloomOn()
                  ? "bg-[#f59e0b40] border border-[#f59e0bb3] rounded-[4px] px-[5px] py-[1px]"
                  : "bg-[#1e293bb3] border border-[#47556966] rounded-[4px] px-[5px] py-[1px]"
              }
            >
              <Text class={bloomOn() ? "text-[10px] font-bold text-[#fcd34d]" : "text-[10px] text-[#94a3b8]"}>
                [TRI] BLOOM
              </Text>
            </View>
            <Show when={currentDemo().supportsHdri || currentDemo().mirror !== null}>
              <View class="bg-[#38bdf840] border border-[#38bdf899] rounded-[4px] px-[5px] py-[1px]">
                <Text class="text-[10px] font-bold text-[#7dd3fc]">
                  {currentDemo().supportsHdri
                    ? `[CIR] ${currentHdri().label}`
                    : mirrorOn()
                      ? "[CIR] MIRROR ON"
                      : "[CIR] MIRROR OFF"}
                </Text>
              </View>
            </Show>
          </View>
        </View>
      </Show>
    </View>
  );
}

mount(App);
