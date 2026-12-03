// The screens the homepage names: the hero's frame, the to-scale row in the
// devices section, and the frames site/screens/render.ts draws for that row.
// `source` records where each entry's facts come from; an entry without one is
// listed by the project owner and has no record in a repository yet.

export interface Screen {
  id: string;
  /** Short name, as the rendered frame and the row's caption print it. */
  name: string;
  /** Full name, as the hero's size tag prints it. */
  full: string;
  /** Panel pixels. Absent: the hero draws a 4:3 frame and prints no size. */
  px?: readonly [number, number];
  /** Second panel under the first, in its own pixels. */
  second?: readonly [number, number];
  /** Panel diagonal in inches; an entry with one stands in the to-scale row. */
  inches?: number;
  /** Logical viewport and density the row's frame is drawn at. */
  logical?: readonly [number, number];
  density?: number;
  round?: boolean;
  /** Grayscale e-ink: black on paper. */
  ink?: boolean;
  /** The headline's third line while the hero shows this screen. */
  hero?: string;
  facts?: readonly (readonly [string, string])[];
  source?: string;
}

export const SCREENS: readonly Screen[] = [
  { id: "psp", name: "PSP", full: "Sony PSP", px: [480, 272], inches: 4.3, logical: [480, 272], density: 1, hero: "on a PSP.",
    facts: [["CPU", "333 MHz MIPS"], ["Memory", "32 MB"], ["Year", "2004"]], source: "hosts/psp; museum.pocketlab.build" },
  { id: "stopwatch", name: "ESP32-S3", full: "ESP32-S3, M5Stack StopWatch", px: [466, 466], inches: 1.75, logical: [233, 233], density: 2, round: true, hero: "on an ESP32.",
    facts: [["Memory", "8 MB"]], source: "pocket-nexus/m5stack-firmware README" },
  { id: "kindle", name: "Kindle", full: "Kindle Paperwhite 5", px: [1236, 1648], inches: 6.8, logical: [309, 412], density: 4, ink: true, hero: "on a Kindle.",
    facts: [["CPU", "ARMv7"], ["Panel", "E Ink"]], source: "pocketjs#191: hardware pass on firmware 5.19.2, branch agent/kindle-hero, not merged" },
  { id: "3ds", name: "3DS", full: "Nintendo 3DS", px: [400, 240], second: [320, 240], inches: 3.53, logical: [400, 240], density: 1, hero: "on a 3DS.",
    facts: [["CPU", "ARM11"], ["Memory", "256 MB"], ["Screens", "2"]], source: "hosts/3ds-runtime; museum.pocketlab.build (New 3DS memory)" },
  { id: "e7", name: "Nokia E7", full: "Nokia E7, Symbian Belle", px: [640, 360], inches: 4, logical: [640, 360], density: 1, hero: "on Symbian.",
    facts: [["CPU", "680 MHz ARM11"], ["Memory", "256 MB"], ["Year", "2011"]], source: "hosts/symbian-e7-dev; museum.pocketlab.build" },
  { id: "nano", name: "iPod nano", full: "iPod nano 2G", px: [176, 132], inches: 1.5, logical: [176, 132], density: 1, hero: "on an iPod nano.",
    facts: [["CPU", "192 MHz ARM9"]], source: "programs/ipodnano/README.md: MicroTS AOT in a Rockbox plugin" },
  { id: "vita", name: "PS Vita", full: "PS Vita", px: [960, 544], inches: 5, logical: [480, 272], density: 2, hero: "on a PS Vita.",
    facts: [["CPU", "Cortex-A9 ×4"], ["Memory", "512 MB"], ["Year", "2011"]], source: "hosts/vita; museum.pocketlab.build" },
  { id: "uefi", name: "UEFI", full: "UEFI, before any OS", hero: "on UEFI." },
  { id: "bb", name: "BlackBerry", full: "BlackBerry Classic", px: [720, 720], inches: 3.5, logical: [360, 360], density: 2, hero: "on a BlackBerry.",
    facts: [["CPU", "1.5 GHz Krait"], ["Memory", "2 GB"], ["Year", "2014"]], source: "site/content/blog/blackberry-classic.md" },
  { id: "rgds", name: "RG DS Plus", full: "Anbernic RG DS Plus", px: [1024, 768], second: [1024, 768], hero: "on a Linux handheld.",
    source: "pocket-nexus/omarchy-pocket README" },
  { id: "touch4", name: "iPod touch", full: "iPod touch 4", px: [640, 960], inches: 3.5, logical: [320, 480], density: 2, hero: "on an iPod touch.",
    facts: [["Memory", "256 MB"], ["Year", "2010"]], source: "docs/IPODTOUCH4.md" },
  { id: "uconsole", name: "uConsole", full: "ClockworkPi uConsole", px: [1280, 720], inches: 5, logical: [640, 360], density: 2, hero: "on a uConsole.",
    facts: [["Board", "Pi CM4"]], source: "pocket-nexus/omarchy-pocket docs/clockwork-uconsole.md" },
  { id: "ps3", name: "PS3", full: "PlayStation 3", px: [1920, 1080], hero: "on a PS3.", source: "programs/ps3/README.md; pocketjs#780" },
  { id: "iphone2g", name: "iPhone", full: "iPhone 2G", px: [320, 480], inches: 3.5, logical: [320, 480], density: 1,
    facts: [["CPU", "412 MHz ARM11"], ["Memory", "128 MB"], ["Year", "2007"]], source: "site/content/blog/pocketjs-on-the-first-iphone.md" },
  { id: "m8", name: "Meizu M8", full: "Meizu M8, Windows CE", px: [480, 720], inches: 3.4, logical: [240, 360], density: 2,
    facts: [["CPU", "667 MHz ARM11"], ["Memory", "256 MB"]], source: "site/content/blog/pocketjs-on-windows-ce.md; museum.pocketlab.build" },
  { id: "pocketbook", name: "PocketBook", full: "PocketBook Verse", px: [758, 1024], inches: 6, logical: [379, 512], density: 2, ink: true,
    facts: [["CPU", "1 GHz ×2"], ["Memory", "512 MB"]], source: "programs/pocketbook/README.md; museum.pocketlab.build" },
  { id: "tab5", name: "ESP32-P4", full: "ESP32-P4, M5Stack Tab5", px: [1280, 720], inches: 5, logical: [640, 360], density: 2,
    facts: [["CPU", "400 MHz RISC-V"], ["Memory", "32 MB"]], source: "pocket-nexus/m5stack-firmware README; museum.pocketlab.build" },
  { id: "sticks3", name: "StickS3", full: "M5Stack StickS3", px: [135, 240], inches: 1.14, logical: [135, 240], density: 1,
    facts: [["Memory", "8 MB"]], source: "pocket-nexus/m5stack-firmware README" },
];

/** Left to right in the to-scale row: sizes and shapes alternate. */
export const ROW = ["psp", "touch4", "kindle", "stopwatch", "vita", "bb", "nano", "3ds", "pocketbook", "sticks3", "tab5", "iphone2g", "e7", "m8", "uconsole"] as const;

export const screenById = (id: string): Screen => {
  const found = SCREENS.find((screen) => screen.id === id);
  if (!found) throw new Error(`site/screens: no screen "${id}"`);
  return found;
};
