// site/build.ts — the pocketjs.dev static-site generator.
//
//   bun site/build.ts            # -> site/dist/  (the deployable tree)
//
// Produces:
//   /pg/embed.js          the live docs demos (`:::demo <app>`)
//   /pg/pocketjs.wasm     Rust core + software rasterizer
//   /docs/*, /index.html  rendered from site/content (added below)

import { stageWebAssets } from "../tools/build/web-assets.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { marked } from "marked";
import { createHighlighter } from "shiki";
import {
  FONT_LINKS,
  ICON_LINKS,
  OG_IMAGE_URL,
  PLAYGROUND_URL,
  SITE_DESC,
  SITE_TITLE,
  SITE_URL,
  renderPage,
  siteFooter,
  siteHeader,
} from "./templates.ts";
import { BLOG_POSTS, DOC_NAV, type DocSection } from "./nav.ts";
import {
  assertDocDemoBuilt,
  findDocDemoDirectives,
  resolveDocDemo,
  type DocDemo,
} from "./doc-demos.ts";
import { ROW, screenById } from "./screens/devices.ts";
import { emitSingleLodStagePackage } from "./stage-package.ts";

const ROOT = new URL("..", import.meta.url).pathname; // repo root
const SITE = ROOT + "site/";
const OUT = SITE + "dist/";

const write = (rel: string, data: string | Uint8Array) => {
  const p = OUT + rel;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
};
const copy = (from: string, toRel: string) => {
  const p = OUT + toRel;
  mkdirSync(dirname(p), { recursive: true });
  cpSync(from, p, { recursive: true });
};

async function bundle(
  entry: string,
  outfile: string,
  opts: { external?: string[] } = {},
) {
  const res = await Bun.build({
    entrypoints: [SITE + entry],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    define: { "process.env.NODE_ENV": '"production"', "process.env.BABEL_ENV": '"production"', "process.platform": '"browser"' },
    external: opts.external,
    minify: true,
    sourcemap: "none",
  });
  if (!res.success) {
    for (const l of res.logs) console.error(String(l));
    throw new Error(`bundle failed: ${entry}`);
  }
  const code = await res.outputs[0].text();
  write(outfile, code);
  console.log(`  ${outfile}  (${(code.length / 1024).toFixed(0)} KiB)`);
}

function writeStaticHeaders(): void {
  write(
    "_headers",
    `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
`,
  );
}

// Docs slugs that were retired by merging their page into the one that already
// owned the subject. The Worker serves site/dist with not_found_handling set to
// the 404 page (site/wrangler.jsonc), so without these a bookmark to a retired
// slug dies instead of landing on its successor.
const RETIRED_DOC_SLUGS: [from: string, to: string][] = [
  ["/docs/concepts/", "/docs/architecture/"],
  ["/docs/tailwind/", "/docs/styling/"],
  ["/docs/net/", "/docs/api/"],
  ["/docs/app-contract/", "/docs/app-config/"],
];

// The editor page moved to its own site; its links keep working.
const PLAYGROUND_PATHS = ["/playground", "/playground/*"];

function writeStaticRedirects(): void {
  const lines = [
    ...RETIRED_DOC_SLUGS.map(([from, to]) => `${from} ${to} 301`),
    ...PLAYGROUND_PATHS.map((from) => `${from} ${PLAYGROUND_URL} 301`),
  ];
  write("_redirects", lines.join("\n") + "\n");
  console.log(`  _redirects  (${lines.length} rules)`);
}

