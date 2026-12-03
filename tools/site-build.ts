// Reproducible pocketjs.dev build from a fresh checkout. Keep local preview,
// main deploys, and tag releases on the same prerequisite chain.
import { docDemoAppsIn, resolveDocDemo } from "../site/doc-demos.ts";

const ROOT = new URL("..", import.meta.url).pathname;

async function run(...args: string[]) {
  const child = Bun.spawn(["bun", ...args], {
    cwd: ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) process.exit(exitCode);
}

await run("tools/wasm.ts");
await run("tools/text-wasm.ts");
// Live docs demos: every app a `:::demo <app>` directive names under
// site/content/docs/. site/build.ts throws when one of these is missing, so
// the artifact chain and the directive stay in step from a fresh checkout.
for (const app of docDemoAppsIn(ROOT + "site/content/docs/")) {
  const demo = await resolveDocDemo(app);
  await run("tools/build.ts", demo.output, `--framework=${demo.framework}`);
}
// One app per authored handheld model, at that model's display size and
// density. The PSP and the Vita both run the motion studies: the PSP build is
// density 1 and has its own directory, so the two never share a file name.
await run("tools/build.ts", "3ds-demo-main", "--outdir=dist/handheld-apps");
await run("tools/build.ts", "motions-main", "--density=2", "--outdir=dist/handheld-apps");
await run("tools/build.ts", "motions-main", "--outdir=dist/handheld-apps/psp");
// The homepage runs the PocketUI gallery at any size. It compiles for the
// macOS widget host: a pointer, a keyboard and two device pixels to each
// logical one. A build without a plan would take the PSP's modality, and
// PocketUI would then take no clicks. `pocket compile` resolves the plan;
// the build then writes the bundle where site/build.ts copies it from.
await run("tools/pocket.ts", "compile", "--config", "apps/pocketui/pocket.host.config.ts", "--target", "macos-widget", "--output", `${ROOT}dist/home-apps/pocketui.pkb`);
await run("tools/build.ts", "--plan=apps/pocketui/.pocket/macos-widget/plan.json", "--config=apps/pocketui/pocket.host.config.ts", "--project-root=apps/pocketui", "--outdir=dist/home-apps");
// site/build.ts bundles the playground runtimes with dist/hero.styles.ts.
await run("tools/build.ts", "hero");
await run("site/build.ts");
