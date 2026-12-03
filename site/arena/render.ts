// Draws the frameworks section's figures at build time from site/arena/data.ts:
// one radar per contender, the token frontier for each model, and the PSP
// runtime bars. site/build.ts fills {{ARENA_*}} in site/home.html with them.
import { BUDGET_MS, CHECKS_TOTAL, CONTENDERS, MODELS, type Contender, type Model, type Run } from "./data.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f1 = (n: number) => n.toFixed(1);
const millions = (n: number) => `${(n / 1e6).toFixed(2)}M`;

type Ranked = Contender & { runs: NonNullable<Contender["runs"]> };
const RANKED = CONTENDERS.filter((c): c is Ranked => Boolean(c.runs));

const FASTEST = Math.min(...RANKED.flatMap((c) => (c.psp == null ? [] : [c.psp])));
const FRUGAL = (model: Model["id"]) => Math.min(...RANKED.map((c) => c.runs[model].tokens));
const byPsp = (ms: number) => RANKED.find((c) => c.psp === ms)!;
const byTokens = (model: Model["id"], n: number) => RANKED.find((c) => c.runs[model].tokens === n)!;
const byChecks = (model: Model["id"], n: number) => RANKED.filter((c) => c.runs[model].checks === n);

/** The three trials, each scored 0..1 against the best contender (or every check). */
export function scores(c: Ranked, model: Model["id"] = "frontier") {
  const run = c.runs[model];
  return {
    correct: run.checks / CHECKS_TOTAL,
    fast: c.psp == null ? 0 : FASTEST / c.psp,
    frugal: FRUGAL(model) / run.tokens,
  };
}

// Radar: Correct at the top, Fast lower right, Frugal lower left.
const RC = { x: 120, y: 108, r: 86 };
const ANGLES = [-90, 30, 150].map((d) => (d * Math.PI) / 180);
const at = (axis: number, v: number) =>
  [RC.x + Math.cos(ANGLES[axis]) * RC.r * v, RC.y + Math.sin(ANGLES[axis]) * RC.r * v] as const;
const tri = (a: number, b: number, c: number) =>
  [at(0, a), at(1, b), at(2, c)].map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

function radar(values: readonly [number, number, number] | null, label: string): string {
  const rings = [0.25, 0.5, 0.75].map((k) => `<polygon class="rg" points="${tri(k, k, k)}"/>`).join("");
  const spokes = [0, 1, 2].map((i) => {
    const [x, y] = at(i, 1);
    return `<line class="rg" x1="${RC.x}" y1="${RC.y}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
  }).join("");
  const [tx, ty] = at(0, 1), [rx, ry] = at(1, 1), [lx, ly] = at(2, 1);
  const axes = `<text x="${tx}" y="${(ty - 10).toFixed(1)}" text-anchor="middle">I<tspan> · Correct</tspan></text>`
    + `<text x="${rx.toFixed(1)}" y="${(ry + 22).toFixed(1)}" text-anchor="middle">II<tspan> · Fast</tspan></text>`
    + `<text x="${lx.toFixed(1)}" y="${(ly + 22).toFixed(1)}" text-anchor="middle">III<tspan> · Frugal</tspan></text>`;
  let shape = "";
  if (values) {
    const points = tri(...values);
    const dots = values.map((v, i) => {
      const [x, y] = at(i, v);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5"/>`;
    }).join("");
    shape = `<polygon class="shape" points="${points}"/><g class="dots">${dots}</g>`;
  } else {
    shape = `<text class="open" x="${RC.x}" y="${RC.y + 14}" text-anchor="middle">?</text>`;
  }
  return `<svg class="ct-radar" viewBox="0 0 240 190" role="img" aria-label="${esc(label)}">${rings}${spokes}`
    + `<polygon class="grail" points="${tri(1, 1, 1)}"/>${shape}<g class="ax">${axes}</g></svg>`;
}

