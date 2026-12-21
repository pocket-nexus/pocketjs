// The page `pocket dev` serves (tools/dev/preview.ts).
//
// /__pocket/events sends the build state: `phase` (building, ready, failed),
// the last build that compiled (`build.id`, `build.program`) and a compile
// error. Each new build boots in a new hidden iframe that loads
// programs/web/app-instance.html, so the application gets a fresh JavaScript
// Realm and wasm Ui; the previous iframe is removed with its timers, workers
// and globals. This page keeps the canvases, the input listeners, the turn
// loop and the status bar, as programs/web/main.js does for one build.
//
// A failed compile leaves the running build in place under the error panel. A
// guest exception during boot or a turn stops the application, shows its
// stack and is reported to the terminal (POST /__pocket/report).
//
// The DevTools panel (programs/web/dev/devtools.html, served at /devtools)
// docks at the right of this page in an iframe, or runs in a window of its
// own, and reaches the running application through this page over a
// BroadcastChannel.

import { createBrowserInput } from "../../../platforms/web/browser-input.js";

/** KeyboardEvent.code → PocketJS button bits (programs/web/main.js). */
const KEYS = { ArrowUp: 16, ArrowRight: 32, ArrowDown: 64, ArrowLeft: 128, Enter: 8192, KeyZ: 8192, KeyX: 16384, KeyA: 32768, KeyS: 4096, ShiftLeft: 1, Space: 8, KeyL: 256, KeyR: 512 };
const KEY_LEGEND = "arrows d-pad · Z/Enter ○ · X ✕ · A □ · S △ · Space start · Shift select · L/R shoulders";
/** With input.text a click gives the keyboard to the application's text input. */
const TYPE_LEGEND = "after a click, character keys type text";
const TEXT_KEY_LEGEND = `arrows d-pad · Enter ○ · ${TYPE_LEGEND}`;
/** Contact ids on the auxiliary surface start after the primary surface's eight. */
const AUXILIARY_CONTACT_BASE = 8;
const SURFACE_GAP = 8;

const stage = document.getElementById("stage");
const screen = document.getElementById("screen");
const auxiliary = document.getElementById("auxiliary");
const statusLine = document.getElementById("status");
const info = document.getElementById("info");
const keys = document.getElementById("keys");
const panel = document.getElementById("panel");
const panelTitle = document.getElementById("panel-title");
const panelText = document.getElementById("panel-text");
const devtoolsButton = document.getElementById("devtools");
const dock = document.getElementById("dock");
const dockEdge = document.getElementById("dock-edge");

/** The server's last state message. */
let state = null;
/** The application running now: { build, iframe, instance, input, width, height, timer, stopped }. */
let running = null;
/** The build id the page last tried to boot. */
let attempted = null;
let booting = false;
/** A guest failure of the running build: { title, text }. */
let failure = null;
let dismissed = false;
/** The last run's text input had the keyboard focus when it stopped. */
let keyboardToApplication = false;

function setStatus(phase, text) {
  statusLine.dataset.phase = phase;
  statusLine.textContent = text;
}

function refreshPanel() {
  const content = state?.phase === "failed"
    ? { title: "Build failed", text: state.error ?? "" }
    : failure;
  stage.classList.toggle("stale", state?.phase === "failed" || failure !== null);
  if (!content || dismissed) { panel.hidden = true; return; }
  panelTitle.textContent = content.title;
  panelText.textContent = content.text;
  panel.hidden = false;
}

document.getElementById("panel-close").addEventListener("click", () => {
  dismissed = true;
  refreshPanel();
});

