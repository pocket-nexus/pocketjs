// Four signature interactive Three.js r187 showcase scenes pushing PlayStation 3 Cell 6×SPU + RSX hardware.
import * as THREE from "three";
import { get as pakGet, hasPack } from "@pocketjs/framework/pak";
import type {
  RSXBloomConfig,
  RSXMirrorConfig,
  RSXRenderer,
  RSXSkyConfig,
} from "../../platforms/ps3/three-rsx-renderer.ts";
import {
  createMarbleTileTexture,
  createOutdoorStudioEnvMap,
  createPlanetTexture,
  createRingTexture,
  createTechPanelTexture,
} from "./textures.ts";

export interface HdriPreset {
  readonly id: string;
  readonly label: string;
  readonly tex: THREE.DataTexture;
  readonly sky: RSXSkyConfig;
  readonly hemiSky: number;
  readonly hemiGnd: number;
  readonly hemiInt: number;
  readonly sunCol: number;
  readonly sunInt: number;
  readonly envInt: number;
}

export interface ShowcaseDemo {
  readonly id: string;
  readonly shortName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly usesSpu: boolean;
  readonly supportsHdri: boolean;
  readonly scene: THREE.Scene;
  readonly defaultYaw: number;
  readonly defaultPitch: number;
  readonly defaultDistance: number;
  readonly targetY: number;
  sky: RSXSkyConfig;
  readonly mirror: RSXMirrorConfig | null;
  readonly bloom: RSXBloomConfig;
  applyHdri?(preset: HdriPreset): void;
  update(t: number, dt: number): void;
}

function mapRingRadialUVs(geo: THREE.RingGeometry, innerR: number, outerR: number): void {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
  const span = Math.max(0.001, outerR - innerR);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r = Math.hypot(x, y);
    const u = Math.max(0, Math.min(1, (r - innerR) / span));
    const v = (Math.atan2(y, x) + Math.PI) / (Math.PI * 2);
    uv.setXY(i, u, v);
  }
  uv.needsUpdate = true;
}