/** The radar cards: every contender AX333 ranked, then the open seat. */
export function renderContenders(): string {
  const cards = RANKED.map((c) => {
    const s = scores(c);
    const run = c.runs.frontier;
    const speed = c.psp == null ? `<b>Did not boot</b><span>timed out</span>` : `<b>${c.psp.toFixed(2)} ms</b><span>per frame on PSP</span>`;
    const label = `${c.name}: ${run.checks} of ${CHECKS_TOTAL} checks; ${c.psp == null ? "did not boot on PSP" : `${c.psp.toFixed(2)} ms per frame on PSP`}; ${millions(run.tokens)} tokens per app.`;
    return `<article class="ct${c.baseline ? " base" : ""}${c.psp == null ? " fallen" : ""}">`
      + `<header><h3>${esc(c.name)}</h3>${c.note ? `<span>${esc(c.note)}</span>` : ""}</header>`
      + radar([s.correct, s.fast, s.frugal], label)
      + `<dl><div><dt>I</dt><dd><b>${run.checks}/${CHECKS_TOTAL}</b><span>checks passed</span></dd></div>`
      + `<div><dt>II</dt><dd>${speed}</dd></div>`
      + `<div><dt>III</dt><dd><b>${millions(run.tokens)}</b><span>tokens per app</span></dd></div></dl></article>`;
  }).join("");
  const open = `<article class="ct open-seat"><header><h3>Your framework</h3><span>Open seat</span></header>`
    + radar(null, "An empty radar: the seat for your own framework.")
    + `<p>Any renderer that speaks <code>@pocketjs/framework/adapter</code> drives the same native tree, and can run the same four apps and 69 checks.</p>`
    + `<a href="/docs/frameworks/">Seat a framework →</a></article>`;
  return cards + open;
}

/** The header's emblem: every contender's shape inside the grail, none filling it. */
export function renderEmblem(): string {
  const c = { x: 160, y: 168 }, r = 128;
  const pt = (axis: number, v: number) =>
    `${(c.x + Math.cos(ANGLES[axis]) * r * v).toFixed(1)},${(c.y + Math.sin(ANGLES[axis]) * r * v).toFixed(1)}`;
  const poly = (a: number, b: number, d: number) => [pt(0, a), pt(1, b), pt(2, d)].join(" ");
  const rings = [44, 88, 132, 176, 220].map((k, i) => `<circle cx="${c.x}" cy="${c.y}" r="${k}" style="--i:${i}"/>`).join("");
  const shapes = RANKED.map((x, i) => {
    const s = scores(x);
    return `<polygon class="sh${x.baseline ? " base" : ""}" style="--i:${i}" points="${poly(s.correct, s.fast, s.frugal)}"/>`;
  }).join("");
  const [tx, ty] = [c.x, c.y - r], [rx, ry] = [c.x + Math.cos(ANGLES[1]) * r, c.y + Math.sin(ANGLES[1]) * r], lx = c.x - (rx - c.x);
  return `<svg viewBox="0 0 320 300"><g class="rings">${rings}</g><polygon class="grail" points="${poly(1, 1, 1)}"/>${shapes}`
    + `<text x="${tx}" y="${ty - 12}" text-anchor="middle">I · CORRECT</text>`
    + `<text x="${rx.toFixed(1)}" y="${(ry + 22).toFixed(1)}" text-anchor="middle">II · FAST</text>`
    + `<text x="${lx.toFixed(1)}" y="${(ry + 22).toFixed(1)}" text-anchor="middle">III · FRUGAL</text></svg>`;
}

/** The legend's gold outline: the best measured on every trial, at once. */
export function renderGrail(): string {
  const top = Math.max(...RANKED.map((c) => c.runs.frontier.checks));
  const correct = byChecks("frontier", top).map((c) => c.name).join(" and ");
  const fast = byPsp(FASTEST);
  const frugal = byTokens("frontier", FRUGAL("frontier")).name;
  const fastAs = fast.baseline ? "hand-written native calls" : fast.name;
  return `<svg viewBox="0 0 30 27" aria-hidden="true"><polygon points="15,2 28.5,25 1.5,25"/></svg><p><b>The grail</b> is the gold outline: as correct as ${esc(correct)}, as fast as ${esc(fastAs)}, as frugal as ${esc(frugal)}, all at once. No contender holds it yet.</p>`;
}

interface Box { x0: number; y0: number; x1: number; y1: number }
const hits = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

