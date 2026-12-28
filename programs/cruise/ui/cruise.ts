// The session owns controls. Any presentation can send these verbs through
// pocket.overlay and consumes the same partial state updates.
export type Command = "rate" | "map" | "theme" | "zoom" | "pause" | "help" |
  "next" | "previous" | "cityNext" | "cityBack" | "language" | "camera";

export interface State {
  city: string;
  language: string;
  cities: number;
  stops: number;
  km: number;
  rate: number;
  night: boolean;
  overview: boolean;
  paused: boolean;
  help: boolean;
  english: boolean;
  camera: number;
  zoom: number;
  turn: string;
  destination: string;
  district: string;
  road: string;
}

export type Update = Partial<State> & {
  t: [speed: number, limit: number, battery: number, wait: number, turnMetres: number,
    remaining: number, minutes: number, travelledTenths: number, elapsedMinutes: number,
    lap: number, progress: number, turnDegrees: number, acceleration: number];
};

export function tenths(n: number): string {
  return ((n / 10) | 0) + "." + (n % 10);
}

export function distance(m: number): string {
  return m < 995 ? m + " m" : tenths(((m + 50) / 100) | 0) + " km";
}

const two = (v: number) => v < 10 ? "0" + v : String(v);
export function clock(elapsed: number): string {
  const minutes = (9 * 60 + 41 + elapsed) % 1440;
  return two((minutes / 60) | 0) + ":" + two(minutes % 60);
}

// Street names have different lengths in each alphabet. Keep the final
// street type on screen when shortening an English instruction.
export function label(s: string, cells: number): string {
  let used = 0;
  let cut = 0;
  for (let i = 0; i < s.length; ++i) {
    used += s.charCodeAt(i) >= 0x3000 ? 2 : /[iljt'., ]/.test(s[i]!) ? 0.55 : /[WMQ]/.test(s[i]!) ? 1.6 : 1;
    if (used <= cells - 1.5) cut = i + 1;
  }
  if (used <= cells) return s;
  const suffix = s.match(/ (?:Blvd|Rd|Ave|St|Hwy)$/)?.[0] ?? "";
  return s.slice(0, Math.max(1, cut - suffix.length)).trim() + "…" + suffix;
}