async function main() {
  console.log("pocketjs.dev build:");
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeStaticHeaders();
  writeStaticRedirects();

  // 1. bundles
  // Live docs demos (`:::demo <app>`). Bundled from source so it can import
  // the framework's own touch packing helpers instead of restating them.
  await bundle("live/embed.js", "pg/embed.js");
  await bundle("assets/pocket-stage-web.js", "assets/pocket-stage-web.js");
  await bundle("assets/handheld-stages.js", "assets/handheld-stages.js", {
    external: ["/assets/pocket-stage-web.js"],
  });

  // 2. runtime assets
  // Keep the editor-facing URL byte-identical to the schema used by the
  // validator: /schema/pocket-host-2.json, independent of where the repo
  // keeps the file.
  copy(ROOT + "contracts/schema/pocket-host-2.json", "schema/pocket-host-2.json");
  copy(ROOT + "platforms/web/pocketjs.wasm", "pg/pocketjs.wasm");
  // Preserve program/provider module and worker URLs under the deployed root.
  stageWebAssets(OUT + "pg", {
    wasm: ROOT + "platforms/web/pocketjs.wasm",
    textWasm: ROOT + "platforms/web/pocket_text.wasm",
  });

  // Pocket Stage packages: one authored model per handheld and one prebuilt
  // app per model. tools/site-build.ts builds the apps first; a missing one
  // fails here when site/build.ts is run by hand.
  const pspPackage = ROOT + "engine/pocket3d/examples/handheld/assets/dibad-psp/";
  emitSingleLodStagePackage(pspPackage, OUT + "stage/", "psp-profile.json", "orbit");
  for (const device of ["new-nintendo-3ds", "ps-vita-2000"]) {
    emitSingleLodStagePackage(ROOT + `engine/pocket3d/examples/handheld/assets/${device}/`,
      OUT + `stage/${device}/`, "profile.json", "orbit");
  }
  // psp/motions-main is the density-1 build the PSP model runs; motions-main
  // beside it is the Vita's density-2 build of the same app.
  for (const app of ["3ds-demo-main", "motions-main", "psp/motions-main"]) {
    for (const ext of ["js", "pak"]) {
      const path = ROOT + `dist/handheld-apps/${app}.${ext}`;
      if (!existsSync(path)) throw new Error(`missing ${path}; run bun run site:build`);
      copy(path, `stage/handheld-apps/${app}.${ext}`);
    }
  }

  // 3. static assets + Tailwind CSS (compiled AFTER pages exist so the content
  //    scan sees every class; we render pages to a temp first, then compile).
  for (const asset of [
    // the icon family, rendered from favicon.svg by tools/icons.ts
    "favicon.svg",
    "favicon.ico",
    "favicon-96.png",
    "apple-touch-icon.png",
    // what an iOS client fetches from the root when it reads no link tag
    "apple-touch-icon-precomposed.png",
    "apple-touch-icon-167.png",
    "apple-touch-icon-152.png",
    "apple-touch-icon-120.png",
    "icon-192.png",
    "icon-512.png",
    "icon-512-maskable.png",
    "safari-pinned-tab.svg",
    "site.webmanifest",
    "og-image.svg",
    "og-image.png",
  ]) {
    if (existsSync(SITE + "assets/" + asset)) copy(SITE + "assets/" + asset, asset);
  }
  // OpenStrike desktop screenshot (referenced by the shipping-openstrike post).
  copy(SITE + "assets/os-dust2.jpg", "assets/os-dust2.jpg");
  // The original hardware capture (embedded by the introducing-pocketjs post).
  copy(SITE + "assets/pocketjs-hardware-demo.mp4", "assets/pocketjs-hardware-demo.mp4");
  // The hero demo wall + its poster frame (baked by site/bake-demo-wall.ts).
  copy(SITE + "assets/pocketjs-demo-wall.mp4", "assets/pocketjs-demo-wall.mp4");
  copy(SITE + "assets/pocketjs-demo-wall.jpg", "assets/pocketjs-demo-wall.jpg");
  // Blog illustration loops (animated GIFs rendered by the engine itself).
  if (existsSync(SITE + "assets/blog/")) {
    for (const f of readdirSync(SITE + "assets/blog/")) copy(SITE + "assets/blog/" + f, "assets/blog/" + f);
  }
  // Wall crops: hero-collage stills + use-case card backgrounds, extracted
  // from the baked demo wall's known tile grid.
  if (existsSync(SITE + "assets/wall/")) {
    for (const f of readdirSync(SITE + "assets/wall/")) copy(SITE + "assets/wall/" + f, "assets/wall/" + f);
  }

  // Sponsor avatars, downloaded by tools/sponsors.ts so the page never calls
  // out to GitHub at run time.
  if (existsSync(SITE + "assets/sponsors/")) {
    for (const f of readdirSync(SITE + "assets/sponsors/")) copy(SITE + "assets/sponsors/" + f, "assets/sponsors/" + f);
  }
  // Community author avatars are local assets, with their sources recorded beside them.
  for (const f of readdirSync(SITE + "assets/community/")) {
    if (/\.(?:jpg|png|webp)$/.test(f)) copy(SITE + "assets/community/" + f, "assets/community/" + f);
  }

  // 4. homepage — bespoke design with its own header, footer, landing.css and
  //    landing.js (framework tabs, theme buttons, community wall). Not wrapped
  //    in the shared header/footer (those stay for docs + blog).
  write("index.html", renderHome());
  // The homepage and the /for/ pages ship one stylesheet: the shared tokens and
  // shell, then the landing rules.
  write("assets/landing.css", ["tokens.css", "chrome.css", "landing.css"]
    .map((f) => readFileSync(SITE + "assets/" + f, "utf8"))
    .join("\n"));
  await bundle("assets/landing.js", "assets/landing.js");
  // Its screen captures and clips (sources in site/assets/home/SOURCES.md).
  for (const f of readdirSync(SITE + "assets/home/")) {
    if (/\.(?:webp|gif|mp4)$/.test(f)) copy(SITE + "assets/home/" + f, "assets/home/" + f);
  }
  for (const f of readdirSync(SITE + "assets/home/screens/")) copy(SITE + "assets/home/screens/" + f, "assets/home/screens/" + f);
  // The adopter logo wall (sources in site/assets/adopters/SOURCES.md).
  for (const f of readdirSync(SITE + "assets/adopters/")) {
    if (/\.(?:svg|png)$/.test(f)) copy(SITE + "assets/adopters/" + f, "assets/adopters/" + f);
  }
  // The PocketUI gallery the homepage runs live (tools/site-build.ts builds it).
  for (const f of ["pocketui-main.js", "pocketui-main.pak"]) {
    const built = ROOT + "dist/home-apps/" + f;
    if (!existsSync(built)) throw new Error(`Missing ${built}; run bun tools/site-build.ts`);
    copy(built, "pg/home/" + f);
  }

  // 4b. /for/ use-case pages: the shared header and footer around each fragment.
  for (const page of FOR_PAGES) {
    write(`for/${page.slug}/index.html`, renderForPage(page));
  }

  // 7. docs + blog (setupMarkdown installs the shared marked/shiki renderer)
  const highlight = await setupMarkdown();
  await buildDocs(highlight);
  await buildBlog();
  buildChangelog();

  // 7b. 404
  write("404.html", renderPage({
    title: "Not found",
    active: "",
    bodyClass: "",
    head: "",
    scripts: [],
    path: "/404.html",
    body: `<section class="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center px-5 py-24 text-center">
      <div class="font-mono text-6xl font-bold text-gradient">404</div>
      <h1 class="mt-4 text-2xl font-bold text-slate-100">This screen doesn't exist.</h1>
      <p class="mt-2 text-slate-400">The page you're looking for isn't in the tree — try the docs or head home.</p>
      <div class="mt-7 flex gap-3"><a href="/" class="btn btn-primary px-5 py-2.5">Home</a><a href="/docs/overview/" class="btn px-5 py-2.5">Docs</a></div>
    </section>`,
  }));

  // 8. Tailwind CSS (@source in tailwind.css scans the site/ SOURCE for classes)
  await compileCss();

  console.log("pocketjs.dev build: done -> site/dist/");
}