// Each chart is drawn twice: a wide frame, and a narrow one that phones show at
// about its own size, so its text stays readable instead of scaling down.
const FRAMES = {
  wide: { W: 520, H: 330, L: 50, R: 506, T: 18, B: 280 },
  narrow: { W: 340, H: 300, L: 30, R: 330, T: 18, B: 250 },
};
type Frame = keyof typeof FRAMES;

/** The frontier of checks against tokens for one model. */
function pareto(model: Model["id"], frame: Frame): { svg: string; note: string } {
  const { W, H, L, R, T, B } = FRAMES[frame];
  const runs = RANKED.map((c) => ({ c, ...c.runs[model] }));
  const lo = Math.min(...runs.map((r) => r.tokens)) / 1e6, hi = Math.max(...runs.map((r) => r.tokens)) / 1e6;
  const step = hi - lo > 8 ? 2 : hi - lo > 4 ? 1 : 0.5;
  const x0 = Math.floor((lo - step * 0.5) / step) * step, x1 = Math.ceil((hi + step * 0.4) / step) * step;
  const y0 = 44, y1 = 71;
  const sx = (m: number) => L + ((m - x0) / (x1 - x0)) * (R - L);
  const sy = (k: number) => T + ((y1 - k) / (y1 - y0)) * (B - T);

  // A contender is on the frontier when none spends fewer tokens and passes as many checks.
  const sorted = [...runs].sort((a, b) => a.tokens - b.tokens);
  const front: typeof runs = [];
  for (const r of sorted) if (!front.length || r.checks > front[front.length - 1].checks) front.push(r);

  let grid = "";
  for (let k = 45; k <= 65; k += 5) grid += `<line class="gl" x1="${L}" x2="${R}" y1="${sy(k)}" y2="${sy(k)}"/><text class="tk" x="${L - 8}" y="${sy(k) + 4}" text-anchor="end">${k}</text>`;
  for (let m = x0; m <= x1 + 1e-9; m += step) {
    const label = step < 1 ? m.toFixed(1) : String(m);
    grid += `<line class="gl v" x1="${sx(m)}" x2="${sx(m)}" y1="${T}" y2="${B}"/><text class="tk" x="${sx(m)}" y="${B + 18}" text-anchor="middle">${label}M</text>`;
  }
  const all = sy(CHECKS_TOTAL);
  grid += `<line class="all" x1="${L}" x2="${R}" y1="${all}" y2="${all}"/><text class="tk all-t" x="${L - 8}" y="${all + 4}" text-anchor="end">${CHECKS_TOTAL}</text>`;

  // The staircase starts at the first frontier point; the shade under it reaches the axis.
  let stair = `M${sx(front[0].tokens / 1e6)},${sy(front[0].checks)}`;
  for (let i = 0; i < front.length; i++) {
    if (i) stair += ` V${sy(front[i].checks)}`;
    stair += i + 1 < front.length ? ` H${sx(front[i + 1].tokens / 1e6)}` : ` H${R}`;
  }
  const shade = `M${sx(front[0].tokens / 1e6)},${B} V${sy(front[0].checks)} ${stair.slice(stair.indexOf(" ") + 1)} V${B} Z`;

  const lines: Box[] = [{ x0: L, x1: R, y0: all - 3, y1: all + 3 }];
  front.forEach((r, i) => {
    const x = sx(r.tokens / 1e6), y = sy(r.checks);
    const next = i + 1 < front.length ? sx(front[i + 1].tokens / 1e6) : R;
    lines.push({ x0: x, x1: next, y0: y - 3, y1: y + 3 });
    if (i) lines.push({ x0: x - 3, x1: x + 3, y0: y, y1: sy(front[i - 1].checks) });
  });
  const placed: Box[] = runs.map((r) => {
    const x = sx(r.tokens / 1e6), y = sy(r.checks);
    return { x0: x - 7, y0: y - 7, x1: x + 7, y1: y + 7 };
  });
  // Dots closer than their own size share one label, names in left-to-right order.
  // Then label the frontier first, then left to right, each where it collides with nothing drawn.
  const order = [...front, ...sorted.filter((r) => !front.includes(r))];
  const groups: (typeof runs)[] = [];
  for (const r of order) {
    const near = groups.find((g) => g.some((o) => Math.hypot(sx(o.tokens / 1e6) - sx(r.tokens / 1e6), sy(o.checks) - sy(r.checks)) < 14));
    if (near) near.push(r); else groups.push([r]);
  }
  const labels = groups.map((g) => {
    g.sort((a, b) => a.tokens - b.tokens);
    const text = g.map((r) => r.c.name).join(" · ");
    const x = g.reduce((sum, r) => sum + sx(r.tokens / 1e6), 0) / g.length, y = sy(g[0].checks);
    const half = (sx(g.at(-1)!.tokens / 1e6) - sx(g[0].tokens / 1e6)) / 2;
    const w = text.length * 6.6 + 4;
    const tries: [number, number, string][] = [[x + half + 11, y + 4, "start"], [x - half - 11, y + 4, "end"], [x, y - 12, "middle"], [x, y + 20, "middle"],
      [x + half + 8, y + 18, "start"], [x - half - 8, y + 18, "end"], [x + half + 8, y - 10, "start"], [x - half - 8, y - 10, "end"],
      [x, y + 32, "middle"], [x, y - 24, "middle"]];
    for (const t of tries) {
      const bx = t[2] === "start" ? t[0] : t[2] === "end" ? t[0] - w : t[0] - w / 2;
      const box = { x0: bx, y0: t[1] - 11, x1: bx + w, y1: t[1] + 3 };
      if (box.x0 < L + 2 || box.x1 > R + 12 || box.y0 < T - 14 || box.y1 > B - 2) continue;
      if (placed.some((p) => hits(p, box)) || lines.some((p) => hits(p, box))) continue;
      placed.push(box);
      const on = g.some((r) => front.includes(r));
      return `<text class="lb${on ? " on" : ""}" x="${t[0].toFixed(1)}" y="${t[1].toFixed(1)}" text-anchor="${t[2]}">${esc(text)}</text>`;
    }
    throw new Error(`site/arena: no room for ${text}'s label in the ${frame} ${model} frontier`);
  }).join("");
  const marks = runs.map((r) => {
    const x = sx(r.tokens / 1e6), y = sy(r.checks);
    const on = front.includes(r);
    const tip = `${r.c.name}|${r.checks} of ${CHECKS_TOTAL} checks|${millions(r.tokens)} tokens per app${on ? "|On the frontier" : ""}`;
    return `<g class="pt${on ? " on" : ""}${r.c.baseline ? " base" : ""}" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip.replace(/\|/g, ", "))}">`
      + `<circle class="hit" cx="${x}" cy="${y}" r="14"/><circle class="dot" cx="${x}" cy="${y}" r="${on ? 6 : 5}"/></g>`;
  }).join("") + labels;

  const axes = `<text class="axt" x="${R}" y="${H - 4}" text-anchor="end">Tokens per app → fewer is better</text>`
    + `<text class="axt" x="${Math.max(0, L - 40)}" y="${T - 6}">Checks passed ↑</text>`;
  const name = MODELS.find((m) => m.id === model)!.name;
  const svg = `<svg class="pf ${frame}" data-pf="${model}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Checks passed against tokens per app for ${esc(name)}; the frontier holds ${esc(front.map((r) => r.c.name).join(" and "))}.">`
    + `${grid}<path class="shade" d="${shade}"/><path class="stair" d="${stair}"/>${marks}${axes}</svg>`;
  const names = front.map((r) => r.c.name);
  const note = names.length === 1
    ? `With ${name}, <b>${names[0]}</b> holds the frontier alone: no other contender passes as many checks for fewer tokens.`
    : `With ${name}, <b>${names.slice(0, -1).join(", ")}</b> and <b>${names.at(-1)}</b> hold the frontier: no other contender passes as many checks for fewer tokens.`;
  return { svg, note };
}

