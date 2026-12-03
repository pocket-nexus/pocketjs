// The homepage's interactions: the hero's screen frame, the arena's emblem, the
// token frontier, framework code tabs, UI capability tabs, the live PocketUI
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

// The arena's emblem: the contenders' shapes rise inside the grail when it comes into view.
const emblem = document.querySelector("[data-emblem]");
if (emblem && "IntersectionObserver" in window) {
  const io = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) { emblem.classList.add("in"); io.disconnect(); }
  });
  io.observe(emblem);
}

// The token frontier: one chart per model, and a tooltip on each framework's dot.
const pareto = document.querySelector("[data-pareto]");
if (pareto) {
  const models = [...pareto.querySelectorAll("[data-pf-model]")];
  const tip = pareto.querySelector(".pf-tip");
  const hide = () => { tip.hidden = true; };
  for (const button of models) {
    button.addEventListener("click", () => {
      select(models, "pfModel", button.dataset.pfModel);
      for (const pane of pareto.querySelectorAll("[data-pf-pane]")) {
        pane.classList.toggle("on", pane.dataset.pfPane === button.dataset.pfModel);
      }
      hide();
    });
  }
  const show = (point) => {
    const [name, ...lines] = point.dataset.tip.split("|");
    tip.replaceChildren(Object.assign(document.createElement("b"), { textContent: name }), ...lines.flatMap((line, i) => [i ? document.createElement("br") : "", line]));
    const box = point.querySelector(".dot").getBoundingClientRect();
    const wrap = tip.parentElement.getBoundingClientRect();
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(box.left + box.width / 2 - wrap.left, half), wrap.width - half)}px`;
    tip.style.top = `${box.top - wrap.top}px`;
  };
  // A mouse shows the tip while it hovers; a tap keeps it until the next tap elsewhere.
  for (const point of pareto.querySelectorAll(".pt")) {
    point.addEventListener("pointerenter", () => show(point));
    point.addEventListener("focus", () => show(point));
    point.addEventListener("pointerleave", (event) => { if (event.pointerType === "mouse") hide(); });
    point.addEventListener("blur", hide);
  }
  document.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".pt")) hide(); });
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