// The homepage is a standalone document (its design owns its own header +
// footer + CSS). site/home.html holds the body; site/assets/landing.css the
// styles. Display faces come from Google Fonts; the fallback stacks keep the
// page readable when that request fails. Its meta description is the shared
// SITE_DESC, so the positioning sentence is stated in exactly one place.
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The sponsor gallery is generated data: `bun tools/sponsors.ts` refreshes
// site/sponsors.json and the avatars beside it (public sponsorships only).
const SPONSOR_SLOT = "{{SPONSOR_GALLERY}}";
function renderSponsorGallery(): string {
  const { sponsors } = JSON.parse(readFileSync(SITE + "sponsors.json", "utf8")) as {
    sponsors: { login: string; name: string; url: string; avatar: string }[];
  };
  return sponsors
    .map((s) => {
      const label = escapeHtml(s.name === s.login ? s.login : `${s.name} (${s.login})`);
      return `<a href="${s.url}" target="_blank" rel="noreferrer" title="${label}">` +
        `<img src="${s.avatar}" alt="${label}" width="56" height="56" loading="lazy"></a>`;
    })
    .join("\n      ");
}

// The homepage marks where the shared header and footer go; each mark appears once.
function fillSlot(html: string, slot: string, value: string): string {
  const count = html.split(slot).length - 1;
  if (count !== 1) throw new Error(`Expected ${slot} exactly once; found ${count}`);
  return html.replace(slot, () => value);
}