function time(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function showState() {
  if (!state) return;
  const changed = state.changed?.length ? ` · ${state.changed.slice(0, 3).join(", ")}${state.changed.length > 3 ? ", …" : ""}` : "";
  if (state.phase === "building") setStatus("building", `building${changed}`);
  else if (state.phase === "failed") setStatus("failed", `build failed${changed}`);
  else if (failure) setStatus("error", failure.title);
  else if (state.build) setStatus("ready", `ready · built ${time(state.build.at)} in ${state.build.milliseconds} ms`);
  const program = state.build?.program;
  if (program) {
    const size = program.dynamic ? "dynamic viewport" : program.viewport.join("×");
    const second = program.auxiliary ? ` + ${program.auxiliary.join("×")}` : "";
    info.textContent = `${program.title} · ${program.host} · ${size}${second} · ${program.simHz} Hz`;
    document.title = `${program.title} · PocketJS preview`;
    const features = new Set(program.features);
    const text = features.has("input.text");
    keys.textContent = program.buttons ? (text ? TEXT_KEY_LEGEND : KEY_LEGEND) : text ? TYPE_LEGEND : "";
  }
}

// ---------------------------------------------------------------------------
// Layout: a fixed viewport scales by whole multiples while it fits the stage
// and shrinks below 1:1 otherwise; a dynamic viewport takes the stage's size.
// ---------------------------------------------------------------------------

function clampDynamic(program) {
  const { min, max } = program.dynamic;
  return [
    Math.max(min[0], Math.min(max[0], Math.floor(stage.clientWidth))),
    Math.max(min[1], Math.min(max[1], Math.floor(stage.clientHeight))),
  ];
}

function layout(run) {
  const program = run.build.program;
  stage.classList.toggle("dynamic", Boolean(program.dynamic));
  if (program.dynamic) {
    const [width, height] = clampDynamic(program);
    if (width !== run.width || height !== run.height) {
      run.instance?.resize(width, height);
      run.width = width;
      run.height = height;
    }
  }
  if (screen.width !== run.width) screen.width = run.width;
  if (screen.height !== run.height) screen.height = run.height;
  const second = program.auxiliary;
  auxiliary.hidden = !second;
  if (second) {
    if (auxiliary.width !== second[0]) auxiliary.width = second[0];
    if (auxiliary.height !== second[1]) auxiliary.height = second[1];
  }
  if (program.dynamic) {
    screen.style.width = `${run.width}px`;
    screen.style.height = `${run.height}px`;
    return;
  }
  const totalWidth = Math.max(run.width, second?.[0] ?? 0);
  const totalHeight = run.height + (second ? second[1] + SURFACE_GAP : 0);
  const fit = Math.min((stage.clientWidth - 16) / totalWidth, (stage.clientHeight - 16) / totalHeight);
  const scale = fit >= 1 ? Math.floor(fit) : Math.max(fit, 0.1);
  screen.style.width = `${run.width * scale}px`;
  screen.style.height = `${run.height * scale}px`;
  if (second) {
    auxiliary.style.width = `${second[0] * scale}px`;
    auxiliary.style.height = `${second[1] * scale}px`;
  }
}

// The stage changes size with the window and with the DevTools dock.
new ResizeObserver(() => {
  const run = running;
  if (!run || run.stopped || !run.instance) return;
  try {
    layout(run);
  } catch (error) {
    // A dynamic viewport resizes the guest: its exception ends the run.
    stop(run);
    report(run, "frame", error);
  }
}).observe(stage);

// ---------------------------------------------------------------------------
// Input: the plan's features choose pointer or touch contacts, wheel and
// keyboard text, as in programs/web/main.js. Without input.pointer a click is
// a touch contact: it focuses and presses the node under it. Keys press
// buttons on a host whose contract has them. The auxiliary surface reports
// touch contacts on surface 1.
// ---------------------------------------------------------------------------

function createInput(run) {
  const features = new Set(run.build.program.features);
  const pointer = features.has("input.pointer");
  const primary = createBrowserInput(screen, {
    pointer, contacts: !pointer, scroll: features.has("input.scroll"), text: features.has("input.text"),
    buttons: run.build.program.buttons ? KEYS : {}, viewport: () => [run.width, run.height],
  });
  const second = run.build.program.auxiliary;
  const lower = second
    ? createBrowserInput(auxiliary, { pointer: false, contacts: true, scroll: false, text: false, buttons: {}, viewport: () => second })
    : null;
  return {
    sample() {
      const facts = primary.sample();
      const extra = lower?.sample();
      if (extra?.contacts?.length) {
        facts.contacts = [...(facts.contacts ?? []), ...extra.contacts.map(contact => ({ ...contact, surface: 1, id: contact.id + AUXILIARY_CONTACT_BASE }))];
      }
      return facts;
    },
    /** The application's text input has the keyboard (input.text). */
    hasFocus: () => primary.hasFocus(),
    focus: () => primary.focus(),
    dispose() {
      primary.dispose();
      lower?.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

/** Characters of a report the terminal prints (tools/dev/preview.ts). */
const REPORT_LIMIT = 4000;
/** Distinct uncaught errors of one run the terminal prints. */
const UNCAUGHT_REPORTS = 10;

function report(run, phase, error, post = true) {
  const text = String(error?.stack ?? error);
  const title = phase === "boot" ? "The application failed to start"
    : phase === "frame" ? "The application stopped with an error"
    : "Uncaught error in the application";
  failure = { title, text };
  dismissed = false;
  refreshPanel();
  showState();
  if (!post) return;
  fetch("/__pocket/report", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ build: run?.build.id, phase, message: text.slice(0, REPORT_LIMIT) }),
  }).catch(() => {});
}

/** An error or rejection the guest left unhandled: the run goes on, as a page
 *  does. Each text reaches the terminal once; a repeat counts on the page. */
function uncaught(run, error) {
  if (run.stopped) return;
  const text = String(error?.stack ?? error);
  const count = (run.uncaught.get(text) ?? 0) + 1;
  run.uncaught.set(text, count);
  if (count === 1) { report(run, "uncaught", error, run.uncaught.size <= UNCAUGHT_REPORTS); return; }
  if (failure?.text !== text) return;
  failure = { title: `Uncaught error in the application (${count} times)`, text };
  refreshPanel();
  showState();
}

function stop(run) {
  if (!run || run.stopped) return;
  run.stopped = true;
  devtools.detach(run);
  clearTimeout(run.timer);
  run.input?.dispose();
  try { run.instance?.dispose(); } catch { /* the realm is removed next */ }
  run.iframe.remove();
}

function paint(run) {
  const context = screen.getContext("2d");
  context.putImageData(new ImageData(new Uint8ClampedArray(run.instance.render()), run.width, run.height), 0, 0);
  const second = run.build.program.auxiliary;
  if (second) {
    auxiliary.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(run.instance.renderAuxiliary()), second[0], second[1]), 0, 0);
  }
  if (run.pointer) screen.style.cursor = run.instance.cursor();
}

