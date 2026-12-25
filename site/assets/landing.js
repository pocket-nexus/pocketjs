// The homepage's interactions: the hero's screen frame, framework code tabs,
// the Proving Ground's memory field, UI capability tabs, the live PocketUI
// gallery and its themes, the closing call's frame, video visibility playback,
// and community wall.
import "./community.js";
import { heroScreens } from "./hero-screens.js";
import { liveUI } from "./live-ui.js";
import { SCREENS } from "../screens/devices.ts";

const hero = document.querySelector("[data-hero-screens]");
if (hero) heroScreens(hero);

const select = (buttons, key, value) => {
  for (const button of buttons) {
    const on = button.dataset[key] === value;
    button.classList.toggle("on", on);
    button.setAttribute(button.getAttribute("role") === "tab" ? "aria-selected" : "aria-pressed", String(on));
  }
};

// Framework / Adapter SDK code tabs.
const codeTabs = [...document.querySelectorAll("[data-bcode]")];
const showCode = (id) => {
  select(codeTabs, "bcode", id);
  for (const pre of document.querySelectorAll("[data-bpre]")) {
    pre.classList.toggle("on", pre.dataset.bpre === id);
  }
};
for (const tab of codeTabs) tab.addEventListener("click", () => showCode(tab.dataset.bcode));
if (codeTabs.length) showCode(codeTabs[0].dataset.bcode);

// The Proving Ground: the 1,536 squares fill out from the one 8 MB square when the field comes into view.
const floor = document.querySelector("[data-floor]");
if (floor && "IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const sweeps = [...floor.querySelectorAll("[data-sweep]")];
  for (const circle of sweeps) circle.setAttribute("r", "0");
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    io.disconnect();
    const start = performance.now();
    const grow = (now) => {
      const k = Math.min(1, (now - start) / 1800);
      const eased = 1 - (1 - k) ** 3;
      for (const circle of sweeps) circle.setAttribute("r", String(Number(circle.dataset.sweep) * eased));
      if (k < 1) requestAnimationFrame(grow);
    };
    requestAnimationFrame(grow);
  }, { threshold: 0.35 });
  io.observe(floor.querySelector(".fl-vis"));
}

// UI capability tabs.
const capTabs = [...document.querySelectorAll("[data-cap]")];
const showCap = (id) => {
  select(capTabs, "cap", id);
  for (const pane of document.querySelectorAll("[data-cap-pane]")) {
    pane.classList.toggle("on", pane.dataset.capPane === id);
  }
};
for (const tab of capTabs) tab.addEventListener("click", () => showCap(tab.dataset.cap));
if (capTabs.length) showCap(capTabs[0].dataset.cap);

// PocketUI themes: the live gallery when it runs, its screenshots until then.
const themeButtons = [...document.querySelectorAll(".rz-themes [data-theme]")];
let theme = "pocket";
const liveRoot = document.querySelector("[data-live-ui]");
const live = liveRoot ? liveUI(liveRoot, { theme: () => theme }) : null;
for (const button of themeButtons) {
  button.addEventListener("click", () => {
    theme = button.dataset.theme;
    select(themeButtons, "theme", theme);
    live?.setTheme(theme);
    for (const img of document.querySelectorAll("[data-theme-stage] img")) {
      img.classList.toggle("on", img.dataset.theme === theme);
    }
  });
}

// The closing call's frame cycles through the same screens' pixels.
const anyTag = document.querySelector("[data-any-tag]");
if (anyTag && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const sizes = SCREENS.filter((screen) => screen.px).map((screen) => `${screen.px[0]} × ${screen.px[1]}`);
  let at = 0;
  setInterval(() => { at = (at + 1) % sizes.length; anyTag.textContent = sizes[at]; }, 1600);
}

// Looping clips play only while they are on screen.
const clips = document.querySelectorAll("video[autoplay]");
if ("IntersectionObserver" in window) {
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) void entry.target.play().catch(() => {});
      else entry.target.pause();
    }
  });
  for (const clip of clips) io.observe(clip);
}