export function renderPareto(): string {
  const mean = (model: Model["id"], key: keyof Run) => RANKED.reduce((sum, c) => sum + c.runs[model][key], 0) / RANKED.length;
  const ratio = mean("deepseek", "tokens") / mean("frontier", "tokens");
  const fewer = Math.round(mean("frontier", "checks") - mean("deepseek", "checks"));
  const tabs = MODELS.map((m, i) => `<button${i ? "" : ' class="on"'} type="button" aria-pressed="${!i}" data-pf-model="${m.id}">${esc(m.name)}</button>`).join("");
  const charts = MODELS.map((m, i) => {
    const { svg, note } = pareto(m.id, "wide");
    return `<div class="pf-pane${i ? "" : " on"}" data-pf-pane="${m.id}">${svg}${pareto(m.id, "narrow").svg}<p class="pf-note">${note}</p></div>`;
  }).join("");
  return `<div class="seg-bar" role="group" aria-label="Model">${tabs}</div><div class="pf-wrap">${charts}<div class="pf-tip" hidden></div></div>`
    + `<p class="pf-note dim">Across all seven, ${MODELS[1].name} spent <b>${f1(ratio)}×</b> the tokens of ${MODELS[0].name} and passed <b>${fewer}</b> fewer checks.</p>`;
}