function tick(run) {
  if (run.stopped) return;
  try {
    run.instance.stepInput(run.input.sample(), run.ticks);
    paint(run);
  } catch (error) {
    stop(run);
    report(run, "frame", error);
    return;
  }
  // One guest turn per wake, as programs/web/main.js: a hidden tab adds no turns.
  run.timer = setTimeout(() => tick(run), run.interval);
}

/** Input of a turn whose input the DevTools tape replays. */
const NO_INPUT = { buttons: 0 };
/** Turns a seek runs between yields to the event loop. */
const SEEK_BATCH = 1200;

/** Boot a build in a new iframe. `replay` ({ tape, pauseAt }) hands the guest
 *  shim a DevTools tape before the first turn and runs `pauseAt` turns of it
 *  without painting, then pauses there (programs/web/dev/engine.js). */
async function start(build, replay = null) {
  const program = build.program;
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.tabIndex = -1;
  iframe.setAttribute("aria-hidden", "true");
  iframe.src = "/programs/web/app-instance.html";
  document.body.appendChild(iframe);
  const run = {
    build, iframe, instance: null, input: null, timer: 0, stopped: false,
    /** Uncaught error text → occurrences. */
    uncaught: new Map(),
    width: program.viewport[0], height: program.viewport[1],
    // Core ticks per guest turn: the core counts 1/tickHz of a second.
    ticks: Math.max(1, Math.round(program.tickHz / program.simHz)), interval: 1000 / program.simHz,
    pointer: program.features.includes("input.pointer"),
  };
  try {
    await new Promise((resolve, reject) => {
      iframe.addEventListener("load", resolve, { once: true });
      iframe.addEventListener("error", () => reject(new Error("programs/web/app-instance.html did not load")), { once: true });
    });
    const realm = iframe.contentWindow;
    if (!realm?.PocketAppInstance) throw new Error("programs/web/app-instance.html did not publish PocketAppInstance");
    realm.addEventListener("error", event => uncaught(run, event.error ?? event.message));
    realm.addEventListener("unhandledrejection", event => uncaught(run, event.reason));
    run.instance = await realm.PocketAppInstance.create({
      ...program,
      bundleUrl: `/__pocket/build/${build.id}/app.js`,
      pakUrl: `/__pocket/build/${build.id}/app.pak`,
      wasmUrl: "/platforms/web/pocketjs.wasm",
      devtools: devtools.attach(run),
    });
    if (replay) {
      devtools.push({ t: "replay", tape: replay.tape });
      for (let turn = 0; turn < replay.pauseAt && !run.stopped; turn++) {
        run.instance.stepInput(NO_INPUT, run.ticks);
        if (turn % SEEK_BATCH === SEEK_BATCH - 1) await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (run.stopped) throw new Error("the application stopped during a DevTools seek");
      if (replay.pauseAt > 0) devtools.push({ t: "pause" });
    }
    if (program.dynamic) { run.width = 0; run.height = 0; }
    layout(run);
    run.input = createInput(run);
  } catch (error) {
    stop(run);
    throw error;
  }
  return run;
}

async function boot() {
  if (booting) return;
  booting = true;
  try {
    while (state?.build && state.build.id !== attempted) {
      const build = state.build;
      attempted = build.id;
      // A text input that had the keyboard keeps it across the restart.
      if (running?.input) keyboardToApplication = running.input.hasFocus();
      stop(running);
      running = null;
      failure = null;
      dismissed = false;
      try {
        running = await start(build);
      } catch (error) {
        report({ build }, "boot", error);
        continue;
      }
      if (keyboardToApplication) running.input.focus();
      refreshPanel();
      showState();
      tick(running);
    }
  } finally {
    booting = false;
  }
}

/** DevTools seek and replay: boot the running build again with a tape. A
 *  seek replays the session's own tape up to `frame`; a replay plays a tape
 *  the panel loaded from a file. */
async function travel(frame, tape) {
  const run = running;
  if (!run || booting) return;
  if (frame !== null) tape = run.iframe.contentWindow?.__pocketDevtools?.dumpTape();
  if (!tape || typeof tape !== "object") return;
  const pauseAt = frame === null ? 0 : Math.max(0, Math.min(Number(frame) | 0, Number(tape.frames) | 0));
  booting = true;
  try {
    if (run.input) keyboardToApplication = run.input.hasFocus();
    stop(run);
    running = null;
    failure = null;
    try {
      running = await start(run.build, { tape, pauseAt });
    } catch (error) {
      report({ build: run.build }, "boot", error);
      return;
    }
    if (keyboardToApplication) running.input.focus();
    refreshPanel();
    showState();
    tick(running);
  } finally {
    booting = false;
    void boot();
  }
}

// ---------------------------------------------------------------------------
// DevTools: the panel tab and this page share a BroadcastChannel, which only
// pages of this origin can open. Messages carry this page's id; the panel
// names the page it follows (`/devtools?page=<id>`), and an empty id follows
// the first page that answers. Each run's guest shim (framework/src/devtools.ts)
// gets a transport before its bundle evaluates; this page answers
// screenshot, seek and replay itself, as programs/web/dev/engine.js does.
//
//   panel → page: attach {panel, page} every 2 s · detach · line {line}
//   page → panel: page {running} · line {line} · deviceConnected · deviceGone · pageGone
// ---------------------------------------------------------------------------

const DEVTOOLS_CHANNEL = "pocket-dev-devtools";
/** A panel that sent nothing for this long has closed. */
const PANEL_TIMEOUT = 5000;

function createDevtools() {
  const id = (() => {
    const fresh = Math.random().toString(36).slice(2, 10);
    try {
      // A reload keeps the id, so a panel follows the page across it.
      const saved = sessionStorage.getItem("pocket-dev-page");
      if (saved) return saved;
      sessionStorage.setItem("pocket-dev-page", fresh);
    } catch { /* storage refused: a reload gets a new id */ }
    return fresh;
  })();
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(DEVTOOLS_CHANNEL) : null;
  /** Panel id → when it last sent a message. */
  const panels = new Map();
  /** Lines for the live run's shim, read once per turn. */
  let inbox = [];
  /** The live run's hello line, sent again to a panel that attaches later. */
  let hello = null;
  let live = null;
  const post = message => channel?.postMessage({ ...message, page: id });
  const listening = () => {
    const now = performance.now();
    for (const [panelId, at] of panels) if (now - at > PANEL_TIMEOUT) panels.delete(panelId);
    return panels.size > 0;
  };
  const command = line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message?.t === "screenshot") {
      const frame = live?.iframe.contentWindow?.__pocketDevtools?.frame ?? 0;
      if (live) post({ kind: "line", line: JSON.stringify({ t: "screenshot", frame, data: screen.toDataURL("image/png") }) });
    } else if (message?.t === "seek") {
      void travel(message.frame, null);
    } else if (message?.t === "replay") {
      void travel(null, message.tape);
    } else if (live) {
      inbox.push(line);
    }
  };
  if (channel) channel.onmessage = ({ data }) => {
    if (!data || typeof data !== "object" || typeof data.panel !== "string") return;
    if (data.kind === "attach") {
      // A panel that follows any page counts once it names this one.
      if (data.page === id) {
        const fresh = !panels.has(data.panel);
        panels.set(data.panel, performance.now());
        if (fresh && hello) post({ kind: "line", line: hello });
      } else if (data.page) {
        return;
      }
      post({ kind: "page", running: live !== null });
    } else if (data.page !== id) {
      return;
    } else if (data.kind === "detach") {
      panels.delete(data.panel);
    } else if (data.kind === "line" && typeof data.line === "string") {
      panels.set(data.panel, performance.now());
      command(data.line);
    }
  };
  addEventListener("pagehide", () => post({ kind: "pageGone" }));
  return {
    id,
    /** The transport of a run's shim (DevtoolsTransport in framework/src/devtools.ts). */
    attach(run) {
      live = run;
      inbox = [];
      hello = null;
      post({ kind: "deviceConnected" });
      return {
        send(line) {
          if (live !== run) return;
          if (hello === null && line.startsWith('{"t":"hello"')) hello = line;
          post({ kind: "line", line });
        },
        recv: () => (live === run ? inbox.shift() ?? null : null),
        listening,
      };
    },
    detach(run) {
      if (live !== run) return;
      live = null;
      inbox = [];
      hello = null;
      post({ kind: "deviceGone" });
    },
    /** A message for the live run's shim from this page. */
    push(message) { if (live) inbox.push(JSON.stringify(message)); },
  };
}

