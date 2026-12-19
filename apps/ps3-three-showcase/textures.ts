// Procedural THREE.DataTexture generators for the Three.js r187 PS3 RSX showcase.
import * as THREE from "three";

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += vnoise(x * freq, y * freq) * amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

function clamp255(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Veined obsidian & brushed slate checkerboard floor tile for planar mirror showroom. */
export function createMarbleTileTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const half = size >> 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tile = ((x < half ? 0 : 1) ^ (y < half ? 0 : 1)) === 0;
      const gx = x % half;
      const gy = y % half;
      const grout = gx < 2 || gy < 2 || gx >= half - 2 || gy >= half - 2;

      const u = (x / size) * 4.0;
      const v = (y / size) * 4.0;
      const n = fbm(u, v, 4);
      const vein = Math.pow(Math.abs(Math.sin((u * 2.2 + v * 1.4 + n * 3.1) * Math.PI)), 10);

      let r: number, g: number, b: number;
      if (grout) {
        r = 16; g = 22; b = 34;
      } else if (tile) {
        // Deep obsidian marble with subtle gold/cyan mineral veins
        r = 24 + n * 18 + vein * 42;
        g = 30 + n * 22 + vein * 52;
        b = 46 + n * 28 + vein * 68;
      } else {
        // Brushed midnight titanium tile
        r = 44 + n * 26 + vein * 28;
        g = 52 + n * 30 + vein * 34;
        b = 72 + n * 34 + vein * 44;
      }

      const idx = (y * size + x) * 4;
      data[idx + 0] = clamp255(r);
      data[idx + 1] = clamp255(g);
      data[idx + 2] = clamp255(b);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Procedural high-detail exoplanet albedo map (deep oceans, emerald continents, deserts, snow, clouds). */
export function createPlanetTexture(width = 256, height = 128): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    const lat = Math.abs(v - 0.5) * 2.0; // 0 equator, 1 poles
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const angle = u * Math.PI * 2.0;
      // Seamless cylindrical noise coordinates around longitude
      const nx = Math.cos(angle) * 2.2 + 3.5;
      const nz = Math.sin(angle) * 2.2 + 3.5;
      const ny = v * 4.4;
      const elev = fbm(nx + ny * 0.35, nz + ny * 1.15, 5);
      const moisture = fbm(nx * 1.7 + 11.2, nz * 1.7 + ny * 1.4, 4);
      const cloud = fbm(nx * 2.5 - 4.0, nz * 2.5 + ny * 2.1 + 7.0, 4);

      let r: number, g: number, b: number;
      if (lat > 0.80 + (elev - 0.5) * 0.16) {
        // Polar ice caps
        r = 228; g = 238; b = 248;
      } else if (elev < 0.49) {
        // Ocean depth gradient + shallow turquoise shelves
        const depth = Math.max(0, Math.min(1, elev / 0.49));
        r = 12 + depth * 28;
        g = 38 + depth * 92;
        b = 98 + depth * 105;
      } else if (elev < 0.53) {
        // Sandy coastlines
        r = 188; g = 172; b = 126;
      } else if (elev < 0.72) {
        // Lush emerald highlands -> golden savanna
        const lush = Math.max(0, Math.min(1, (moisture - 0.35) * 2.4));
        r = 152 * (1 - lush) + 34 * lush;
        g = 128 * (1 - lush) + 126 * lush;
        b = 76 * (1 - lush) + 58 * lush;
      } else {
        // Alpine rocky peaks & snow ridges
        const snow = Math.max(0, Math.min(1, (elev - 0.75) * 7.0));
        r = 112 * (1 - snow) + 235 * snow;
        g = 104 * (1 - snow) + 240 * snow;
        b = 100 * (1 - snow) + 248 * snow;
      }

      // Wispy atmospheric cloud bands
      if (cloud > 0.58) {
        const ca = Math.min(0.75, (cloud - 0.58) * 3.1);
        r = r * (1 - ca) + 245 * ca;
        g = g * (1 - ca) + 250 * ca;
        b = b * (1 - ca) + 255 * ca;
      }

      const idx = (y * width + x) * 4;
      data[idx + 0] = clamp255(r);
      data[idx + 1] = clamp255(g);
      data[idx + 2] = clamp255(b);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Concentric banded planetary ring texture with Cassini-style gaps. */
export function createRingTexture(size = 128): THREE.DataTexture {
  const data = new Uint8Array(size * 4 * 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < size; x++) {
      const t = x / (size - 1);
      const bands =
        0.55 +
        0.25 * Math.sin(t * Math.PI * 18) +
        0.15 * Math.sin(t * Math.PI * 46) +
        0.10 * Math.cos(t * Math.PI * 9);
      const edgeFade = Math.sin(t * Math.PI);
      const cassiniGap = t > 0.54 && t < 0.62 ? 0.14 : 1.0;
      const alpha = Math.max(0, Math.min(1, edgeFade * 1.25 * cassiniGap * (0.45 + 0.55 * bands)));

      const r = 180 + 68 * bands;
      const g = 165 + 58 * bands;
      const b = 148 + 90 * (1 - t);

      const idx = (y * size + x) * 4;
      data[idx + 0] = clamp255(r);
      data[idx + 1] = clamp255(g);
      data[idx + 2] = clamp255(b);
      data[idx + 3] = clamp255(alpha * 225);
    }
  }
  const tex = new THREE.DataTexture(data, size, 4, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Procedural brushed metallic grid / carbon accent texture for instanced pillars. */
export function createTechPanelTexture(size = 128): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const border = x < 5 || y < 5 || x >= size - 5 || y >= size - 5;
      const inner = x === 9 || y === 9 || x === size - 10 || y === size - 10;
      const brush = 0.92 + 0.08 * Math.sin((y / size) * Math.PI * 32);
      const base = border ? 145 : inner ? 245 : Math.round(218 * brush);
      const idx = (y * size + x) * 4;
      data[idx + 0] = base;
      data[idx + 1] = Math.min(255, base + (inner ? 10 : 4));
      data[idx + 2] = Math.min(255, base + (inner ? 15 : 10));
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural outdoor-courtyard / studio HDRI reflection panorama (inspired by Royal Esplanade).
 * Deep blue sky zenith, bright sunlit clouds, warm horizon buildings, and dark foliage/ground
 * so dark glass visors and brushed chrome armor reflect authentic high-contrast highlights.
 */
export function createOutdoorStudioEnvMap(width = 256, height = 128): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const elev = 1.0 - 2.0 * v; // +1 zenith, 0 horizon, -1 nadir
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const angle = u * Math.PI * 2.0;
      const nx = Math.cos(angle) * 2.1 + 4.0;
      const nz = Math.sin(angle) * 2.1 + 4.0;

      let r = 0, g = 0, b = 0;
      if (elev >= 0.0) {
        // Rich photographic daytime sky gradient (bright pale horizon -> deep cerulean zenith)
        const h = Math.pow(1.0 - elev, 1.8);
        r = 0.20 + 0.58 * h;
        g = 0.42 + 0.44 * h;
        b = 0.72 + 0.24 * h;

        // Soft sunlit cumulus clouds
        const cloud = fbm(nx * 1.4, nz * 1.4 + elev * 3.2, 4);
        if (cloud > 0.50) {
          const c = Math.min(1.0, (cloud - 0.50) * 3.2) * (1.0 - elev * 0.4);
          r = r * (1 - c) + 0.98 * c;
          g = g * (1 - c) + 0.97 * c;
          b = b * (1 - c) + 0.95 * c;
        }

        // Bright warm studio/sun key lobe (upper front-left)
        let du = Math.abs(u - 0.30);
        if (du > 0.5) du = 1.0 - du;
        const dv = Math.abs(elev - 0.42);
        const sunDist = Math.hypot(du * 3.2, dv * 2.6);
        const sun = Math.exp(-sunDist * sunDist * 9.0);
        r += sun * 0.95;
        g += sun * 0.90;
        b += sun * 0.78;

        // Secondary soft fill window on opposite side
        let du2 = Math.abs(u - 0.80);
        if (du2 > 0.5) du2 = 1.0 - du2;
        const dv2 = Math.abs(elev - 0.28);
        if (du2 < 0.14 && dv2 < 0.20) {
          const w = Math.min(1, (0.14 - du2) * 14) * Math.min(1, (0.20 - dv2) * 10);
          r += 0.45 * w;
          g += 0.48 * w;
          b += 0.55 * w;
        }
      } else {
        // Dark foliage & stone courtyard ground (gives dark glass visor its iconic deep contrast!)
        const depth = Math.min(1.0, -elev * 3.5);
        const treeLine = elev > -0.18 ? 1.0 - (-elev / 0.18) : 0.0;
        const foliage = fbm(nx * 2.8, nz * 2.8 + elev * 5.0, 3);
        // Dark olive-slate ground with subtle warm stone patches
        r = 0.10 + foliage * 0.14 + treeLine * 0.10;
        g = 0.13 + foliage * 0.17 + treeLine * 0.14;
        b = 0.10 + foliage * 0.11 + treeLine * 0.08;
        r *= 1.0 - depth * 0.42;
        g *= 1.0 - depth * 0.42;
        b *= 1.0 - depth * 0.42;
      }

      const idx = (y * width + x) * 4;
      data[idx + 0] = clamp255(r * 255);
      data[idx + 1] = clamp255(g * 255);
      data[idx + 2] = clamp255(b * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