/** The devices section's row: every screen at 58 CSS px to the inch, so the
 *  figures keep their physical proportions. The second copy closes the loop. */
function renderScreenRow(): string {
  const figures = (copy: boolean) => ROW.map((id) => {
    const { name, px, inches, round } = screenById(id);
    if (!px || !inches) throw new Error(`site/screens: ${id} stands in the row without px and inches`);
    if (!existsSync(`${SITE}assets/home/screens/${id}.webp`)) throw new Error(`Missing screens/${id}.webp; run bun site/screens/render.ts ${id}`);
    const scale = (inches * 58) / Math.hypot(px[0], px[1]);
    const w = Math.round(px[0] * scale), h = Math.round(px[1] * scale);
    return `<figure><img${round ? ' class="round"' : ""} src="/assets/home/screens/${id}.webp" alt="${copy ? "" : `The component on ${name}`}" width="${w}" height="${h}" loading="lazy"><figcaption>${name} <span>${inches}″</span></figcaption></figure>`;
  }).join("");
  return `<div class="scr-row"><div class="scr-track">${figures(false)}<div class="dup" aria-hidden="true">${figures(true)}</div></div></div>`;
}

function renderHome(): string {
  const raw = readFileSync(SITE + "home.html", "utf8");
  const slots = raw.split(SPONSOR_SLOT).length - 1;
  if (slots !== 1) throw new Error(`Expected ${SPONSOR_SLOT} exactly once in the homepage; found ${slots}`);
  const body = fillSlot(fillSlot(raw.replace(SPONSOR_SLOT, () => renderSponsorGallery()),
    "{{SITE_HEADER}}", siteHeader("home")), "{{SITE_FOOTER}}", siteFooter())
    .replace("{{SCREEN_ROW}}", () => renderScreenRow());
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "SoftwareSourceCode",
    name: "PocketJS",
    description: SITE_DESC,
    url: SITE_URL,
    codeRepository: "https://github.com/pocket-nexus/pocketjs",
    programmingLanguage: ["TypeScript", "JavaScript", "Rust"],
    runtimePlatform: [
      "Sony PSP",
      "Sony PS Vita",
      "Nokia E7 (Symbian)",
      "ESP32",
      "Game Boy Advance",
      "Game Boy",
      "NES",
      "Playdate",
      "macOS",
      "PPSSPP",
      "Vita3K",
      "WebAssembly",
      "Bun",
    ],
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${SITE_TITLE}</title>
<meta name="description" content="${SITE_DESC}">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${SITE_URL}/">
<meta property="og:title" content="${SITE_TITLE}">
<meta property="og:description" content="${SITE_DESC}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="PocketJS">
<meta property="og:url" content="${SITE_URL}/">
<meta property="og:image" content="${OG_IMAGE_URL}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${SITE_TITLE}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${SITE_TITLE}">
<meta name="twitter:description" content="${SITE_DESC}">
<meta name="twitter:image" content="${OG_IMAGE_URL}">
<meta name="theme-color" content="#0b0a10">
${ICON_LINKS}
${FONT_LINKS}
<link rel="stylesheet" href="/assets/landing.css">
<script type="application/ld+json">${jsonLd}</script>
</head>
<body>
${body}
<script type="module" src="/assets/landing.js"></script>
</body>
</html>`;
}

// The /for/ pages are standalone documents in the homepage's look: the shared
// header and footer around site/for/<slug>.html, styled by assets/landing.css.
// Games and 3D have no page here: that subject belongs to its own site.
const FOR_PAGES = [
  {
    slug: "interfaces",
    title: "PocketJS for user interfaces",
    desc: "Components, signals and utility classes in SolidJS — or any framework targeting @pocketjs/framework/adapter — become one native tree that runs on every machine in the registry.",
  },
  {
    slug: "agents",
    title: "PocketJS for AI-native apps",
    desc: "A virtual clock makes every frame a pure function of an input tape: sessions agents can drive, replay and diff.",
  },
];

function renderForPage(page: { slug: string; title: string; desc: string }): string {
  const main = readFileSync(SITE + `for/${page.slug}.html`, "utf8");
  const url = `${SITE_URL}/for/${page.slug}/`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title} · PocketJS</title>
<meta name="description" content="${page.desc}">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${url}">
<meta property="og:title" content="${page.title} · PocketJS">
<meta property="og:description" content="${page.desc}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="PocketJS">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${OG_IMAGE_URL}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${page.title} · PocketJS">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${page.title} · PocketJS">
<meta name="twitter:description" content="${page.desc}">
<meta name="twitter:image" content="${OG_IMAGE_URL}">
<meta name="theme-color" content="#0b0a10">
${ICON_LINKS}
${FONT_LINKS}
<link rel="stylesheet" href="/assets/landing.css">
</head>
<body>
${siteHeader()}
${main}
${siteFooter()}
</body>
</html>`;
}