const devtools = createDevtools();

// The dock: the status-bar button opens and closes it, its left edge drags to
// resize it, and the page keeps both across reloads. Closing removes the
// panel's iframe, so the application sends no tree while it is closed.
const DOCK_KEY = "pocket-dev-devtools-dock";
const DOCK_MIN = 360;
/** Width of the stage a dock leaves at least. */
const STAGE_MIN = 240;
const dockWidth = width => Math.round(Math.max(DOCK_MIN, Math.min(width, innerWidth - STAGE_MIN)));
const savedDock = (() => {
  try { return JSON.parse(localStorage.getItem(DOCK_KEY) ?? "null"); } catch { return null; }
})();
let dockOpenWidth = typeof savedDock?.width === "number" ? savedDock.width : Math.min(720, Math.round(innerWidth * 0.5));

function setDock(open) {
  document.body.classList.toggle("docked", open);
  devtoolsButton.setAttribute("aria-expanded", String(open));
  document.documentElement.style.setProperty("--dock", open ? `${dockWidth(dockOpenWidth)}px` : "0px");
  const frame = dock.querySelector("iframe");
  if (open && !frame) {
    const panelFrame = document.createElement("iframe");
    panelFrame.title = "PocketJS DevTools";
    panelFrame.src = `/devtools?page=${devtools.id}`;
    dock.appendChild(panelFrame);
  } else if (!open) {
    frame?.remove();
  }
  try { localStorage.setItem(DOCK_KEY, JSON.stringify({ open, width: dockOpenWidth })); } catch { /* storage refused */ }
}

