// The hero's frame takes the proportions of one screen after another
// (site/screens/devices.ts) and the headline's third line names it. Every
// fifth turn the frame returns to the page's width and the line to
// "everywhere.", the words the page loads with.
import { SCREENS } from "../screens/devices.ts";

const TURN_MS = 2100;
const FIRST_MS = 1400;
const REST_EVERY = 4;

export function heroScreens(root) {
  const stack = root.querySelector(".hs-stack");
  const frame = root.querySelector("[data-hs-frame]");
  const second = root.querySelector("[data-hs-second]");
  const word = root.querySelector("[data-hs-word]");
  const tag = root.querySelector("[data-hs-tag]");
  if (!stack || !frame || !word || !tag) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const shown = SCREENS.filter((screen) => screen.hero);
  const turns = [];
  shown.forEach((screen, i) => {
    turns.push(screen);
    if ((i + 1) % REST_EVERY === 0 && i + 1 < shown.length) turns.push(null);
  });
  turns.push(null);

  const area = () => ({ w: stack.clientWidth, h: stack.clientHeight });
  const setWord = (text) => {
    if (word.textContent === text) return;
    word.classList.add("out");
    setTimeout(() => {
      // The frame's width is sized for "Bringing modern"; a longer third line
      // takes a smaller face so it stays inside.
      frame.style.setProperty("--fit", String(Math.min(1, 14.5 / text.length)));
      word.textContent = text;
      word.classList.remove("out");
      word.classList.add("in");
      void word.offsetWidth;
      word.classList.remove("in");
    }, 320);
  };
  const rest = () => {
    const { w } = area();
    frame.style.width = `${Math.min(1000, w)}px`;
    frame.style.height = `${Math.min(404, w * 0.4)}px`;
    frame.style.borderRadius = "4px";
    frame.classList.remove("round", "ink");
    second.classList.remove("on");
    tag.textContent = "Any screen";
    setWord("everywhere.");
  };
  const show = (screen) => {
    const [pw, ph] = screen.px ?? [4, 3];
    const [sw, sh] = screen.second ?? [0, 0];
    const { w, h } = area();
    const gap = screen.second ? 12 : 0;
    // A small screen is drawn smaller: the frame keeps a hint of its size.
    const size = screen.inches ? Math.min(1, 0.45 + screen.inches * 0.13) : 1;
    const k = Math.min(w / Math.max(pw, sw), (h - gap) / (ph + sh)) * size;
    frame.style.width = `${pw * k}px`;
    frame.style.height = `${ph * k}px`;
    frame.style.borderRadius = screen.round ? "50%" : "4px";
    frame.classList.toggle("round", Boolean(screen.round));
    frame.classList.toggle("ink", Boolean(screen.ink));
    second.classList.toggle("on", Boolean(screen.second));
    if (screen.second) {
      second.style.width = `${sw * k}px`;
      second.style.height = `${sh * k}px`;
    }
    tag.textContent = screen.px ? `${screen.full} · ${screen.px[0]} × ${screen.px[1]}` : screen.full;
    setWord(screen.hero);
  };

  let turn = -1;
  let timer = 0;
  let visible = true;
  const next = () => {
    turn = (turn + 1) % turns.length;
    const screen = turns[turn];
    if (screen) show(screen);
    else rest();
  };
  const run = () => {
    clearInterval(timer);
    timer = 0;
    if (visible && !document.hidden) timer = setInterval(next, TURN_MS);
  };
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    run();
  }).observe(frame);
  document.addEventListener("visibilitychange", run);
  addEventListener("resize", () => {
    const screen = turns[turn];
    if (screen) show(screen);
    else rest();
  });
  setTimeout(() => {
    next();
    run();
  }, FIRST_MS);
}
