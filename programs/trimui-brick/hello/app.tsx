import { createSignal, For } from "solid-js";
import { Text, View } from "@pocketjs/framework/components";
import { onFrame } from "@pocketjs/framework/lifecycle";
import { BTN } from "@pocketjs/framework/input";
import { createWavPlayer, type WavPcm } from "@pocketjs/framework/audio";

// Button labels in the Brick's layout, one row each: D-pad, face buttons
// (positional, CIRCLE = printed A), shoulders (L2/R2 = ZL/ZR) and Select/Start.
const ROWS: readonly (readonly [string, number])[][] = [
  [["UP", BTN.UP], ["DOWN", BTN.DOWN], ["LEFT", BTN.LEFT], ["RIGHT", BTN.RIGHT]],
  [["CROSS", BTN.CROSS], ["CIRCLE", BTN.CIRCLE], ["SQUARE", BTN.SQUARE], ["TRIANGLE", BTN.TRIANGLE]],
  [["L1", BTN.LTRIGGER], ["R1", BTN.RTRIGGER], ["L2", BTN.ZL], ["R2", BTN.ZR]],
  [["SELECT", BTN.SELECT], ["START", BTN.START]],
];

// One tone per label in reading order: a C-major run upward from C5, 120 ms
// at 22 050 Hz mono, with 5 ms fades so the beeps do not click.
const RATE = 22050;
const STEPS = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19, 21, 23];
function tone(semitones: number): WavPcm {
  const freq = 523.25 * 2 ** (semitones / 12);
  const frames = Math.round(RATE * 0.12);
  const fade = Math.round(RATE * 0.005);
  const data = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    const envelope = Math.min(1, i / fade, (frames - 1 - i) / fade);
    data[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / RATE) * envelope * 8000);
  }
  return { sampleRate: RATE, channels: 1, frames, data };
}
const BEEPS = ROWS.flat().map(([, mask], i) => [mask, tone(STEPS[i])] as const);

export default function App() {
  const [held, setHeld] = createSignal(0);
  const [underruns, setUnderruns] = createSignal(0);
  const player = createWavPlayer();
  let previous = 0;
  // onFrame gets the held mask every frame, so a label clears on release; a
  // new press replaces the beep that is playing.
  onFrame((buttons) => {
    const pressed = buttons & ~previous;
    previous = buttons;
    for (const [mask, pcm] of BEEPS) {
      if (pressed & mask) {
        player.loadPcm(pcm);
        player.play();
      }
    }
    player.pump();
    setHeld(buttons);
    setUnderruns(player.stats().underruns);
  });
  return (
    <View class="w-full h-full flex-col bg-slate-950 items-center justify-center gap-4">
      <Text class="text-lg text-white font-bold">PocketJS on the Brick</Text>
      <Text class="text-sm text-slate-400">Press a button to beep. Menu quits.</Text>
      <For each={ROWS}>
        {(row) => (
          <View class="flex-row gap-2">
            <For each={row}>
              {([label, mask]) => (
                <View class={held() & mask ? "w-24 h-10 rounded-lg bg-blue-600 items-center justify-center" : "w-24 h-10 rounded-lg bg-slate-800 items-center justify-center"}>
                  <Text class="text-sm text-white">{label}</Text>
                </View>
              )}
            </For>
          </View>
        )}
      </For>
      <Text class="text-sm text-slate-400">{`underruns: ${underruns()}`}</Text>
    </View>
  );
}
