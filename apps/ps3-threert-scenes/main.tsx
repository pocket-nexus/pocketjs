// ThreeRT Production Benchmark Scenes on PlayStation 3 (Cell + RSX NV40, 1920x1080):
//   1. Amazon Lumberyard Bistro Night (ORCA, Cycles Path-Traced GI Lightmap + DXT1/5 + 8x Aniso + Bloom)
//   2. Beeple Zero-Day: Measure One (ORCA, Cycles Path-Traced GI Lightmap + Reflection Probe + Bloom)
import { Show, createSignal } from "solid-js";
import * as THREE from "three";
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
import {
  RSXRenderer,
  type RSXSkyConfig,
  type Rsx3dSceneCamera,
} from "../../platforms/ps3/three-rsx-renderer.ts";

interface SceneEntry {
  readonly id: string;
  readonly shortName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly p3sPath: string;
  readonly clearHex: number;
  readonly fogHex: number;
  readonly fogDensity: number;
  readonly sky: RSXSkyConfig;
  readonly camNames: readonly string[];
  readonly moveSpeed: number;
  readonly exposureScale: number;
  readonly emissiveScale: number;
}

const SCENES: readonly SceneEntry[] = [
  {
    id: "bistro",
    shortName: "1 Bistro Night",
    title: "Lumberyard Bistro (Night)",
    subtitle: "ORCA 2.8M->100K Tris + 2K Cycles GI + 2-Tier RSX PBR + 4x Aniso",
    badge: "BISTRO NIGHT",
    p3sPath: "/dev_hdd0/game/POCKETJS1/USRDIR/scenes/bistro.p3s",
    clearHex: 0x050814,
    fogHex: 0x0a0d18,
    fogDensity: 0.011,
    sky: {
      enabled: true,
      zenith: 0x060b1c,
      horizon: 0x151a2e,
      ground: 0x07070c,
      sunDirection: new THREE.Vector3(-0.3, 0.25, 0.92).normalize(),
      sunColor: 0x4b6cb7,
    },
    camNames: ["Milestone1 Street", "Cafe Terrace", "Square Look-Back", "Balcony Overview", "Auto Flythrough"],
    moveSpeed: 7.5,
    exposureScale: 1.0,
    emissiveScale: 1.0,
  },
  {
    id: "zeroday",
    shortName: "2 Zero Day",
    title: "Beeple Zero-Day (Measure One)",
    subtitle: "ORCA 5.8M->100K Tris + 2K Cycles GI + 2-Tier RSX PBR + Bloom",
    badge: "ZERO DAY",
    p3sPath: "/dev_hdd0/game/POCKETJS1/USRDIR/scenes/zeroday.p3s",
    clearHex: 0x02040a,
    fogHex: 0x050812,
    fogDensity: 0.014,
    sky: {
      enabled: false,
      zenith: 0x02040a,
      horizon: 0x050914,
      ground: 0x020308,
    },
    camNames: ["Milestone1 Shot", "Machinery Core", "Floor Reflection", "Gallery Overview", "Auto Flythrough"],
    moveSpeed: 4.5,
    exposureScale: 1.02,
    emissiveScale: 0.62,
  },
];