async function compileCss() {
  const proc = Bun.spawnSync(
    ["bunx", "@tailwindcss/cli", "-i", SITE + "assets/tailwind.css", "-o", OUT + "assets/site.css", "--minify"],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) {
    console.error(proc.stderr.toString());
    throw new Error("tailwind build failed");
  }
  const bytes = Bun.file(OUT + "assets/site.css").size;
  console.log(`  assets/site.css  (${(bytes / 1024).toFixed(0)} KiB)`);
}

type Highlight = (text: string, rawLang: string) => string;

// Syntax highlighting: Shiki's one-dark-pro (build-time, self-contained themed
// HTML). Installs marked's code renderer so
// every fenced block (docs + blog) becomes a highlighted <pre class="shiki">.
async function setupMarkdown(): Promise<Highlight> {
  const highlighter = await createHighlighter({
    themes: ["one-dark-pro"],
    langs: ["tsx", "typescript", "jsx", "javascript", "json", "bash", "rust", "toml", "html", "vue", "css", "diff", "c", "cpp"],
  });
  const LANG_ALIAS: Record<string, string> = { ts: "typescript", js: "javascript", sh: "bash", shell: "bash", console: "bash", jsonc: "json", rs: "rust", text: "text", txt: "text" };
  const loaded = new Set(highlighter.getLoadedLanguages());
  const highlight = (text: string, rawLang: string) => {
    const raw = rawLang.trim().split(/\s+/)[0].toLowerCase();
    const lang = LANG_ALIAS[raw] ?? raw;
    const use = loaded.has(lang) ? lang : "text";
    return highlighter.codeToHtml(text, { theme: "one-dark-pro", lang: use });
  };
  marked.use({
    renderer: {
      code(token: { text?: string; lang?: string }) {
        const text = token.text ?? "";
        return highlight(text, token.lang ?? "");
      },
      // GitHub-style heading slugs so in-page anchors (#3d-transforms) and
      // deep links into docs sections work.
      heading(token: { tokens?: unknown[]; depth?: number; text?: string }) {
        const depth = token.depth ?? 1;
        const html = this.parser!.parseInline(token.tokens as never);
        const slug = (token.text ?? "")
          .toLowerCase()
          .replace(/<[^>]+>/g, "")
          .replace(/[`*_]/g, "")
          .replace(/[^a-z0-9\s-]/g, "")
          .trim()
          .replace(/\s+/g, "-");
        return `<h${depth} id="${slug}">${html}</h${depth}>\n`;
      },
    },
  });
  return highlight;
}

const DOC_DEMO_SCRIPT = '<script type="module" src="/pg/embed.js"></script>';

// `:::demo <app>` -> a live PocketJS app on the page. The figure carries every
// resolved fact site/live/embed.js needs; the markdown carries only the
// app name and an optional caption.
//
// The .pg-stage chrome is deliberately NOT reused: site/assets/chrome.css hides
// .pg-stage__screen (that stage textures onto a Three.js model) and hardcodes a
// 16/9 box, which is wrong for a 320x480 portrait app. .doc-demo is its own
// component in site/assets/tailwind.css.
function docDemoFigure(demo: DocDemo, caption: string): string {
  // A caption is the directive's own body. A bare `:::demo <app>` gets none:
  // the page's prose around it is the docs author's, not this generator's.
  const captionHtml = caption ? (marked.parseInline(caption) as string) : "";
  const attrs: Record<string, string> = {
    "data-app": demo.app,
    "data-package-id": demo.packageId,
    "data-instance": "/pg/programs/web/app-instance.html",
    "data-wasm": "/pg/pocketjs.wasm",
    "data-bundle": `/pg/demos/${demo.bundleFile}`,
    "data-pak": `/pg/demos/${demo.pakFile}`,
    "data-width": String(demo.width),
    "data-height": String(demo.height),
    "data-density": String(demo.rasterDensity),
  };
  const attrText = Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(" ");
  return (
    `<figure class="doc-demo" data-doc-demo data-state="idle" ${attrText}>` +
    `<div class="doc-demo__stage" style="--doc-demo-w:${demo.width}px;--doc-demo-ratio:${demo.width}/${demo.height}">` +
    `<canvas class="doc-demo__screen" data-doc-demo-canvas width="${demo.width}" height="${demo.height}"` +
    ` role="img" aria-label="${demo.title}, running live"></canvas>` +
    `<p class="doc-demo__status" data-doc-demo-status>${demo.title} starts when you scroll it into view.</p>` +
    `</div>` +
    (captionHtml ? `<figcaption class="doc-demo__caption">${captionHtml}</figcaption>` : "") +
    `</figure>`
  );
}

async function buildDocs(highlight: Highlight) {
  let frameworkCodeId = 0;
  // One copy per app however many pages embed it.
  const copiedDemos = new Set<string>();
  const renderDocDemos = async (markdown: string, used: DocDemo[]) => {
    const directives = findDocDemoDirectives(markdown);
    if (directives.length === 0) return markdown;
    const lines = markdown.split("\n");
    for (const directive of directives) {
      const demo = await resolveDocDemo(directive.app);
      // dist/ holds no demo artifact on a fresh clone, so this is the default
      // state, not an edge case: name the command instead of shipping a page
      // with a dead frame.
      assertDocDemoBuilt(demo);
      used.push(demo);
      if (!copiedDemos.has(demo.app)) {
        copiedDemos.add(demo.app);
        copy(demo.distJs, `pg/demos/${demo.bundleFile}`);
        copy(demo.distPak, `pg/demos/${demo.pakFile}`);
      }
      lines[directive.start] = `\n${docDemoFigure(demo, directive.caption)}\n`;
      for (let i = directive.start + 1; i <= directive.end; i++) lines[i] = "";
    }
    return lines.join("\n");
  };
  const renderFrameworkCode = (markdown: string) =>
    markdown.replace(/:::framework-code\n([\s\S]*?)\n:::/g, (_match, body: string) => {
      const FW_LABELS = { solid: "Solid", "vue-vapor": "Vue Vapor", octane: "Octane" } as const;
      const variants: { framework: keyof typeof FW_LABELS; code: string; lang: string; label: string }[] = [];
      body.replace(/```([^\n]*)\n([\s\S]*?)```/g, (_fence, meta: string, code: string) => {
        const parts = meta.trim().split(/\s+/);
        const framework = parts.find((part: string): part is keyof typeof FW_LABELS => part in FW_LABELS);
        if (!framework) return "";
        variants.push({
          framework,
          code: code.replace(/\n$/, ""),
          lang: parts[0] || "text",
          label: FW_LABELS[framework],
        });
        return "";
      });
      if (variants.length === 0) return body;
      const id = frameworkCodeId++;
      const group = `doc-fw-code-${id}`;
      const inputs = variants
        .map((variant, i) =>
          `<input class="doc-fw-radio doc-fw-radio-${variant.framework}" type="radio" name="${group}" id="${group}-${variant.framework}"${i === 0 ? " checked" : ""}>`,
        )
        .join("");
      const tabs = variants
        .map(
          (variant) =>
            `<label class="doc-fw-tab doc-fw-tab-${variant.framework}" for="${group}-${variant.framework}">${variant.label}</label>`,
        )
        .join("");
      const panels = variants
        .map(
          (variant) =>
            `<div class="doc-fw-panel doc-fw-panel-${variant.framework}" data-framework="${variant.framework}">${highlight(variant.code, variant.lang)}</div>`,
        )
        .join("");
      return `<div class="doc-fw-code">${inputs}<div class="doc-fw-tabs" role="tablist">${tabs}</div><div class="doc-fw-panels">${panels}</div></div>`;
    });
  type DocsTree = {
    active: string;
    docsDir: string;
    head: string;
    nav: DocSection[];
    outPrefix: string;
    robots?: string;
    transformFrameworkCode: boolean;
  };
  const buildTree = async (tree: DocsTree) => {
    if (!existsSync(tree.docsDir)) return;
    const hrefFor = (slug: string) => `/${tree.outPrefix}/${slug}/`;
    const sidebarFor = (active: string) =>
      tree.nav.map(
        (sec) =>
          `<div class="doc-sec"><div class="doc-sec-t">${sec.title}</div>` +
          sec.items
            .map((it) => `<a href="${hrefFor(it.slug)}" class="${it.slug === active ? "on" : ""}"${it.slug === active ? ' aria-current="page"' : ""}>${it.title}</a>`)
            .join("") +
          `</div>`,
      ).join("");
    const allSlugs = tree.nav.flatMap((s) => s.items);
    for (let i = 0; i < allSlugs.length; i++) {
      const { slug, title } = allSlugs[i];
      const md = tree.docsDir + slug + ".md";
      if (!existsSync(md)) {
        console.warn(`  ${tree.outPrefix}: MISSING ${slug}.md`);
        continue;
      }
      const source = readFileSync(md, "utf8");
      const pageDemos: DocDemo[] = [];
      const withDemos = await renderDocDemos(source, pageDemos);
      const html = await marked.parse(tree.transformFrameworkCode ? renderFrameworkCode(withDemos) : withDemos);
      const prev = allSlugs[i - 1];
      const next = allSlugs[i + 1];
      const pager =
        `<nav class="doc-pager">` +
        (prev ? `<a href="${hrefFor(prev.slug)}" class="prev"><span>Previous</span>${prev.title}</a>` : `<span></span>`) +
        (next ? `<a href="${hrefFor(next.slug)}" class="next"><span>Next</span>${next.title}</a>` : `<span></span>`) +
        `</nav>`;
      const body =
        `<div class="doc-shell">` +
        `<details class="doc-mobile-nav"><summary><span>Browse docs</span><span class="doc-current">${title}</span></summary>` +
        `<nav class="doc-mobile-links" aria-label="Documentation">${sidebarFor(slug)}</nav></details>` +
        `<aside class="doc-nav"><nav aria-label="Documentation">${sidebarFor(slug)}</nav></aside>` +
        `<article class="doc-body" data-slug="${slug}"><div class="prose prose-invert max-w-none doc-content">${html}</div>${pager}</article></div>`;
      write(`${tree.outPrefix}/${slug}/index.html`, renderPage({
        title,
        active: tree.active,
        body,
        bodyClass: "doc-page",
        head: tree.head,
        // Only a page that carries a demo pays for the embed bundle.
        scripts: pageDemos.length > 0 ? [DOC_DEMO_SCRIPT] : [],
        path: hrefFor(slug),
        robots: tree.robots,
      }));
    }
    if (allSlugs.length > 0) {
      const robotsMeta = tree.robots ? `<meta name="robots" content="${tree.robots}">` : "";
      write(
        `${tree.outPrefix}/index.html`,
        `<!doctype html><meta charset="utf-8">${robotsMeta}<meta http-equiv="refresh" content="0; url=${hrefFor(allSlugs[0].slug)}">`,
      );
    }
    console.log(`  ${tree.outPrefix}  (${allSlugs.length} pages)`);
  };

  await buildTree({
    active: "docs",
    docsDir: SITE + "content/docs/",
    nav: DOC_NAV,
    outPrefix: "docs",
    transformFrameworkCode: true,
  });
}

// --- blog: /blog/ index + one page per post from site/content/blog/<slug>.md.
// Relies on the marked/shiki renderer installed by setupMarkdown().
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function formatPostDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

const BLOG_DESC = "Announcements and engineering notes from the PocketJS team.";
function buildChangelog() {
  const md = SITE + "content/changelog.md";
  if (!existsSync(md)) return;
  const html = marked.parse(readFileSync(md, "utf8")) as string;
  write("changelog/index.html", renderPage({
    title: "Changelog",
    active: "changelog",
    desc: "Engine and site milestones — what shipped in each PocketJS release.",
    path: "/changelog/",
    body:
      `<main class="mx-auto w-full max-w-3xl px-6 py-14">` +
      `<article class="prose prose-invert max-w-none doc-content">${html}</article>` +
      `</main>`,
  }));
  console.log("  changelog  (1 page)");
}

async function buildBlog() {
  const dir = SITE + "content/blog/";
  const posts = [...BLOG_POSTS].sort((a, b) => (a.date < b.date ? 1 : -1));
  const rendered: typeof posts = [];
  for (const post of posts) {
    const md = dir + post.slug + ".md";
    if (!existsSync(md)) {
      console.warn(`  blog: MISSING ${post.slug}.md`);
      continue;
    }
    const html = await marked.parse(readFileSync(md, "utf8"));
    const body =
      `<article class="mx-auto max-w-3xl px-5 py-14">` +
      `<a href="/blog/" class="text-sm text-slate-400 hover:text-brand-2">&larr; Blog</a>` +
      `<header class="mt-4 border-b border-line pb-8">` +
      `<time datetime="${post.date}" class="font-mono text-xs uppercase tracking-wide text-slate-500">${formatPostDate(post.date)}</time>` +
      `<h1 class="mt-3 text-4xl font-bold tracking-tight text-slate-100">${post.title}</h1>` +
      `<p class="mt-4 text-lg text-slate-400">${post.description}</p>` +
      `<p class="mt-4 text-sm text-slate-400">Written by <a class="font-semibold text-slate-200 hover:text-brand-2" href="${post.author.url}" target="_blank" rel="noreferrer">${post.author.name}</a></p>` +
      `</header>` +
      `<div class="prose prose-invert max-w-none doc-content mt-8">${html}</div>` +
      `</article>`;
    write(`blog/${post.slug}/index.html`, renderPage({
      title: post.title,
      active: "blog",
      body,
      bodyClass: "",
      head: "",
      scripts: [],
      path: `/blog/${post.slug}/`,
      description: post.description,
    }));
    rendered.push(post);
  }
  const cards = rendered
    .map(
      (p) =>
        `<a href="/blog/${p.slug}/" class="group block rounded-xl border border-line bg-surface/60 p-6 transition-colors hover:border-brand">` +
        `<time datetime="${p.date}" class="font-mono text-xs uppercase tracking-wide text-slate-500">${formatPostDate(p.date)}</time>` +
        `<h2 class="mt-2 text-2xl font-bold text-slate-100 group-hover:text-brand-2">${p.title}</h2>` +
        `<p class="mt-2 text-slate-400">${p.description}</p>` +
        `<span class="mt-4 inline-block text-sm font-semibold text-brand-2">Read post &rarr;</span>` +
        `</a>`,
    )
    .join("");
  write("blog/index.html", renderPage({
    title: "Blog",
    active: "blog",
    body:
      `<section class="mx-auto max-w-3xl px-5 pb-20 pt-14">` +
      `<h1 class="text-4xl font-bold tracking-tight text-slate-100">Blog</h1>` +
      `<p class="mt-3 text-slate-400">${BLOG_DESC}</p>` +
      `<div class="mt-10 grid gap-5">${cards}</div>` +
      `</section>`,
    bodyClass: "",
    head: "",
    scripts: [],
    path: "/blog/",
    description: BLOG_DESC,
  }));
  console.log(`  blog  (${rendered.length} posts)`);
}

await main();