/** PSP work per frame for every framework with a PSP row, fastest first. */
function runtime(frame: Frame): string {
  const rows = [...CONTENDERS].sort((a, b) => (a.psp ?? Infinity) - (b.psp ?? Infinity));
  const wide = frame === "wide";
  const W = FRAMES[frame].W, L = wide ? 104 : 80, rowH = 34, top = 30;
  const max = Math.max(...CONTENDERS.flatMap((c) => (c.psp == null ? [] : [c.psp]))), scale = (W - L - (wide ? 168 : 72)) / max;
  const H = top + rows.length * rowH + 8;
  const budgetX = L + BUDGET_MS * scale;
  const bars = rows.map((c, i) => {
    const y = top + i * rowH;
    const name = `<text class="nm" x="${L - 12}" y="${y + 15}" text-anchor="end">${esc(c.name)}</text>`;
    if (c.psp == null) {
      return `${name}<text class="val dim" x="${L}" y="${y + 15}">did not boot</text>`;
    }
    const over = c.psp > BUDGET_MS;
    const w = c.psp * scale;
    return `${name}<rect class="bar${over ? " over" : ""}${c.baseline ? " base" : ""}" x="${L}" y="${y + 3}" width="${w.toFixed(1)}" height="16" rx="4"/>`
      + `<text class="val" x="${(L + w + 8).toFixed(1)}" y="${y + 15}">${c.psp.toFixed(2)} ms${over && wide ? " · drops frames" : ""}</text>`;
  }).join("");
  return `<svg class="rt ${frame}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Work per frame on a 333 MHz PSP: ${rows.map((c) => `${c.name} ${c.psp == null ? "did not boot" : `${c.psp.toFixed(2)} ms`}`).join(", ")}.">`
    + `<line class="budget" x1="${budgetX}" x2="${budgetX}" y1="${top - 12}" y2="${H}"/>`
    + `<text class="budget-t" x="${budgetX + 6}" y="${top - 14}">16.67 ms · 60 fps</text>${bars}</svg>`;
}

export function renderRuntime(): string {
  const rows = [...CONTENDERS].sort((a, b) => (a.psp ?? Infinity) - (b.psp ?? Infinity));
  const floor = CONTENDERS.find((c) => c.baseline)!;
  const solid = CONTENDERS.find((c) => c.id === "solid")!;
  const over = rows.filter((c) => c.psp != null && c.psp > BUDGET_MS).map((c) => c.name);
  const fallen = rows.filter((c) => c.psp == null);
  const pct = Math.round(((solid.psp! - floor.psp!) / floor.psp!) * 100);
  const note = `<p class="pf-note"><b>${solid.name}</b> runs within <b>${pct}%</b> of hand-written native calls. ${over.join(" and ")} need more than a whole 60 fps frame of work for every frame.</p>`
    + fallen.map((c) => `<p class="pf-note dim">${c.name}'s ${(c.bundleKb! / 1000).toFixed(1)} MB bundle timed out before its first frame.</p>`).join("");
  return runtime("wide") + runtime("narrow") + note;
}
