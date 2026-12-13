// One integer command per guest turn. The native driver returns the 16
// instrument words of src/trip.c without allocating a JS object per frame.
export interface Cruise {
  night: boolean;
  overview: boolean;
  paused: boolean;
  help: boolean;
  rate: number;
  zoom: number;
  jump: 0 | 1 | 2;
}

export function initial(): Cruise {
  return { night: false, overview: false, paused: false, help: false, rate: 1, zoom: 0, jump: 0 };
}

export function command(s: Cruise): number {
  return s.rate | (s.night ? 16 : 0) | (s.overview ? 32 : 0)
    | (s.paused || s.help ? 64 : 0) | (s.zoom << 7) | (s.jump << 9);
}

export function tenths(n: number): string {
  return `${(n / 10) | 0}.${n % 10}`;
}

export function reading(m: number): number {
  const step = m < 100 ? 1 : m < 995 ? 10 : 100;
  return (((m + step / 2) / step) | 0) * step;
}

export function metres(m: number): string {
  return String(reading(m));
}

export function distance(m: number): string {
  return m < 995 ? metres(m) + " 米" : tenths(((m + 50) / 100) | 0) + " km";
}

const two = (value: number) => value < 10 ? "0" + value : String(value);
export function clock(elapsed: number): string {
  const minutes = (9 * 60 + 41 + elapsed) % 1440;
  return two((minutes / 60) | 0) + ":" + two(minutes % 60);
}