devtoolsButton.addEventListener("click", () => setDock(!document.body.classList.contains("docked")));
dockEdge.addEventListener("pointerdown", event => {
  event.preventDefault();
  dockEdge.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing");
  const move = moved => {
    dockOpenWidth = dockWidth(innerWidth - moved.clientX);
    document.documentElement.style.setProperty("--dock", `${dockOpenWidth}px`);
  };
  const end = () => {
    document.body.classList.remove("resizing");
    dockEdge.removeEventListener("pointermove", move);
    setDock(true);
  };
  dockEdge.addEventListener("pointermove", move);
  dockEdge.addEventListener("lostpointercapture", end, { once: true });
});
addEventListener("resize", () => {
  if (document.body.classList.contains("docked")) document.documentElement.style.setProperty("--dock", `${dockWidth(dockOpenWidth)}px`);
});
if (savedDock?.open) setDock(true);

// ---------------------------------------------------------------------------
// Build events
// ---------------------------------------------------------------------------

const events = new EventSource("/__pocket/events");
events.onmessage = message => {
  const previous = state;
  state = JSON.parse(message.data);
  if (state.phase !== previous?.phase || state.error !== previous?.error) dismissed = false;
  refreshPanel();
  showState();
  void boot();
};
events.onerror = () => {
  if (events.readyState !== EventSource.OPEN) setStatus("offline", "disconnected · waiting for pocket dev");
};