function App() {
  const renderer = new RSXRenderer();
  const emptyScene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.08, 400);

  const [sceneIdx, setSceneIdx] = createSignal(0);
  const [camIdx, setCamIdx] = createSignal(0);
  const [giOn, setGiOn] = createSignal(true);
  const [bloomOn, setBloomOn] = createSignal(true);
  const [mode720p, setMode720p] = createSignal(true);
  const [showHud, setShowHud] = createSignal(true);
  const [loadStatus, setLoadStatus] = createSignal("BOOTING...");

  const [fpsText, setFpsText] = createSignal("30");
  const [trisText, setTrisText] = createSignal("0");
  const [drawsText, setDrawsText] = createSignal("0");
  const [culledText, setCulledText] = createSignal("0/0");
  const [vramMb, setVramMb] = createSignal("0.0");
  const [loadMsText, setLoadMsText] = createSignal("0.0");
  const [gpuMsText, setGpuMsText] = createSignal("0.0");

  let activeSceneIdx = 0;
  let activeCamIdx = 0;
  let isGiOn = true;
  let isBloomOn = true;
  let is720p = true;
  let loadedCameras: Rsx3dSceneCamera[] = [];
  let baseExposure = 1.15;
  let baseBloomThresh = 0.58;
  let baseBloomInt = 0.72;

  // Smooth 6-DOF camera state
  const camPos = new THREE.Vector3(24.8, 3.16, -61.6);
  const camForward = new THREE.Vector3(0, 0, 1);
  const camRight = new THREE.Vector3(1, 0, 0);
  const tmpTarget = new THREE.Vector3();
  const worldUp = new THREE.Vector3(0, 1, 0);
  let camYaw = 0;
  let camPitch = 0;
  let manualCam = false;
  let flyTime = 0;

  function applyCameraPreset(idx: number) {
    const sc = SCENES[activeSceneIdx]!;
    const totalModes = Math.max(1, loadedCameras.length) + 1; // +1 for Auto Flythrough
    activeCamIdx = ((idx % totalModes) + totalModes) % totalModes;
    setCamIdx(activeCamIdx);
    manualCam = false;
    flyTime = 0;

    if (activeCamIdx < loadedCameras.length) {
      const c = loadedCameras[activeCamIdx]!;
      camPos.set(c.position[0], c.position[1], c.position[2]);
      tmpTarget.set(c.target[0], c.target[1], c.target[2]);
      const dir = tmpTarget.clone().sub(camPos).normalize();
      camYaw = Math.atan2(dir.x, dir.z);
      camPitch = Math.asin(Math.max(-0.98, Math.min(0.98, dir.y)));
      camera.fov = c.fov > 10 ? c.fov : 34;
      camera.updateProjectionMatrix();
    } else if (loadedCameras.length > 0) {
      camera.fov = 38;
      camera.updateProjectionMatrix();
    }
    void sc;
  }

  function syncRendererOpts() {
    const sc = SCENES[activeSceneIdx]!;
    renderer.toneMappingExposure = baseExposure;
    renderer.bloomEnabled = isBloomOn;
    renderer.setBloom({
      enabled: isBloomOn,
      threshold: baseBloomThresh,
      intensity: baseBloomInt,
    });
    renderer.setSceneOpts(true, isGiOn, true, sc.exposureScale, sc.emissiveScale, is720p);
  }

  function loadActiveScene(index: number) {
    activeSceneIdx = ((index % SCENES.length) + SCENES.length) % SCENES.length;
    const sc = SCENES[activeSceneIdx]!;
    setSceneIdx(activeSceneIdx);
    setLoadStatus(`LOADING ${sc.shortName}...`);

    emptyScene.background = new THREE.Color(sc.clearHex);
    emptyScene.fog = new THREE.FogExp2(sc.fogHex, sc.fogDensity);
    renderer.setSky(sc.sky);
    renderer.setMirror(null);

    const ok = renderer.loadScene(sc.p3sPath);
    if (ok) {
      const info = renderer.getSceneInfo();
      loadedCameras = info.cameras;
      baseExposure = info.exposure > 0.05 ? info.exposure : 1.15;
      baseBloomThresh = info.bloomThreshold > 0.05 ? info.bloomThreshold : 0.58;
      baseBloomInt = info.bloomIntensity > 0.05 ? info.bloomIntensity : 0.72;
      setLoadMsText((info.loadMs / 1000).toFixed(1));
      setLoadStatus("READY");
      applyCameraPreset(0);
    } else {
      loadedCameras = [];
      setLoadStatus(`MISSING ${sc.p3sPath}`);
    }
    syncRendererOpts();
  }

  // Boot directly into Bistro Night (exact ThreeRT Milestone 1 view!)
  loadActiveScene(0);

  let prevButtons = 0;
  let lastMs = renderer.nowMs();
  let fpsAccum = 0;
  let fpsFrames = 0;
  let hudTimer = 0;

  onFrame((buttons) => {
    const now = renderer.nowMs();
    const rawDt = Math.max(0.0005, (now - lastMs) / 1000);
    const dt = Math.min(0.05, rawDt);
    lastMs = now;
    const pressed = buttons & ~prevButtons;
    prevButtons = buttons;

    // Scene switching: L1/R1 or D-pad Left/Right
    if (pressed & (BTN.RTRIGGER | BTN.RIGHT)) loadActiveScene(activeSceneIdx + 1);
    if (pressed & (BTN.LTRIGGER | BTN.LEFT)) loadActiveScene(activeSceneIdx - 1);

    // Camera preset cycling (Preset 0 = exact ThreeRT Milestone 1 reference!)
    if (pressed & BTN.CIRCLE) applyCameraPreset(activeCamIdx + 1);

    // Live A/B Path-Traced GI Lightmap Toggle
    if (pressed & BTN.SQUARE) {
      isGiOn = !isGiOn;
      setGiOn(isGiOn);
      syncRendererOpts();
    }

    // Live RSX Hardware HDR Bloom Toggle
    if (pressed & BTN.TRIANGLE) {
      isBloomOn = !isBloomOn;
      setBloomOn(isBloomOn);
      syncRendererOpts();
    }

    // Live 720p (RSX Upscaled + 1080p Retina HUD) vs Native 1080p Toggle
    if (pressed & BTN.CROSS) {
      is720p = !is720p;
      setMode720p(is720p);
      syncRendererOpts();
    }

    // Clean full-screen toggle
    if (pressed & BTN.SELECT) setShowHud((v) => !v);

    // DualShock 3 6-DOF Fly Camera
    const lx = analogX();
    const ly = analogY();
    const rx = rightAnalogX();
    const ry = rightAnalogY();
    const dUp = (buttons & BTN.UP) ? 1 : 0;
    const dDn = (buttons & BTN.DOWN) ? 1 : 0;

    if (Math.abs(lx) > 0.14 || Math.abs(ly) > 0.14 || Math.abs(rx) > 0.14 || Math.abs(ry) > 0.14 || dUp || dDn) {
      manualCam = true;
    }

    const sc = SCENES[activeSceneIdx]!;
    const isAutoFly = !manualCam && activeCamIdx >= loadedCameras.length && loadedCameras.length >= 2;

    if (isAutoFly) {
      flyTime += dt * 0.16;
      const n = loadedCameras.length;
      const seg = Math.floor(flyTime) % n;
      const nxt = (seg + 1) % n;
      const u = flyTime - Math.floor(flyTime);
      const s = u * u * (3 - 2 * u); // smoothstep
      const a = loadedCameras[seg]!;
      const b = loadedCameras[nxt]!;
      camPos.set(
        a.position[0] + (b.position[0] - a.position[0]) * s,
        a.position[1] + (b.position[1] - a.position[1]) * s,
        a.position[2] + (b.position[2] - a.position[2]) * s,
      );
      tmpTarget.set(
        a.target[0] + (b.target[0] - a.target[0]) * s,
        a.target[1] + (b.target[1] - a.target[1]) * s,
        a.target[2] + (b.target[2] - a.target[2]) * s,
      );
      camera.position.copy(camPos);
      camera.lookAt(tmpTarget);
    } else {
      if (Math.abs(rx) > 0.14) camYaw -= rx * dt * 1.9;
      if (Math.abs(ry) > 0.14) camPitch = Math.max(-1.35, Math.min(1.35, camPitch - ry * dt * 1.4));

      const cp = Math.cos(camPitch);
      camForward.set(Math.sin(camYaw) * cp, Math.sin(camPitch), Math.cos(camYaw) * cp).normalize();
      camRight.crossVectors(camForward, worldUp).normalize();

      const spd = sc.moveSpeed * dt;
      if (Math.abs(ly) > 0.14) camPos.addScaledVector(camForward, -ly * spd);
      if (Math.abs(lx) > 0.14) camPos.addScaledVector(camRight, lx * spd);
      if (dUp) camPos.y += spd * 0.65;
      if (dDn) camPos.y -= spd * 0.65;

      camera.position.copy(camPos);
      tmpTarget.copy(camPos).add(camForward);
      camera.lookAt(tmpTarget);
    }

    renderer.render(emptyScene, camera);

    // Telemetry refresh @ 4 Hz (using TRUE unclamped rawDt!)
    fpsAccum += rawDt;
    fpsFrames++;
    hudTimer += rawDt;
    if (hudTimer >= 0.35) {
      const fps = fpsFrames / Math.max(0.001, fpsAccum);
      const st = renderer.getNativeStats();
      setFpsText(fps >= 10 ? String(Math.round(fps)) : fps.toFixed(1));
      setTrisText(st.triangles >= 1000 ? `${(st.triangles / 1000).toFixed(1)}K` : String(st.triangles));
      setDrawsText(String(st.drawCalls));
      setCulledText(`${st.culledBatches ?? 0}/${st.totalBatches ?? 0}`);
      setVramMb((st.vramBytes / (1024 * 1024)).toFixed(1));
      setGpuMsText((1000 / Math.max(0.1, fps)).toFixed(1));
      fpsAccum = 0;
      fpsFrames = 0;
      hudTimer = 0;
    }
  });

  const currentScene = () => SCENES[sceneIdx()]!;
  const currentCamLabel = () => {
    const names = currentScene().camNames;
    return names[Math.min(camIdx(), names.length - 1)] ?? "Free Cam";
  };

  return (
    <View class="w-[640px] h-[360px] flex-col justify-between p-[12px]">
      <Show when={showHud()}>
        {/* Top Row: Scene Selector + Live Performance Telemetry */}
        <View class="flex-row justify-between items-start">
          <View class="bg-[#09101fd4] border border-[#38bdf873] rounded-[8px] px-[10px] py-[7px] flex-col gap-[3px]">
            <View class="flex-row items-center gap-[6px]">
              <View class="bg-[#38bdf8] rounded-[4px] px-[5px] py-[1px]">
                <Text class="text-[10px] font-bold text-[#04101f]">THREERT x PS3</Text>
              </View>
              <View class="bg-[#f59e0b] rounded-[4px] px-[5px] py-[1px]">
                <Text class="text-[10px] font-bold text-[#1c1002]">{currentScene().badge}</Text>
              </View>
              <Text class="text-[10px] font-bold text-[#94a3b8]">
                {mode720p() ? "720p->1080p" : "1080p"} | {currentCamLabel()}
              </Text>
            </View>
            <Text class="text-[16px] font-bold text-[#f8fafc]">{currentScene().title}</Text>
            <Text class="text-[10px] text-[#94a3b8]">
              {loadStatus() === "READY" ? currentScene().subtitle : loadStatus()}
            </Text>
            <View class="flex-row gap-[5px] mt-[2px]">
              {SCENES.map((s, idx) => (
                <View
                  class={
                    sceneIdx() === idx
                      ? "bg-[#38bdf8] rounded-[4px] px-[6px] py-[1px]"
                      : "bg-[#1e293bc7] border border-[#47556980] rounded-[4px] px-[6px] py-[1px]"
                  }
                >
                  <Text class={sceneIdx() === idx ? "text-[10px] font-bold text-[#04101f]" : "text-[10px] text-[#cbd5e1]"}>
                    {s.shortName}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          <View class="bg-[#09101fd4] border border-[#34d39973] rounded-[8px] px-[10px] py-[7px] flex-col items-end gap-[2px]">
            <View class="flex-row items-end gap-[9px]">
              <View class="flex-col items-end">
                <Text class="text-[16px] font-bold text-[#34d399]">{fpsText()}</Text>
                <Text class="text-[10px] text-[#94a3b8]">FPS</Text>
              </View>
              <View class="flex-col items-end">
                <Text class="text-[16px] font-bold text-[#38bdf8]">{trisText()}</Text>
                <Text class="text-[10px] text-[#94a3b8]">TRIS</Text>
              </View>
              <View class="flex-col items-end">
                <Text class="text-[16px] font-bold text-[#fbbf24]">{drawsText()}</Text>
                <Text class="text-[10px] text-[#94a3b8]">DRAWS</Text>
              </View>
            </View>
            <View class="flex-row gap-[6px] mt-[2px]">
              <Text class="text-[10px] font-bold text-[#f59e0b]">CULL {culledText()}</Text>
              <Text class="text-[10px] text-[#94a3b8]">{vramMb()}MB</Text>
              <Text class="text-[10px] text-[#64748b]">{gpuMsText()}ms</Text>
            </View>
          </View>
        </View>

        {/* Bottom Control Bar */}
        <View class="bg-[#09101fcc] border border-[#47556980] rounded-[7px] px-[10px] py-[5px] flex-row justify-between items-center">
          <View class="flex-row gap-[8px]">
            <View class="flex-row gap-[3px]">
              <Text class="text-[10px] font-bold text-[#38bdf8]">L1/R1</Text>
              <Text class="text-[10px] text-[#cbd5e1]">Scene</Text>
            </View>
            <View class="flex-row gap-[3px]">
              <Text class="text-[10px] font-bold text-[#38bdf8]">Sticks</Text>
              <Text class="text-[10px] text-[#cbd5e1]">Fly</Text>
            </View>
            <View class="flex-row gap-[3px]">
              <Text class="text-[10px] font-bold text-[#38bdf8]">SEL</Text>
              <Text class="text-[10px] text-[#cbd5e1]">HUD</Text>
            </View>
          </View>

          <View class="flex-row gap-[5px]">
            <View
              class={
                giOn()
                  ? "bg-[#34d39940] border border-[#34d39999] rounded-[4px] px-[5px] py-[1px]"
                  : "bg-[#1e293bb3] border border-[#47556966] rounded-[4px] px-[5px] py-[1px]"
              }
            >
              <Text class={giOn() ? "text-[10px] font-bold text-[#6ee7b7]" : "text-[10px] text-[#94a3b8]"}>
                [SQR] GI {giOn() ? "ON" : "OFF"}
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
            <View class="bg-[#38bdf840] border border-[#38bdf899] rounded-[4px] px-[5px] py-[1px]">
              <Text class="text-[10px] font-bold text-[#7dd3fc]">[CIR] CAM</Text>
            </View>
            <View
              class={
                mode720p()
                  ? "bg-[#a855f740] border border-[#a855f799] rounded-[4px] px-[5px] py-[1px]"
                  : "bg-[#1e293bb3] border border-[#47556966] rounded-[4px] px-[5px] py-[1px]"
              }
            >
              <Text class={mode720p() ? "text-[10px] font-bold text-[#d8b4fe]" : "text-[10px] text-[#94a3b8]"}>
                [X] {mode720p() ? "720p" : "1080p"}
              </Text>
            </View>
          </View>
        </View>
      </Show>
    </View>
  );
}

mount(App);
