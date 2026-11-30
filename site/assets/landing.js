// The homepage's interactions: framework code tabs, UI capability tabs,
// PocketUI theme switcher, video visibility playback, and community wall.
import "./community.js";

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

// PocketUI themes: the same gallery screen, captured in each theme.
const themeButtons = [...document.querySelectorAll(".themes [data-theme]")];
for (const button of themeButtons) {
  button.addEventListener("click", () => {
    select(themeButtons, "theme", button.dataset.theme);
    for (const img of document.querySelectorAll("[data-theme-stage] img")) {
      img.classList.toggle("on", img.dataset.theme === button.dataset.theme);
    }
  });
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