function loadHelmetGeometry(): THREE.BufferGeometry {
  const raw = pakGet("helmet:mesh");
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const vcount = dv.getUint32(0, true);
  const icount = dv.getUint32(4, true);

  const pos = new Float32Array(vcount * 3);
  const nrm = new Float32Array(vcount * 3);
  const uv = new Float32Array(vcount * 2);
  const tan = new Float32Array(vcount * 4);

  let off = 8;
  for (let i = 0; i < vcount; i++) {
    const p3 = i * 3;
    const u2 = i * 2;
    const t4 = i * 4;
    pos[p3 + 0] = dv.getFloat32(off + 0, true);
    pos[p3 + 1] = dv.getFloat32(off + 4, true);
    pos[p3 + 2] = dv.getFloat32(off + 8, true);
    nrm[p3 + 0] = dv.getFloat32(off + 12, true);
    nrm[p3 + 1] = dv.getFloat32(off + 16, true);
    nrm[p3 + 2] = dv.getFloat32(off + 20, true);
    uv[u2 + 0] = dv.getFloat32(off + 24, true);
    uv[u2 + 1] = dv.getFloat32(off + 28, true);
    tan[t4 + 0] = dv.getFloat32(off + 32, true);
    tan[t4 + 1] = dv.getFloat32(off + 36, true);
    tan[t4 + 2] = dv.getFloat32(off + 40, true);
    tan[t4 + 3] = dv.getFloat32(off + 44, true);
    off += 48;
  }

  const indices = new Uint16Array(icount);
  for (let i = 0; i < icount; i++) {
    indices[i] = dv.getUint16(off, true);
    off += 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("tangent", new THREE.BufferAttribute(tan, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function loadPakRgbTexture(
  key: string,
  width: number,
  height: number,
  clampV = false,
): THREE.DataTexture {
  const bytes = pakGet(key);
  const tex = new THREE.DataTexture(bytes, width, height, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = clampV ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Load the 3 real CC0 HDRI environment presets (Esplanade, Venice Sunset, Photo Studio). */
export function createHdriPresets(): HdriPreset[] {
  const fallback = createOutdoorStudioEnvMap(256, 128);
  const esplanadeTex = hasPack() ? loadPakRgbTexture("helmet:env", 512, 256, true) : fallback;
  const sunsetTex = hasPack() ? loadPakRgbTexture("env:sunset", 512, 256, true) : fallback;
  const studioTex = hasPack() ? loadPakRgbTexture("env:studio", 512, 256, true) : fallback;

  return [
    {
      id: "esplanade",
      label: "ESPLANADE",
      tex: esplanadeTex,
      sky: {
        enabled: true,
        zenith: 0x545452,
        horizon: 0x6b6862,
        ground: 0x504e4a,
        sunDirection: new THREE.Vector3(0.45, 0.65, 0.55),
        sunColor: 0x73706a,
      },
      hemiSky: 0x9fb2cc,
      hemiGnd: 0x4c433a,
      hemiInt: 0.56,
      sunCol: 0xfff5e6,
      sunInt: 0.52,
      envInt: 3.4,
    },
    {
      id: "sunset",
      label: "VENICE SUNSET",
      tex: sunsetTex,
      sky: {
        enabled: true,
        zenith: 0x1c1836,
        horizon: 0x874e36,
        ground: 0x221721,
        sunDirection: new THREE.Vector3(0.62, 0.24, 0.74),
        sunColor: 0xffb370,
      },
      hemiSky: 0xd4927a,
      hemiGnd: 0x38253a,
      hemiInt: 0.62,
      sunCol: 0xffb778,
      sunInt: 0.68,
      envInt: 3.7,
    },
    {
      id: "studio",
      label: "PHOTO STUDIO",
      tex: studioTex,
      sky: {
        enabled: true,
        zenith: 0x1b1f27,
        horizon: 0x333946,
        ground: 0x15181e,
        sunDirection: new THREE.Vector3(-0.35, 0.75, 0.55),
        sunColor: 0xdce6f5,
      },
      hemiSky: 0xc2d0e2,
      hemiGnd: 0x2a2d36,
      hemiInt: 0.52,
      sunCol: 0xffffff,
      sunInt: 0.58,
      envInt: 3.5,
    },
  ];
}

/** Demo 1: Iconic Khronos DamagedHelmet (glTF PBR + NormalMap + MRAO + Emissive + 3×HDRI + Bloom). */
function createDamagedHelmetDemo(presets: HdriPreset[]): ShowcaseDemo {
  const initial = presets[0]!;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x5e5c58);
  scene.environment = initial.tex;

  const hemi = new THREE.HemisphereLight(initial.hemiSky, initial.hemiGnd, initial.hemiInt);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(initial.sunCol, initial.sunInt);
  keyLight.position.set(4.0, 7.0, 3.0);
  scene.add(keyLight);

  let helmetMat: THREE.MeshStandardMaterial;
  let helmetMesh: THREE.Mesh;
  if (hasPack()) {
    const helmetGeo = loadHelmetGeometry();
    const albedoTex = loadPakRgbTexture("helmet:albedo", 1024, 1024);
    const mraoTex = loadPakRgbTexture("helmet:mrao", 512, 512);
    const emissiveTex = loadPakRgbTexture("helmet:emissive", 512, 512);
    const normalTex = loadPakRgbTexture("helmet:normal", 512, 512);
    helmetMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: albedoTex,
      metalnessMap: mraoTex,
      roughnessMap: mraoTex,
      emissiveMap: emissiveTex,
      normalMap: normalTex,
      emissive: 0xffffff,
      emissiveIntensity: 2.35,
      metalness: 1.0,
      roughness: 1.0,
      envMapIntensity: initial.envInt,
    });
    helmetMesh = new THREE.Mesh(helmetGeo, helmetMat);
    helmetMesh.scale.setScalar(1.36);
  } else {
    helmetMat = new THREE.MeshStandardMaterial({ color: 0xf5b841, metalness: 0.92, roughness: 0.14 });
    helmetMesh = new THREE.Mesh(new THREE.TorusKnotGeometry(1.0, 0.32, 96, 20), helmetMat);
  }
  helmetMesh.position.set(0, 0.0, 0);
  scene.add(helmetMesh);

  const demo: ShowcaseDemo = {
    id: "helmet",
    shortName: "1 Helmet",
    title: "Damaged Helmet (glTF PBR)",
    subtitle: "1K Albedo + Normal + MRAO + Emissive + 3x HDRI + RSX Bloom",
    badge: "GLTF PBR",
    usesSpu: false,
    supportsHdri: true,
    scene,
    defaultYaw: -1.08,
    defaultPitch: 0.34,
    defaultDistance: 5.35,
    targetY: 0.24,
    sky: initial.sky,
    mirror: null,
    bloom: { enabled: true, threshold: 0.62, intensity: 0.65 },
    applyHdri(preset) {
      scene.environment = preset.tex;
      hemi.color.setHex(preset.hemiSky);
      hemi.groundColor.setHex(preset.hemiGnd);
      hemi.intensity = preset.hemiInt;
      keyLight.color.setHex(preset.sunCol);
      keyLight.intensity = preset.sunInt;
      helmetMat.envMapIntensity = preset.envInt;
      demo.sky = preset.sky;
    },
    update(t) {
      helmetMesh.position.y = Math.sin(t * 1.1) * 0.04;
    },
  };
  return demo;
}

/** Demo 2: 6×Cell SPU Real-Time Marching Cubes Liquid Metal + Stenciled Mirror + 3×HDRI + Bloom. */
function createSpuMercuryDemo(renderer: RSXRenderer, presets: HdriPreset[]): ShowcaseDemo {
  const initial = presets[1] ?? presets[0]!; // Venice Sunset default for jaw-dropping molten chrome contrast!
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x161224);
  scene.environment = initial.tex;

  const hemi = new THREE.HemisphereLight(initial.hemiSky, initial.hemiGnd, initial.hemiInt * 0.9);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(initial.sunCol, 0.72);
  keyLight.position.set(5.0, 8.0, 4.5);
  scene.add(keyLight);

  const ptRimA = new THREE.PointLight(0x38bdf8, 1.4, 16);
  const ptRimB = new THREE.PointLight(0xf59e0b, 1.4, 16);
  scene.add(ptRimA, ptRimB);

  // Dynamic RSX VRAM geometry written directly by 6 parallel Cell SPU threads every frame!
  const mcGeo = new THREE.BufferGeometry();
  const mcGeoId = renderer.createSpuGeometry(mcGeo, 60000);
  const mcMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 1.0,
    roughness: 0.04,
    envMapIntensity: initial.envInt * 1.12,
  });
  const mcMesh = new THREE.Mesh(mcGeo, mcMat);
  mcMesh.position.set(0, 1.95, 0);
  scene.add(mcMesh);

  // Subtle glowing core & orbital energy ring framing the liquid metal sculpture
  const ringPts: THREE.Vector3[] = [];
  for (let i = 0; i < 80; i++) {
    const a = (i / 80) * Math.PI * 2;
    ringPts.push(new THREE.Vector3(Math.cos(a) * 3.15, 0.04, Math.sin(a) * 3.15));
  }
  const pedestalRing = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(ringPts),
    new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.75 }),
  );
  scene.add(pedestalRing);

  // Hardware-stenciled mirror floor reflecting the live SPU liquid metal sculpture!
  const floorTex = createMarbleTileTexture(256);
  floorTex.repeat.set(6, 6);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshStandardMaterial({
      color: 0x3b4152,
      map: floorTex,
      roughness: 0.14,
      metalness: 0.45,
      envMapIntensity: 1.35,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0;
  floor.userData.rsxReflectable = false;
  scene.add(floor);

  const BALL_COUNT = 10;
  const balls = new Float32Array(BALL_COUNT * 4);
  let colorMode = 0; // 0=liquid mercury, 1=molten gold, 2=iridescent pearl (follows HDRI!)

  const demo: ShowcaseDemo = {
    id: "mercury",
    shortName: "2 SPU Metal",
    title: "Cell 6xSPU Liquid Metal (Marching Cubes)",
    subtitle: "6 Hardware SPUs SIMD Isosurface + Smooth Normals + Mirror + HDRI",
    badge: "6x CELL SPU",
    usesSpu: true,
    supportsHdri: true,
    scene,
    defaultYaw: 0.55,
    defaultPitch: 0.24,
    defaultDistance: 7.4,
    targetY: 1.65,
    sky: initial.sky,
    mirror: {
      enabled: true,
      planeY: 0,
      reflectivity: 0.52,
      mesh: floor,
    },
    bloom: { enabled: true, threshold: 0.62, intensity: 0.58 },
    applyHdri(preset) {
      scene.environment = preset.tex;
      hemi.color.setHex(preset.hemiSky);
      hemi.groundColor.setHex(preset.hemiGnd);
      hemi.intensity = preset.hemiInt * 0.9;
      keyLight.color.setHex(preset.sunCol);
      mcMat.envMapIntensity = preset.envInt * 1.12;
      demo.sky = preset.sky;
      colorMode = preset.id === "sunset" ? 1 : preset.id === "studio" ? 2 : 0;
    },
    update(t) {
      // 10 harmonious orbiting metaballs stretching, bridging & splitting like T-1000 liquid metal!
      balls[0] = Math.sin(t * 0.72) * 0.25;
      balls[1] = Math.cos(t * 0.58) * 0.20;
      balls[2] = Math.sin(t * 0.49) * 0.22;
      balls[3] = 0.42; // central liquid core

      for (let i = 1; i < BALL_COUNT; i++) {
        const p = i * 1.47;
        const speed = 0.65 + (i % 3) * 0.26;
        const rad = 0.98 + 0.52 * Math.sin(t * 0.62 + p);
        const o = i * 4;
        balls[o + 0] = Math.cos(t * speed + p) * rad;
        balls[o + 1] = Math.sin(t * (speed * 1.27) + p * 1.7) * (0.95 + 0.34 * Math.cos(t * 0.75 + i));
        balls[o + 2] = Math.sin(t * speed * 0.91 + p * 0.8) * rad;
        balls[o + 3] = 0.16 + (i % 4) * 0.042;
      }

      if (mcGeoId > 0) {
        renderer.spuMarchingCubes(mcGeoId, 34, 2.35, 1.95, t, colorMode, balls);
      }

      ptRimA.position.set(Math.cos(t * 0.8) * 4.5, 2.8, Math.sin(t * 0.8) * 4.5);
      ptRimB.position.set(Math.cos(t * 0.8 + Math.PI) * 4.5, 1.6, Math.sin(t * 0.8 + Math.PI) * 4.5);
      pedestalRing.rotation.y = t * 0.18;
    },
  };
  return demo;
}

/** Demo 3: ThreeRT "Living Earth" (2K NASA Blue/Black Marble + Clouds + Rayleigh/Twilight Atmosphere + LROC Moon + 6×SPU 16K Cosmos). */
function createSpuGalaxyDemo(renderer: RSXRenderer): ShowcaseDemo {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x02040a);

  // Crisp three-quarter crescent solar lighting (matches ThreeRT Omarchy Orbital — Living Earth)
  scene.add(new THREE.HemisphereLight(0x162440, 0x050810, 0.025));
  const sun = new THREE.DirectionalLight(0xfff6ea, 1.48);
  sun.position.set(8.4, 2.0, -0.9);
  scene.add(sun);

  // Earth axial obliquity (23.44 deg tilt)
  const earthTilt = new THREE.Group();
  earthTilt.rotation.z = THREE.MathUtils.degToRad(-23.44);
  earthTilt.rotation.x = THREE.MathUtils.degToRad(11.5);
  scene.add(earthTilt);

  const EARTH_R = 1.82;
  const earthGeo = new THREE.SphereGeometry(EARTH_R, 64, 64);
  earthGeo.computeTangents();

  let earthMesh: THREE.Mesh;
  let cloudShadowMesh: THREE.Mesh | null = null;
  let cloudMesh: THREE.Mesh | null = null;
  let moonMesh: THREE.Mesh;

  if (hasPack()) {
    const dayTex = loadPakRgbTexture("earth:day", 2048, 1024, true);
    const nightTex = loadPakRgbTexture("earth:night", 1024, 512, true);
    const brcTex = loadPakRgbTexture("earth:brc", 1024, 512, true);
    const normalTex = loadPakRgbTexture("earth:normal", 1024, 512, true);

    earthMesh = new THREE.Mesh(
      earthGeo,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: dayTex,
        roughnessMap: brcTex,
        emissiveMap: nightTex,
        normalMap: normalTex,
        emissive: 0xffffff,
        roughness: 1.0,
        metalness: 0.04,
      }),
    );
    earthMesh.userData.rsxShader = "earth";
    earthTilt.add(earthMesh);

    // Elevated drifting NASA satellite cloud deck + synced soft ground drop-shadow shell
    const brcBytes = pakGet("earth:brc");
    const cw = 1024, ch = 512;
    const cloudRgba = new Uint8Array(cw * ch * 4);
    for (let i = 0; i < cw * ch; i++) {
      const c = brcBytes[i * 3 + 2]! / 255;
      const t = Math.max(0, Math.min(1, (c - 0.12) / (0.72 - 0.12)));
      const alpha = t * t * (3 - 2 * t) * 0.94;
      const o = i * 4;
      cloudRgba[o + 0] = 255;
      cloudRgba[o + 1] = 255;
      cloudRgba[o + 2] = 255;
      cloudRgba[o + 3] = Math.round(alpha * 255);
    }
    const cloudTex = new THREE.DataTexture(cloudRgba, cw, ch, THREE.RGBAFormat);
    cloudTex.wrapS = THREE.RepeatWrapping;
    cloudTex.wrapT = THREE.ClampToEdgeWrapping;
    cloudTex.magFilter = THREE.LinearFilter;
    cloudTex.needsUpdate = true;

    // Soft drifting cloud shadow directly over continents & oceans (casts 3D altitude cue!)
    cloudShadowMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_R * 1.005, 48, 36),
      new THREE.MeshBasicMaterial({
        color: 0x050914,
        map: cloudTex,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      }),
    );
    cloudShadowMesh.renderOrder = 1;
    earthTilt.add(cloudShadowMesh);

    // High-altitude sunlit NASA cloud deck floating cleanly above continents & oceans
    cloudMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_R * 1.018, 48, 36),
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: cloudTex,
        roughness: 0.95,
        metalness: 0.0,
        envMapIntensity: 0.03,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
      }),
    );
    cloudMesh.renderOrder = 2;
    earthTilt.add(cloudMesh);

    // Outer volumetric Rayleigh + Twilight atmospheric halo shell (BackSide additive)
    const atmoMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_R * 1.074, 48, 32),
      new THREE.MeshBasicMaterial({
        color: 0x4cb4ff,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    atmoMesh.userData.rsxShader = "atmo";
    atmoMesh.renderOrder = 3;
    earthTilt.add(atmoMesh);

    // Real NASA LROC cratered Moon orbiting Earth
    const moonTex = loadPakRgbTexture("moon:albedo", 512, 256, true);
    moonMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 36, 28),
      new THREE.MeshStandardMaterial({
        color: 0xd8dce4,
        map: moonTex,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.12,
      }),
    );
    scene.add(moonMesh);
  } else {
    const planetTex = createPlanetTexture(256, 128);
    earthMesh = new THREE.Mesh(
      earthGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, map: planetTex, roughness: 0.45, metalness: 0.1 }),
    );
    earthTilt.add(earthMesh);
    moonMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.32, 2),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.72, metalness: 0.15 }),
    );
    scene.add(moonMesh);
  }

  // Start Earth longitude so Europe/Africa/Atlantic meet the sunset terminator while Americas/Europe cities blaze at night!
  // Offset clouds by +1.05 rad so dramatic swirling weather fronts sweep visibly right over Europe, Africa, and the oceans!
  const BASE_LON = -1.35;
  const CLOUD_LON = BASE_LON + 1.05;
  earthMesh.rotation.y = BASE_LON;
  if (cloudMesh) cloudMesh.rotation.y = CLOUD_LON;
  if (cloudShadowMesh) cloudShadowMesh.rotation.y = CLOUD_LON - 0.016;

  // 16,384 live deep-space cosmos + subtle orbital nebula stars simulated across 6 Cell SPUs!
  const PARTICLE_COUNT = 16384;
  const spuParticlesGeo = new THREE.BufferGeometry();
  const spuPartGeoId = renderer.createSpuGeometry(spuParticlesGeo, PARTICLE_COUNT);
  renderer.spuInitParticles(PARTICLE_COUNT, 7.5, 32.0);

  const nebulaPoints = new THREE.Points(
    spuParticlesGeo,
    new THREE.PointsMaterial({
      size: 2.6,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  scene.add(nebulaPoints);

  return {
    id: "galaxy",
    shortName: "3 Earth",
    title: "Living Earth & 6xSPU 16K Cosmos",
    subtitle: "2K NASA Blue/Black Marble + Clouds + Rayleigh Halo + 6xSPU 16K Stars",
    badge: "LIVING EARTH",
    usesSpu: true,
    supportsHdri: false,
    scene,
    defaultYaw: -0.18,
    defaultPitch: 0.10,
    defaultDistance: 7.35,
    targetY: 0.26,
    sky: {
      enabled: true,
      zenith: 0x010207,
      horizon: 0x050b18,
      ground: 0x010206,
      sunDirection: new THREE.Vector3(8.4, 2.0, -0.9).normalize(),
      sunColor: 0xffd7a8,
    },
    mirror: null,
    bloom: { enabled: true, threshold: 0.58, intensity: 0.68 },
    update(t) {
      earthMesh.rotation.y = BASE_LON + t * 0.065;
      if (cloudMesh) {
        const cRot = CLOUD_LON + t * 0.088; // Independent atmospheric cloud drift!
        cloudMesh.rotation.y = cRot;
        if (cloudShadowMesh) {
          cloudShadowMesh.rotation.y = cRot - 0.016;
          cloudShadowMesh.rotation.x = -0.008;
        }
      }

      const ma = 2.45 + t * 0.16;
      moonMesh.position.set(Math.cos(ma) * 4.6, 0.75 + Math.sin(ma * 0.8) * 0.45, Math.sin(ma) * 4.6);
      moonMesh.rotation.y = ma + Math.PI;

      if (spuPartGeoId > 0) {
        renderer.spuStepParticles(spuPartGeoId, PARTICLE_COUNT, t, 0.45, 0.18);
      }
    },
  };
}

/** Demo 4: Classic Three.js InstancedMesh Kinetic Wave (196 Lit Metallic Pillars + Bloom). */
function createInstancedDemo(): ShowcaseDemo {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x060913);
  scene.fog = new THREE.FogExp2(0x070d1c, 0.026);

  scene.add(new THREE.HemisphereLight(0x7dd3fc, 0x1e1b4b, 0.55));
  const dir = new THREE.DirectionalLight(0xfff5e4, 1.45);
  dir.position.set(6, 10, 6);
  scene.add(dir);

  const pt0 = new THREE.PointLight(0x22d3ee, 3.2, 22);
  const pt1 = new THREE.PointLight(0xf43f5e, 3.0, 22);
  const pt2 = new THREE.PointLight(0xa855f7, 2.8, 22);
  scene.add(pt0, pt1, pt2);

  const GRID = 14;
  const COUNT = GRID * GRID;
  const spacing = 0.68;
  const half = (GRID - 1) * 0.5 * spacing;

  const techTex = createTechPanelTexture(128);
  const boxGeo = new THREE.BoxGeometry(0.50, 1.0, 0.50);
  const boxMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: techTex,
    metalness: 0.84,
    roughness: 0.20,
    envMapIntensity: 1.25,
  });
  const instanced = new THREE.InstancedMesh(boxGeo, boxMat, COUNT);
  instanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const color = new THREE.Color();
  for (let i = 0; i < COUNT; i++) {
    instanced.setColorAt(i, color.setHex(0x38bdf8));
  }
  scene.add(instanced);

  const ringPts: THREE.Vector3[] = [];
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    ringPts.push(new THREE.Vector3(Math.cos(a) * 6.4, 0, Math.sin(a) * 6.4));
  }
  const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
  const accentRing = new THREE.LineLoop(
    ringGeo,
    new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72 }),
  );
  accentRing.position.y = 2.4;
  scene.add(accentRing);

  const core = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.68, 0),
    new THREE.MeshPhysicalMaterial({
      color: 0x7dd3fc,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.95,
      metalness: 0.95,
      roughness: 0.08,
      envMapIntensity: 1.4,
    }),
  );
  core.position.set(0, 2.7, 0);
  scene.add(core);

  const matArr = instanced.instanceMatrix.array as Float32Array;
  const colArr = instanced.instanceColor!.array as Float32Array;

  return {
    id: "instanced",
    shortName: "4 Wave",
    title: "Instanced Kinetic Wave (196 PBR Pillars)",
    subtitle: "THREE.InstancedMesh Zero-Copy Batching + Dynamic Colors + Bloom",
    badge: "196 INSTANCES",
    usesSpu: false,
    supportsHdri: false,
    scene,
    defaultYaw: 0.68,
    defaultPitch: 0.42,
    defaultDistance: 12.0,
    targetY: 1.05,
    sky: {
      enabled: true,
      zenith: 0x040714,
      horizon: 0x132645,
      ground: 0x05070e,
      sunDirection: new THREE.Vector3(-0.4, 0.5, -0.76),
      sunColor: 0x38bdf8,
    },
    mirror: null,
    bloom: { enabled: true, threshold: 0.54, intensity: 0.70 },
    update(t) {
      let idx = 0;
      for (let gz = 0; gz < GRID; gz++) {
        const z = gz * spacing - half;
        for (let gx = 0; gx < GRID; gx++) {
          const x = gx * spacing - half;
          const dist = Math.hypot(x, z);
          const wave1 = Math.sin(dist * 1.15 - t * 2.6);
          const wave2 = Math.cos(x * 0.72 + t * 1.5) * Math.sin(z * 0.72 - t * 1.2);
          const h = 0.55 + Math.max(0.05, (wave1 * 0.65 + wave2 * 0.35 + 1.0) * 1.18);

          const ang = wave1 * 0.35;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const m = idx * 16;
          matArr[m + 0] = ca;   matArr[m + 1] = 0; matArr[m + 2] = -sa; matArr[m + 3] = 0;
          matArr[m + 4] = 0;    matArr[m + 5] = h; matArr[m + 6] = 0;   matArr[m + 7] = 0;
          matArr[m + 8] = sa;   matArr[m + 9] = 0; matArr[m + 10] = ca; matArr[m + 11] = 0;
          matArr[m + 12] = x;   matArr[m + 13] = h * 0.5 - 0.6; matArr[m + 14] = z; matArr[m + 15] = 1;

          const u = Math.max(0, Math.min(1, (h - 0.6) * 0.42));
          const c3 = idx * 3;
          colArr[c3 + 0] = 0.08 + u * u * 0.92;
          colArr[c3 + 1] = 0.25 + u * 0.68;
          colArr[c3 + 2] = 0.95 - u * 0.62;
          idx++;
        }
      }
      instanced.instanceMatrix.needsUpdate = true;
      instanced.instanceColor!.needsUpdate = true;

      pt0.position.set(Math.cos(t * 0.9) * 5.2, 3.2, Math.sin(t * 0.9) * 5.2);
      pt1.position.set(Math.cos(t * 0.9 + 2.1) * 5.2, 2.8, Math.sin(t * 0.9 + 2.1) * 5.2);
      pt2.position.set(Math.cos(t * 0.9 + 4.2) * 5.2, 3.5, Math.sin(t * 0.9 + 4.2) * 5.2);

      core.position.y = 2.75 + Math.sin(t * 2.1) * 0.25;
      core.rotation.y = t * 1.1;
      core.rotation.x = t * 0.5;
      accentRing.rotation.y = -t * 0.25;
      accentRing.rotation.z = Math.sin(t * 0.7) * 0.12;
    },
  };
}

export function createShowcaseDemos(renderer: RSXRenderer, presets: HdriPreset[]): ShowcaseDemo[] {
  return [
    createDamagedHelmetDemo(presets),
    createSpuMercuryDemo(renderer, presets),
    createSpuGalaxyDemo(renderer),
    createInstancedDemo(),
  ];
}
