// The PocketUI gallery running live in a frame the reader resizes. The app
// boots when the section comes near, in a hidden same-origin iframe (its own
// Realm and wasm Ui, as site/playground/embed.js does), and runs at 60 Hz
// while it is on screen. Its four screenshots stand in until it draws, and
// stay if it cannot start.

const STEP_MS = 1000 / 60;
const MIN = [320, 240];
const DENSITY = 2;
/** The page's theme buttons name XP by its screenshot; PocketUI calls it Luna. */
const THEME_IDS = { pocket: "pocket", classic: "classic", xp: "luna", aqua: "aqua" };

async function createRealm(url, options) {
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.tabIndex = -1;
  iframe.setAttribute("aria-hidden", "true");
  iframe.src = url;
  document.body.appendChild(iframe);
  await new Promise((resolve, reject) => {
    iframe.addEventListener("load", resolve, { once: true });
    iframe.addEventListener("error", () => reject(new Error(`failed to load ${url}`)), { once: true });
  });
  const factory = iframe.contentWindow?.PocketAppInstance;
  if (!factory) {
    iframe.remove();
    throw new Error("app-instance Realm did not publish PocketAppInstance");
  }
  return { iframe, api: await factory.create(options) };
}

export function liveUI(root, { theme }) {
  const area = root.querySelector(".rz-area");
  const frame = root.querySelector("[data-rz-frame]");
  const canvas = root.querySelector("[data-rz-canvas]");
  const grip = root.querySelector("[data-rz-grip]");
  const label = root.querySelector("[data-rz-label]");
  const presets = [...root.querySelectorAll("[data-rz-size]")];
  const context = canvas.getContext("2d");
  let size = [760, 428];
  let realm = null;
  let api = null;
  let pointer = null;
  let held = 0;
  // A click shorter than one 60 Hz step still reaches the app as a press.
  let pressed = false;
  let wheel = [0, 0];
  let active = false;
  const text = [];
  let lastHash = null;
  let painted = [0, 0];
  let running = false;
  let raf = 0;
  let last = 0;
  let accumulator = 0;
  let animation = 0;

  const maxSize = () => [Math.max(MIN[0], Math.min(1600, area.clientWidth - 40)), Math.max(MIN[1], Math.min(1200, area.clientHeight - 40))];
  const clamp = ([w, h]) => {
    const [mw, mh] = maxSize();
    return [Math.round(Math.max(MIN[0], Math.min(mw, w))), Math.round(Math.max(MIN[1], Math.min(mh, h)))];
  };
  const apply = (next) => {
    size = clamp(next);
    frame.style.width = `${size[0]}px`;
    frame.style.height = `${size[1]}px`;
    label.textContent = `${size[0]} × ${size[1]}`;
    for (const button of presets) button.classList.toggle("on", button.dataset.rzSize === `${size[0]}x${size[1]}`);
    if (api && (api.viewport[0] !== size[0] || api.viewport[1] !== size[1])) api.resize(size[0], size[1]);
  };
  // The fitted starting size: a mobile column is narrower than 760.
  apply([Math.min(760, maxSize()[0]), Math.min(428, Math.round(Math.min(760, maxSize()[0]) * 0.5625))]);

  const animateTo = (target) => {
    cancelAnimationFrame(animation);
    const from = [...size];
    const to = clamp(target);
    const start = performance.now();
    const ease = (t) => 1 - (1 - t) ** 3;
    const stepSize = (now) => {
      const t = Math.min(1, (now - start) / 450);
      apply([from[0] + (to[0] - from[0]) * ease(t), from[1] + (to[1] - from[1]) * ease(t)]);
      if (t < 1) animation = requestAnimationFrame(stepSize);
    };
    animation = requestAnimationFrame(stepSize);
  };
  for (const button of presets) {
    button.addEventListener("click", () => animateTo(button.dataset.rzSize.split("x").map(Number)));
  }

  // The grip: drag to resize (the frame stays centred, so width moves twice
  // as fast as the pointer), arrow keys for 16 px steps.
  grip.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    const origin = [event.clientX, event.clientY, ...size];
    const move = (e) => apply([origin[2] + (e.clientX - origin[0]) * 2, origin[3] + (e.clientY - origin[1]) * 2]);
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
  grip.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 64 : 16;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!delta) return;
    event.preventDefault();
    apply([size[0] + delta[0], size[1] + delta[1]]);
  });

  // Input: the mouse or a finger as the pointer; the wheel and the keyboard
  // only after the reader clicks into the app, so the page still scrolls.
  const field = document.createElement("textarea");
  field.setAttribute("aria-hidden", "true");
  field.tabIndex = -1;
  Object.assign(field.style, { position: "fixed", left: "0", top: "0", width: "1px", height: "1px", opacity: "0", pointerEvents: "none", border: "0", padding: "0" });
  document.body.appendChild(field);
  const logical = (event) => {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * size[0] / rect.width, y: (event.clientY - rect.top) * size[1] / rect.height };
  };
  canvas.addEventListener("pointerdown", (event) => {
    pointer = logical(event);
    held = event.buttons || 1;
    pressed = true;
    active = true;
    // The mouse's own mousedown would move focus back to the page: keep the
    // keyboard in the app's field. A finger leaves focus alone, so a tap does
    // not open the on-screen keyboard.
    if (event.pointerType === "mouse") {
      event.preventDefault();
      field.focus({ preventScroll: true });
    }
    canvas.setPointerCapture?.(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => { pointer = logical(event); held = event.buttons; });
  canvas.addEventListener("pointerup", (event) => { pointer = logical(event); held = 0; });
  canvas.addEventListener("pointercancel", () => { held = 0; });
  canvas.addEventListener("pointerleave", (event) => { if (!event.buttons) pointer = null; });
  canvas.addEventListener("wheel", (event) => {
    if (!active) return;
    wheel[0] += event.deltaX * (event.deltaMode === 1 ? 16 : 1);
    wheel[1] += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    event.preventDefault();
  }, { passive: false });
  document.addEventListener("pointerdown", (event) => { if (event.target !== canvas) active = false; });
  field.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    text.push({ kind: "key", key: event.key, pressed: true, repeat: event.repeat });
    if (event.key === "Tab") return;
    if (event.key.length > 1) event.preventDefault();
  });
  field.addEventListener("keyup", (event) => text.push({ kind: "key", key: event.key, pressed: false, repeat: false }));
  field.addEventListener("input", (event) => {
    if (!event.isComposing && event.data) text.push({ kind: "commit", text: event.data });
    field.value = "";
  });
  field.addEventListener("compositionupdate", (event) => text.push({ kind: "composition", text: event.data ?? "", selectionStart: (event.data ?? "").length, selectionEnd: (event.data ?? "").length }));
  field.addEventListener("compositionend", (event) => {
    text.push({ kind: "compositionEnd" });
    if (event.data) text.push({ kind: "commit", text: event.data });
    field.value = "";
  });

  const step = () => {
    const facts = { buttons: 0 };
    if (pointer) facts.pointer = { surface: 0, x: pointer.x, y: pointer.y, buttons: held || (pressed ? 1 : 0) };
    pressed = false;
    if (wheel[0] || wheel[1]) { facts.scroll = wheel; wheel = [0, 0]; }
    if (text.length) facts.text = text.splice(0);
    api.stepInput(facts);
  };
  const paint = () => {
    const hash = api.drawHash();
    if (hash === lastHash && painted[0] === size[0] && painted[1] === size[1]) return;
    lastHash = hash;
    painted = [...size];
    const pixels = api.render(DENSITY);
    const w = size[0] * DENSITY, h = size[1] * DENSITY;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    context.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, w * h * 4), w, h), 0, 0);
    canvas.style.cursor = api.cursor();
  };
  const tick = (now) => {
    if (!running) return;
    accumulator += Math.min(250, now - last);
    last = now;
    let turns = 0;
    while (accumulator >= STEP_MS && turns < 4) {
      step();
      accumulator -= STEP_MS;
      turns++;
    }
    if (turns) paint();
    raf = requestAnimationFrame(tick);
  };
  const play = (on) => {
    if (on === running || !api) return;
    running = on;
    cancelAnimationFrame(raf);
    if (on) {
      last = performance.now();
      accumulator = 0;
      raf = requestAnimationFrame(tick);
    }
  };

  const boot = async () => {
    realm = await createRealm(root.dataset.instance, {
      viewport: [...size],
      rasterDensity: DENSITY,
      wasmUrl: root.dataset.wasm,
      pakUrl: root.dataset.pak,
      bundleUrl: root.dataset.bundle,
      packageId: "dev.pocket-nexus.pocketui",
      text: false,
    });
    api = realm.api;
    if (api.viewport[0] !== size[0] || api.viewport[1] !== size[1]) api.resize(size[0], size[1]);
    const id = THEME_IDS[theme()];
    if (id !== "pocket") realm.iframe.contentWindow.__pocketUISetTheme?.(id);
    step();
    paint();
    canvas.hidden = false;
    grip.hidden = false;
    root.classList.add("live");
    for (const img of root.querySelectorAll("[data-theme-stage] img")) img.hidden = true;
  };

  let booting = null;
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) {
      booting ??= boot().catch((error) => console.warn("PocketUI live gallery did not start; the screenshots stay.", error));
      booting.then(() => play(!document.hidden));
    } else {
      play(false);
    }
  }, { rootMargin: "400px 0px" }).observe(area);
  document.addEventListener("visibilitychange", () => play(!document.hidden && root.getBoundingClientRect().top < innerHeight));
  addEventListener("resize", () => apply(size));

  return {
    setTheme(id) {
      realm?.iframe.contentWindow.__pocketUISetTheme?.(THEME_IDS[id]);
    },
  };
}
