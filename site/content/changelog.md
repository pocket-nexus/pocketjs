# Changelog

Engine and site milestones, newest first. Versions track the
`@pocketjs/framework` npm package.

## 0.18.0 — December 21, 2026

**PocketUI, pocket dev with docked DevTools, external host targets, portable TEX_FORMAT codes, and a faster software rasterizer.**

This release makes SolidJS the default framework, separates the guest compiler
from MicroTS, and adds `pocket dev` with live browser preview, hot reload, and
docked DevTools alongside external host target and runtime release support in
the CLI. On the engine side, the software rasterizer adds a 32-row banded
`SceneIndex`, row-span and SWAR `TEX_TRI` paths, `INDEXED8` masks, and native
`RGB565` textures; new platform drivers and runtimes land for JavaScriptCore
(macOS and Linux), PlayStation 3 (RSX), HPM6880 (VG-Lite), ArtInChip D125
(GE2D), and SiFli SF32LB57x (EPIC). The Rust SDK crates are published at 0.18.0
alongside `@pocketjs/framework` and `@pocketjs/cli`.

### Breaking changes

- Guest compilation is separated from MicroTS (#784). Guest builds compile
  TypeScript as written with `framework/src/guest-tasks.ts`: they do not follow
  generated Rust integer wrapping, `f32` rounding, value copies, or
  out-of-range reads, do not check the AOT subset, and provide no model host
  services. In a Solid build, `./app` beside `app.ts` and `app.tsx` resolves to
  `app.ts`.
- Portable `TEX_FORMAT` codes replace PSP-specific `PSM` constants (#808, #825).
  `pocket_spec::tex_format` (`RGBA8 = 0`, `BGR565 = 1`, `ABGR4444 = 2`,
  `INDEXED8 = 3`, `RGB565 = 4`) and `POCKET_TEX_FORMAT_*` replace
  `pocket_spec::psm` and `.psm` fields across contracts, engine crates, and C
  drivers. `images.json` and `sprites.json` use semantic format strings
  (`"rgba8"`, `"rgba4"`, `"rgb565"`, `"indexed8"`).
- Hardware graphics drivers under `devices/` move to `gfx/` (#796), and
  Pocket3D returns to the MIT license (#809).
- Pocket Pi blog posts and site references are removed (#740):
  `/blog/pocket-pi-on-esp32-p4/`, `/blog/pocket-pi-agent-native-runtime/`, and
  `/blog/agent-native-runtime-embedded-systems/` stop resolving.

### Features

- feat(core): draw arcs under rotation (#731) ([8759ed00](https://github.com/pocket-nexus/pocketjs/commit/8759ed00e2176e6805fb6fb97e874297eee74b93))
- feat(input): pass hover, scroll and exact touch positions to the guest (#730) ([660a35bd](https://github.com/pocket-nexus/pocketjs/commit/660a35bddf72d768f04beec6111ae757dfd5484f))
- feat(ui): PocketUI as @pocketjs/framework/ui (#739) ([2b18bfe4](https://github.com/pocket-nexus/pocketjs/commit/2b18bfe4a453541cfcaab92ef9c92eedbb19c4af))
- feat(site): Modern UI. Minimal footprint. (#741) ([a128dda4](https://github.com/pocket-nexus/pocketjs/commit/a128dda49d34a929ecf626ab1f2ef50dedf33ca8))
- feat(site): every page takes the new look; Applets in the nav (#753) ([417782b7](https://github.com/pocket-nexus/pocketjs/commit/417782b776fb1e0f26bbeabecc98b9ed0e5b3f4d))
- feat(pocket3d): 3d.pocket.nexus takes the new PocketJS look (#754) ([de187c8b](https://github.com/pocket-nexus/pocketjs/commit/de187c8b9599e01dd524e0ec84bb7c077aff466d))
- feat(microts): the site takes the new PocketJS look (#755) ([6614ea68](https://github.com/pocket-nexus/pocketjs/commit/6614ea689dfe5d160d04702c62b5a12facb0b265))
- feat(core): draw glyphs under rotation (#750) ([5d5c020b](https://github.com/pocket-nexus/pocketjs/commit/5d5c020b783e7ce95891d62bcd3ab5b6daa923a0))
- feat(microts): generate in-place font and image loaders in include.rs (#748) ([ed8b0c71](https://github.com/pocket-nexus/pocketjs/commit/ed8b0c718c72b020e13528d70ef5bb4152b6185b))
- feat(microts): bind Text style and select Image src by literal ternary in AOT views (#751) ([d33b8867](https://github.com/pocket-nexus/pocketjs/commit/d33b8867c1b6cd0adcd49e98a1fa59dc9cb53f44))
- feat(build): select the regular, bold and mono faces with app.fonts (#749) ([1b5bd030](https://github.com/pocket-nexus/pocketjs/commit/1b5bd030f9e36ffe199eff0b7a8429417bbad55c))
- feat(microts): deliver ActionHandler release, hold and held mask to AOT views (#752) ([557ad61e](https://github.com/pocket-nexus/pocketjs/commit/557ad61e18feb7f7c64d031fb3aeef62d4737490))
- feat(video-outro): the end card takes the new look (#763) ([55c35450](https://github.com/pocket-nexus/pocketjs/commit/55c3545029d3fb6ba1598e2f98915e1fe1eea26d))
- feat(esp-idf): present esp_lcd frames behind the panel's scan (#764) ([98ead939](https://github.com/pocket-nexus/pocketjs/commit/98ead93907e326df1387e0611b75ac9008a24e3d))
- feat(esp-idf): flush column windows in staged esp_lcd presentation (#765) ([37183c88](https://github.com/pocket-nexus/pocketjs/commit/37183c8832d34083f89b0301fabe7c22034e5008))
- feat(esp-idf): turn the dpi picture 180 degrees for an upside-down panel (#769) ([618c1ba9](https://github.com/pocket-nexus/pocketjs/commit/618c1ba971d447944b19a48d308059c0aec5d7cf))
- feat(runtime): advance a frame without presenting it through the c abi (#770) ([4f0dabf5](https://github.com/pocket-nexus/pocketjs/commit/4f0dabf57ec1b89e024c7524a910adc47928d6ef))
- feat(esp-idf): flip the dpi picture between two framebuffers (#772) ([5ce7a892](https://github.com/pocket-nexus/pocketjs/commit/5ce7a892cad9c8929f634841ec05177fb093ed33))
- feat(guest-jsc): JavaScriptCore guest and native text runs on wgpu (#773) ([064f60f9](https://github.com/pocket-nexus/pocketjs/commit/064f60f92e3281d4882b0c86021e2345ff1cb14f))
- feat(input): hover, cursors, text wrapping, font slots, module aliases and browser input for desktop-class hosts (#774) ([80ce2613](https://github.com/pocket-nexus/pocketjs/commit/80ce26138f802232f5edf1f1850b811c23adb27a))
- feat(guest-jsc): support Linux via WebKitGTK JavaScriptCore (#775) ([72b7d9a8](https://github.com/pocket-nexus/pocketjs/commit/72b7d9a8521b7e1aac55c9f1358853ded2076bce))
- feat(framework): expose adapter and bench-sdk subpaths with Octane gesture parity (#776) ([b2382a91](https://github.com/pocket-nexus/pocketjs/commit/b2382a917e11b789af1154b6e7e4a4de380d5de8))
- feat(ps3): add PlayStation 3 runtime, host contract, and closed-loop DevShell (#777) ([1b92280f](https://github.com/pocket-nexus/pocketjs/commit/1b92280f140bbaac6f75db3d8392a18d9570cc29))
- feat(framework,site): default to SolidJS and update homepage narrative (#779) ([26e05b42](https://github.com/pocket-nexus/pocketjs/commit/26e05b42205db1bba679c1d5fdd93e932e2adab8))
- feat(ps3): add RSX hardware GPU renderer and native 1080p 3x profile (#780) ([f5d6479b](https://github.com/pocket-nexus/pocketjs/commit/f5d6479bec1aee487c5dd7b285dad532493e8509))
- feat(site): hide AX333 on pocketjs.dev homepage and add to pocket.nexus (#781) ([c638b743](https://github.com/pocket-nexus/pocketjs/commit/c638b7430c448fa8ed13bc0278b1e6f2bdae2609))
- feat(site): homepage across every screen, a live PocketUI and the framework arena (#782) ([e227c5ef](https://github.com/pocket-nexus/pocketjs/commit/e227c5ef9f27021a0f385026ddddedf827e1eaab))
- feat(sifli): support SF32LB57x with EPIC projected images and queued rendering (#787) ([495ad3ff](https://github.com/pocket-nexus/pocketjs/commit/495ad3ff9a9b40a232b70fd5e4b8d9919ed3af43))
- feat(site): redraw the Proving Ground as a memory field and clock traces (#790) ([d5c01a0a](https://github.com/pocket-nexus/pocketjs/commit/d5c01a0a092de48fe39fe78f75b9005e15c05c81))
- feat(build): pack images as 8-bit palette textures (#791) ([f432b099](https://github.com/pocket-nexus/pocketjs/commit/f432b099b018fe7a4b39ec003a7637e936438070))
- feat(site): link AX333 from the top nav and footer (#797) ([bbe698f6](https://github.com/pocket-nexus/pocketjs/commit/bbe698f60199d70a8b1b238f945507a4f695029c))
- feat(runtime): support configurable display buffer_count for double/triple buffering (#800) ([ed11c8a9](https://github.com/pocket-nexus/pocketjs/commit/ed11c8a9526b0e62d1e6f93d0d48664d34c9c460))
- feat(hpm): add HPM6880 VG-Lite, PDMA, and Parallel RGB platform drivers (#795) ([2699585e](https://github.com/pocket-nexus/pocketjs/commit/2699585eb6fb8cabee4e6d7e7ef772937102cdf6))
- feat(site): add adopter logo row and rename the AX333 nav entry to Bench (#813) ([931e0297](https://github.com/pocket-nexus/pocketjs/commit/931e02976bcb35ed9fd01a4b4618cab0b30b516d))
- feat(cli): support external host targets and runtime releases (#816) ([046a8999](https://github.com/pocket-nexus/pocketjs/commit/046a899954af43b4e2f81e86e5edea4e037bca1f))
- feat(platform): add generic pak asset bakers and dynamic BGR565 texture hooks (#818) ([f321c92c](https://github.com/pocket-nexus/pocketjs/commit/f321c92cffa99474804e98172e0046ed4668f780))
- feat(raster): add native RGB565 texture format and fast paths (#825) ([a6081237](https://github.com/pocket-nexus/pocketjs/commit/a60812379434a16ac92669bdc0bfbc2f2755505d))
- feat(aic): add ArtInChip D125 GE2D renderer and Luban-Lite platform drivers (#826) ([7843c9ca](https://github.com/pocket-nexus/pocketjs/commit/7843c9ca8f41f6a601e3998ad13f471a16c75b40))
- feat(ui): joined stacks: a Segmented is one control in every theme (#827) ([eb76cfc2](https://github.com/pocket-nexus/pocketjs/commit/eb76cfc27b7ed660e9ddcafa67359782a0b515f5))
- feat(cli): add pocket dev preview with hot reload and docked DevTools (#822) ([f3ce8f05](https://github.com/pocket-nexus/pocketjs/commit/f3ce8f054ae1d905dc230ced8322f5d0c8e2946f))

### Fixes

- fix(core): keep the rounded corners of rotated flat boxes (#322) ([21ac1ca3](https://github.com/pocket-nexus/pocketjs/commit/21ac1ca3561053579d263f207490da7ec08d947c))
- fix(zephyr): write display pixels in Zephyr's byte order (#703) ([472b4a2a](https://github.com/pocket-nexus/pocketjs/commit/472b4a2a1822e02b56651c73613c767ed244bcd8))
- fix(microts): negate a negative model constant without writing `--` (#732) ([45a65e0e](https://github.com/pocket-nexus/pocketjs/commit/45a65e0ed2b62cc809fd9e6b199db1712a7cb0f1))
- fix(microts): give each read of a module constant its own temporaries (#733) ([478f0ba9](https://github.com/pocket-nexus/pocketjs/commit/478f0ba94646438f4c8f647dd82d1098d8470504))
- fix(microts): bake AOT images from the same inputs and checks as the guest build (#734) ([7ad336fa](https://github.com/pocket-nexus/pocketjs/commit/7ad336fac201bf58390906d8cd2692bf23cb0565))
- fix(microts): resolve an extensionless model import from every module of an AOT app (#735) ([8ce7be89](https://github.com/pocket-nexus/pocketjs/commit/8ce7be8958ffd0339c06be2bb0040a08fdf21d99))
- fix(microts): generate Rust without unused-code warnings (#736) ([1a2cbafb](https://github.com/pocket-nexus/pocketjs/commit/1a2cbafb7a9ab533f95be60508d356ea7c63de29))
- fix(microts): find the compiled model under the views' path spelling (#737) ([4eaf48b6](https://github.com/pocket-nexus/pocketjs/commit/4eaf48b6b9cfe767f93e7a0da9114578df3c7def))
- fix(build): admit app.theme animations in the guest build of an AOT application (#738) ([2c9fcf30](https://github.com/pocket-nexus/pocketjs/commit/2c9fcf3096ada195e71bfe43da87fe29c38567e2))
- fix(cli): name the command that builds a missing layout oracle (#747) ([4715bc88](https://github.com/pocket-nexus/pocketjs/commit/4715bc88843a4d06539aa00449fb3f82a96fd381))
- fix(runtime): flush disjoint, row-ordered damage rectangles (#758) ([0c25f3bc](https://github.com/pocket-nexus/pocketjs/commit/0c25f3bcbf27f4091552721543dff926afafaf27))
- fix(site): move the framework arena from the homepage to AX333 (#789) ([384dfc24](https://github.com/pocket-nexus/pocketjs/commit/384dfc245c512c15f52d1ab9d8f0b9e1aca2702d))
- fix(microts): resolve model division typing, Rust lints, and AOT model resolution (#807) ([84652261](https://github.com/pocket-nexus/pocketjs/commit/8465226141961daf0d9764a45f2c445a7bc972a9))
- fix(hpm): migrate HPM VG-Lite renderer to portable TEX_FORMAT codes (#810) ([20bfb505](https://github.com/pocket-nexus/pocketjs/commit/20bfb50563719974b40875dfd30f8d92a5666cb8))
- fix(input): release hits and focus when overlays close (#815) ([80ab166f](https://github.com/pocket-nexus/pocketjs/commit/80ab166ff794b658015cf409613937c492c24b98))

### Other changes

- chore(site)!: remove Pocket Pi from the repository (#740) ([fe30ef58](https://github.com/pocket-nexus/pocketjs/commit/fe30ef5881e67fbf80dcb85aa8a8de6200e870a5))
- perf(esp-idf): exchange rgb565 bytes per word, in flushed rows only (#759) ([4993a264](https://github.com/pocket-nexus/pocketjs/commit/4993a264d849fd290bec96623dfd47f6668406ed))
- perf(render): keep the damage snapshot of an unchanged draw list (#760) ([c952c6a7](https://github.com/pocket-nexus/pocketjs/commit/c952c6a7af31eda1b24325e72eeda0f4add61784))
- perf(raster): draw DrawList operations as row spans (#761) ([418e902b](https://github.com/pocket-nexus/pocketjs/commit/418e902b21d0926ed951a85b9aa232c64ff0b11b))
- docs(esp-idf): add M5Stack firmware reference section (#762) ([a4819814](https://github.com/pocket-nexus/pocketjs/commit/a48198148531ea0361659e9cbac64cfdd687b4a8))
- perf(raster): replay a covered damage rectangle from its last opaque cover (#766) ([8536bff8](https://github.com/pocket-nexus/pocketjs/commit/8536bff85f9e574e7f5404ca2e62f5b388c995aa))
- perf(microts): keep keyed rows in place while their keys keep their sequence (#767) ([cb8f7e67](https://github.com/pocket-nexus/pocketjs/commit/cb8f7e676ddf8fd24bd572c17e1309aace16d0f9))
- perf(core): draw recurring large corner radii from a baked disc (#768) ([484a3100](https://github.com/pocket-nexus/pocketjs/commit/484a310010dedb9e1daf211f0fda20cf4029a65a))
- perf(esp-idf): copy unscaled rgb565 pictures two pixels to a word (#771) ([60feadb8](https://github.com/pocket-nexus/pocketjs/commit/60feadb82ce078cda4c60b048784645f005ec77e))
- docs(readme): show the screens and the apps built on PocketJS, link pocketjs.dev (#783) ([e0bccccd](https://github.com/pocket-nexus/pocketjs/commit/e0bccccd52a91d2b80d5295fbd98bfff9b5aeec1))
- docs(readme): name the site link pocketjs.dev (#785) ([8f6e3b84](https://github.com/pocket-nexus/pocketjs/commit/8f6e3b843bf42503b35d79b92c596529d81e3738))
- refactor(compiler)!: separate the guest compiler from MicroTS (#784) ([2bfc92d4](https://github.com/pocket-nexus/pocketjs/commit/2bfc92d4e7ffcd1a2aaa60134fabe59e623f4f33))
- perf(framework): keep less memory per node and frame in guests (#788) ([d3bc7566](https://github.com/pocket-nexus/pocketjs/commit/d3bc756658237a93784e0e65da80d86d72590b15))
- perf(framework): keep 600 frames of motion without a debugger (#792) ([a8cf9350](https://github.com/pocket-nexus/pocketjs/commit/a8cf9350c47e489d1be7e5b64375f2d9432491a9))
- perf(microts): generate each view block once (#793) ([11736f83](https://github.com/pocket-nexus/pocketjs/commit/11736f83e4842636a4e40dd7ab064f5e0851a2fa))
- perf(microts): generate one block per fixed piece of a view (#794) ([96665842](https://github.com/pocket-nexus/pocketjs/commit/966658420c8977eb6457d992ae844af45ddea84f))
- refactor(gfx): rename devices directory to gfx (#796) ([200083fd](https://github.com/pocket-nexus/pocketjs/commit/200083fd3e4ccf8c3fa864b61234dcf7b87816c4))
- perf(linux-drm): enable partial refresh and persistent dumb-buffer mmap (#801) ([ad593a9b](https://github.com/pocket-nexus/pocketjs/commit/ad593a9b6f50302f91f06d392863c7d616cd4f2c))
- docs(gfx): rewrite gfx README and return Pocket3D to MIT license (#809) ([b6f6cfde](https://github.com/pocket-nexus/pocketjs/commit/b6f6cfde1b611c4c29c21929eb1c73dbbc4682a2))
- refactor(spec): replace PSP PSM texture codes with portable TEX_FORMAT (#808) ([be73f1ad](https://github.com/pocket-nexus/pocketjs/commit/be73f1ad8616421571715e0f96f5c4bc9be5d32d))
- perf(framework): allocate less at boot and per frame in guests (#824) ([a85816d4](https://github.com/pocket-nexus/pocketjs/commit/a85816d48ab1f42ba9c80c2f4acda8293b826e90))
- perf(raster): accelerate single-core software rasterizer and damage diff (#823) ([e321dfab](https://github.com/pocket-nexus/pocketjs/commit/e321dfabd769f3067f825665c78041a0461d32f5))

## 0.17.0 — November 20, 2026

**PocketJS is UI infrastructure only: the app contract, the `.pocket` container, Pocket Link and app switching live in Pocket Shell.**

This release removes what belongs to a concrete Runtime. An application is
built from the `app` section of its `pocket.host.config.ts` into a
one-application bundle (`.pkb`), and each program runs one application. A
product builds its own container, catalog and device programs on the published
library crates and tools; [Pocket Shell](https://github.com/pocket-nexus/pocket-shell)
is that product for Pocket Applets. The Rust SDK crates are published at 0.17.0
alongside the framework and CLI.

### Breaking changes

- `pocket.app.json` is gone. An application's build inputs are the `app`
  section of `pocket.host.config.ts`; `@pocketjs/framework/plan` replaces
  `@pocketjs/framework/manifest`, and `pocket compile --manifest` is refused.
- The `.pocket` container is replaced by a one-application bundle (`.pkb`).
  `--bundle` replaces `--pocket`, generic runtimes read `app.pkb`, and
  `pocket-package` reads bundles (`Bundle::parse`, `admit_bundle`). A host
  with its own container states its sections through the package source.
- Pocket Link, the applet modules (`@pocketjs/framework/applet`, `/link`,
  `/camera`), the 3DS product host and companion media playback
  (`@pocketjs/framework/media`, `media.playback`) moved to pocket-shell.
  Pocket Companion moved to Pocket Hub.
- PSP, PS Vita and Nokia E7 programs run one application.
  `--launcher-registry`, `--launcher-bundles`, `--catalog-index`,
  `--catalog-blob` and `--navigation` are removed; ops 39 to 41 and 51 stay
  declared for a product host. The PSP frame loop is in the `pocketjs-psp`
  library (`frame::run`), and `buildPspProgram()` and `buildVitaProgram()`
  build a product's own program crate.
- The stock PSP program starts no Pocket Link worker and reads nothing under
  `host0:/pocket-link/`.
- The PS Vita USB development loop moved to
  [pocket-devkit](https://github.com/pocket-nexus/pocket-devkit): `vita:dev`
  and `--no-usb-debug` are removed, and a stock VPK carries no USB driver.
- A host contract defines the capability ids the registry does not know.
  `link.companion`, `link.channel`, `media.playback`, `system.wifi`,
  `system.device`, `system.agent`, `system.extension`, `camera.qr` and
  `camera.photo` left the registry. ESP-IDF package facts read a feature by
  id (`pocket_idf_package_feature`); the feature bits and `slot` are removed.
- Compositor surfaces are removed: `CompositorSurface`, op 44, the `surface`
  node type, DrawList opcode 10, `ui.compositor-surfaces` and package roles
  (`roleCapabilities`). The PocketJS Desktop Host and the Pocket System are
  removed.
- The engine crates are consolidated by contract, and retired hosts and the
  singleton compatibility layer are removed.
- The iOS development app is `PocketJSHost.app`, and `programs/rg-ds-plus`
  runs `/usr/share/pocketjs/app.pkb` by default.

### Features

- feat(package): let a source transfer its storage without a copy (#640) ([24b8fb1a](https://github.com/pocket-nexus/pocketjs/commit/24b8fb1a61785b1a9eed2baffa1d40f84c11c35e))
- feat(package): ship QuickJS bytecode for the engine a host contract names (#641) ([2f99cb92](https://github.com/pocket-nexus/pocketjs/commit/2f99cb92f17cd3c5c20cf883ce8b7158c476849e))
- feat(applet): an applet that declares net.http reads its worker's channels (#652) ([5d5f60b9](https://github.com/pocket-nexus/pocketjs/commit/5d5f60b92b1843fa26e53a391339d11d478c568e))
- feat(worker): add an MQTT 3.1.1 and 5.0 session resource (#655) ([6c397b9f](https://github.com/pocket-nexus/pocketjs/commit/6c397b9f2c3e3b0843a09d0b2a5c80aba75b49c0))
- feat(sifli): add native EPIC rotation and fix clipped blits (#627) ([5a3c1338](https://github.com/pocket-nexus/pocketjs/commit/5a3c13386fde4a1972cbfbeedb019a7ba4dbbdce))
- feat(linux): the RG DS Plus program on main and a worker domain for any Linux program (#660) ([4f6263b5](https://github.com/pocket-nexus/pocketjs/commit/4f6263b506300c620f1a17748a6239ddd9d184e3))
- feat(site): Omarchy Pocket in pocket.nexus's technology (#661) ([e82f8c43](https://github.com/pocket-nexus/pocketjs/commit/e82f8c43b443857456a5bacbd7976100a13425d0))
- feat(worker): a host contract sizes its worker channels and http responses (#662) ([b5aff674](https://github.com/pocket-nexus/pocketjs/commit/b5aff674cad48709411419605cb26d355246cc90))
- feat(site): Pocket Applets in pocket.nexus's technology, and a technology dock (#664) ([08613e11](https://github.com/pocket-nexus/pocketjs/commit/08613e11d747cfbaea8859cfae5354347c126597))
- feat(quickjs): add per-instance console log hook (#667) ([252f8ee2](https://github.com/pocket-nexus/pocketjs/commit/252f8ee2173700998e5690858851c69f746171bb))
- feat(companion): a service's owner setup at /_setup, vendor tools fetched with consent, supervised programs (#669) ([c91df659](https://github.com/pocket-nexus/pocketjs/commit/c91df659764671a398d8d112674e9f54853ba47c))
- feat(3ds): share development keys in ~/.pocketjs/3ds/keys, and pairing adopts the console's key (#675) ([c1af3c22](https://github.com/pocket-nexus/pocketjs/commit/c1af3c22b1bc20025b950cce29715c1c565d2d14))
- feat(wifi): system.wifi on a general operating system: disconnect, the system's settings, every saved connection, and each scanned network's signal and saved mark (#685) ([9b5f34ee](https://github.com/pocket-nexus/pocketjs/commit/9b5f34ee8391f2a78845e05691faf692905ebf4e))
- feat(link)!: Pocket Link 2: specification, TypeScript reference, C client, and the 3DS program on it without the development connection (#678) ([db995a45](https://github.com/pocket-nexus/pocketjs/commit/db995a4517d869b8df256285e44bfd26855f6a6d))
- feat(framework): the live viewport for app code: useViewport and onViewport (#691) ([8ed0602a](https://github.com/pocket-nexus/pocketjs/commit/8ed0602ac9376d36d2702e949162bdfc8827ac80))
- feat(build): --font-mono swaps the face of the font-mono slots (#692) ([41b92ca2](https://github.com/pocket-nexus/pocketjs/commit/41b92ca2b9f4fa2fb1edc5c6880d96687b5fccc4))
- feat(embassy): add no_std Embassy display and pacing adapters (#688) ([59502461](https://github.com/pocket-nexus/pocketjs/commit/59502461b8e8ac637a4ae3780b330e333c27d0a5))
- feat(link): runtime.remove, Hub's request to delete an installed applet (#695) ([c24603c2](https://github.com/pocket-nexus/pocketjs/commit/c24603c20b55f9308ae15055517554c106701cb7))
- feat(link): pair a device by a code it shows (#696) ([89e10438](https://github.com/pocket-nexus/pocketjs/commit/89e1043830434e07926e520d129c4fe0fccdcd48))
- feat(runtime): a package source can state where its program's sections lie (#700) ([5bf4840d](https://github.com/pocket-nexus/pocketjs/commit/5bf4840d3a9c8bc95e7dbec76f2750dca869c3ba))
- feat(framework): publish what a product's system layer and guest packages build on (#702) ([df8b17d6](https://github.com/pocket-nexus/pocketjs/commit/df8b17d6717cf337f7f012506d51102855fc4eae))

### Fixes

- fix(companion): the Mac app speaks of the Tab5 as well as the 3DS (#658) ([84a763e0](https://github.com/pocket-nexus/pocketjs/commit/84a763e0ac874b6c3c1849c65a909b28932435fc))
- fix(companion): a service reply's net.head carries no body (#665) ([9c33b264](https://github.com/pocket-nexus/pocketjs/commit/9c33b264b0d5db97ded3dcc2a0f80e2858a8cc62))
- fix(guest-rquickjs): collect before the heap limit when the live heap is above half of it (#671) ([343c354a](https://github.com/pocket-nexus/pocketjs/commit/343c354a245440c56cfbc9263af1c7245cc3a79a))
- fix(guest-rquickjs): keep the collection threshold below the limit after a turn that throws, and in pocket-mod's realm; the owner setup's wire types as a contract (#673) ([2da29c19](https://github.com/pocket-nexus/pocketjs/commit/2da29c19d23e0231b193a3da9c8d497d43abf81d))
- fix(3ds): pair a card that has never run the program, and replace a key file the console would refuse (#676) ([c6f29771](https://github.com/pocket-nexus/pocketjs/commit/c6f297718814c0ed736e38384abf41644f28c2c5))
- fix(vita): set the vita2d clip only when it changes (#683) ([201af70c](https://github.com/pocket-nexus/pocketjs/commit/201af70c9d0c44e3e26138aa2e73f2b8c218b83e))
- fix(vita): a runtime that started without app.pocket accepts a push, and the status reports frame timing (#684) ([fddc5f38](https://github.com/pocket-nexus/pocketjs/commit/fddc5f38696bfc835ec75f6a4d151d5dcf97783e))
- fix(link): the reference device reads a frame that comes in the read of ready, and a channel's stream writers wake when its queue has room (#689) ([64d1160f](https://github.com/pocket-nexus/pocketjs/commit/64d1160f4136dfed6c4faa1e682b6722fe5bddfa))
- fix(3ds): a new slot's folders, and a first boot's compile, run off the main loop with the link pumped (#690) ([48ca98b4](https://github.com/pocket-nexus/pocketjs/commit/48ca98b4fca2473a51000bc6b2ea5f347d076c74))
- fix(esp-idf): a display whose scaler filters flushes one pixel around each change (#698) ([806ac202](https://github.com/pocket-nexus/pocketjs/commit/806ac202141ece274f47c938c2899ffe8d30921d))
- fix(psp): read the generic runtime's XMB metadata from where the build looks (#709) ([a8f2bcdd](https://github.com/pocket-nexus/pocketjs/commit/a8f2bcdd9b8e3e88b7a2acfb800185617b1d8765))
- fix(core): stamp a texture's last draw without an atomic (#715) ([edf7e231](https://github.com/pocket-nexus/pocketjs/commit/edf7e2310a6e404728e14252b5d51316e8b7358e))

### Other changes

- chore(ci): remove redundant release validation workflow (#651) ([1be5f921](https://github.com/pocket-nexus/pocketjs/commit/1be5f9211e9da5c7e2aba685e5918663144f2928))
- perf(core): read baked font atlases from the package in place (#642) ([982ba73b](https://github.com/pocket-nexus/pocketjs/commit/982ba73b3e1600df5557ba4be3a02b19b61b87c8))
- perf(core): decode package textures when drawn and bound them (#643) ([c00e36fb](https://github.com/pocket-nexus/pocketjs/commit/c00e36fbc4c956ed205057752f04aa628ca9a6fb))
- perf(test): reuse native build outputs across the JavaScript suite (#654) ([a90b3cb4](https://github.com/pocket-nexus/pocketjs/commit/a90b3cb4aa4b514eeb56b96a7f5ebb92d56fa968))
- perf(test): cache the generated AOT crates' cargo target in CI (#656) ([8e9afa02](https://github.com/pocket-nexus/pocketjs/commit/8e9afa02e1d465ed8fa74bf097b1b9f16806c6f7))
- ci: run the suite once per pull request instead of twenty fragments (#657) ([f860d6bf](https://github.com/pocket-nexus/pocketjs/commit/f860d6bf31a351a2eaf31b80b1fa2ff541758d74))
- refactor(runtime)!: remove retired hosts and singleton compatibility (#659) ([58442dc3](https://github.com/pocket-nexus/pocketjs/commit/58442dc3e31b2c89b40c75ecde5aca47559ff9c7))
- docs: Pocket Shell, the applets repository, the Tab5 and Pocket Companion as they are now (#663) ([be9e6b53](https://github.com/pocket-nexus/pocketjs/commit/be9e6b53e07577b4da7e3a27dceb9d40405d9a4d))
- refactor(link)!: move Pocket Companion out to Pocket Hub, keep the Pocket Link reference implementation (#672) ([1d4fabbc](https://github.com/pocket-nexus/pocketjs/commit/1d4fabbc8a4aa0f7b01d871f25f9bc38ae9fe2bc))
- refactor(engine)!: consolidate the engine crates by contract (#674) ([becc0e21](https://github.com/pocket-nexus/pocketjs/commit/becc0e21b678384ec31efa2b4f8d0be3aeefad5f))
- refactor(hosts)!: remove the PocketJS Desktop Host (#677) ([378681b2](https://github.com/pocket-nexus/pocketjs/commit/378681b23615762476348f24752e99cb8fcf300e))
- docs(microts): page navigation and focus, Solid diagnostics, AOT applications in ESP-IDF firmware (#697) ([432ac0d2](https://github.com/pocket-nexus/pocketjs/commit/432ac0d2e828328f3e8272b4e098a3232f7c15fd))
- docs(esp-idf): shorten the filtered scaling notes (#699) ([c53a780c](https://github.com/pocket-nexus/pocketjs/commit/c53a780c9a95c65cd6709b07284ea3b4ad8edb91))
- build(deps): move the workspace to rquickjs 0.14 (#694) ([20727298](https://github.com/pocket-nexus/pocketjs/commit/20727298e299a329da71eac4d0c66290d4f3256d))
- refactor(apps)!: remove the Cover Flow launcher app and its artifact chain (#701) ([1577f452](https://github.com/pocket-nexus/pocketjs/commit/1577f4529ac63552e8dce6a2b4dc519be0e5807c))
- refactor!: remove the Runtime layer from pocketjs (#704) ([89162fb7](https://github.com/pocket-nexus/pocketjs/commit/89162fb71f718af37e0e39b3ddba2d5ee0e050f9))
- refactor!: build each application from the app section of its host config (#705) ([8b6adcb3](https://github.com/pocket-nexus/pocketjs/commit/8b6adcb3ac3635e16502aaafe05d8930f8cb38b5))
- refactor(package)!: replace the .pocket container with a one-application bundle (#706) ([8498e66f](https://github.com/pocket-nexus/pocketjs/commit/8498e66f2537092cf28fc8812f220a6ef5878c99))
- refactor(vita)!: move the USB development loop out to pocket-devkit (#707) ([4d2a91fb](https://github.com/pocket-nexus/pocketjs/commit/4d2a91fb6f15fedd7e76c94ad3da1c80173e1d39))
- refactor(programs)!: run one application per PSP, Vita and Nokia E7 program (#708) ([e95942c3](https://github.com/pocket-nexus/pocketjs/commit/e95942c339d748773c4e7ad103b8b67075320062))
- refactor(psp)!: move the Pocket Link carrier and companion media playback out (#710) ([3730d94d](https://github.com/pocket-nexus/pocketjs/commit/3730d94dd24abf40dd685c0a8340d5a03cae3233))
- docs!: remove product wording, a product switcher design and names that belong to other repositories (#711) ([c7c093f7](https://github.com/pocket-nexus/pocketjs/commit/c7c093f76440cebf50e24bd1fc8b70c08053702f))
- refactor(contracts)!: let a host contract define its own capability ids (#712) ([463d0482](https://github.com/pocket-nexus/pocketjs/commit/463d04821240add53bca3559135089a404fb49aa))
- refactor(contracts)!: remove compositor surfaces, op 44, node type 3, DrawList opcode 10 and package roles (#713) ([f4800cde](https://github.com/pocket-nexus/pocketjs/commit/f4800cde1422c51cc2fe38b36f4234e40146610e))

## 0.16.0 — November 2, 2026

**Pocket Applets share companion services, IO runs in isolated workers, and 2D games run on PSP and web.**

This release separates runtime, driver and program ownership, adds Tab5 and
SF32LB5x platform support, and publishes the Rust SDK crates at 0.16.0 alongside
the framework and CLI.

### Breaking changes

- IO workers replace the previous worker API; worker facts settle as Promises
  and no longer use turn time limits.
- The db module and Rust data crates are removed.

### Features

- feat(microts): show the home page counter in Solid and Vue (#602) ([66caf4e5](https://github.com/pocket-nexus/pocketjs/commit/66caf4e51ca80ecfd8fd8395eb8643f243034686))
- feat: companion services, Pocket Applets, camera.photo and data.fs on the 3DS, single-screen mode (#598) ([cf77d805](https://github.com/pocket-nexus/pocketjs/commit/cf77d805b66c3b26c51337be6333c82f25e5b5a4))
- feat(3ds): app switches run under a host-drawn transition, boot from cached bytecode, and SELECT answers inside long frames (#605) ([e27bff3e](https://github.com/pocket-nexus/pocketjs/commit/e27bff3e96df3c7b3c8263a34f2362b964df04fb))
- feat(video-outro): the Pocket3D card says "every device" and takes 3d.pocket.nexus's ground (#614) ([5216f618](https://github.com/pocket-nexus/pocketjs/commit/5216f61822173e4bb3f60f5dbd0d3c8f48c67a25))
- feat(esp-idf): Tab5 platform support from #616 without the board program (#617) ([c5012186](https://github.com/pocket-nexus/pocketjs/commit/c501218675c52f9d57853431359f7b66c3a675e8))
- feat(sifli): SF32LB5x platform with an EPIC renderer on the driver contracts (#338) ([78be9468](https://github.com/pocket-nexus/pocketjs/commit/78be94682060bc54dbf01c867a0bcc7d72f7f233))
- feat(psp): net, link and media over the PSPLINK share, answered by a companion's USB carrier (#609) ([33bf39dd](https://github.com/pocket-nexus/pocketjs/commit/33bf39ddcd5fe75f5ee86153d47b023301683125))
- feat(companion): Pocket Companion sets up Pocket Shell, its applets and their services in its own window, and ships signed with the applets in it (#613) ([0e8eedb1](https://github.com/pocket-nexus/pocketjs/commit/0e8eedb120ebdf6effab59386fa6a4e7e84c2af3))
- feat(cardputer-zero): Pocket Companion's own screen on the CardputerZero, in PocketJS (#615) ([74d36956](https://github.com/pocket-nexus/pocketjs/commit/74d369561e85af3a9cbb5d0c7391b299f9f78c49))
- feat(applet): the full-screen presentation, one program for the touch surface and the PSP screen (#610) ([c59315d2](https://github.com/pocket-nexus/pocketjs/commit/c59315d274e8fee78cb9e7ccf1add6b6a27e6c76))
- feat(worker)!: add isolated IO workers and migrate 3ds HTTP ([9a746094](https://github.com/pocket-nexus/pocketjs/commit/9a7460946a666b16db7c387c931a857973d54679))
- feat(worker)!: settle facts as Promises and drop the turn time limits ([66e39a0f](https://github.com/pocket-nexus/pocketjs/commit/66e39a0fbece6e545a4f4772b11d6c452477e32f))
- feat(cardputer-zero): run the companion screen's control API calls in a worker (#625) ([f542a63b](https://github.com/pocket-nexus/pocketjs/commit/f542a63b4706ef867f407250284d6ece2f0468ea))
- feat(package): admit packages by host facts and host contracts (#631) ([4b639284](https://github.com/pocket-nexus/pocketjs/commit/4b6392843ee8cc2eaf198a3f00e7096c3ec7bb6b))
- feat(gles): let a host that swaps right after the renderer skip glFinish (#634) ([6ca9f914](https://github.com/pocket-nexus/pocketjs/commit/6ca9f914f6aa0f0c66bcc1a3f0e15c3d22127746))
- feat(3ds): let a program link a product extension (#637) ([0fb7adfa](https://github.com/pocket-nexus/pocketjs/commit/0fb7adfabb3723a1b20760b1cab1503a0a6ec670))
- feat(contracts): add system.device, audio.capture and the Tab5 worker fixes (#635) ([daad0585](https://github.com/pocket-nexus/pocketjs/commit/daad0585fbfc8121895824ec0b4f762cce06131e))
- feat(worker): add an I2C receive step without a register phase (#639) ([38eb2df6](https://github.com/pocket-nexus/pocketjs/commit/38eb2df6ec7bbddbc68a5669ce71dbef2516be19))
- feat(game2d): a 2D game layer and on-demand content packs for PSP and web (#644) ([9f49a7a6](https://github.com/pocket-nexus/pocketjs/commit/9f49a7a606c27fa1fee7279531402e48e6908068))
- feat(release): prepare release PRs and publish on merge (#647) ([d802fca0](https://github.com/pocket-nexus/pocketjs/commit/d802fca08d4ecbd07a92236419aa7179e2b48a2c))

### Fixes

- fix(framework): keep the Vue Vapor Portal host hit-transparent (#612) ([a9f186e2](https://github.com/pocket-nexus/pocketjs/commit/a9f186e2aa385fb353b05a12c1c8c592b76bec80))
- fix(present): drop motion bounds decoded under older resources (#620) ([f0eac1be](https://github.com/pocket-nexus/pocketjs/commit/f0eac1bea132ee78d2116f88c720dd393fc53a61))
- fix(launcher): expand app.theme references when packing launcher packages (#621) ([e6770376](https://github.com/pocket-nexus/pocketjs/commit/e6770376626a4de5c93eaa6fb048e7e9ffb81f9f))
- fix(ci): avoid recursive Rust and LLVM downloads (#628) ([99924de4](https://github.com/pocket-nexus/pocketjs/commit/99924de47c62fa36f526a8791055d91cbbdb3836))

### Other changes

- refactor(architecture): separate runtime drivers and program ownership (#603) ([1c248fb1](https://github.com/pocket-nexus/pocketjs/commit/1c248fb18f976e91a313f11e0dbb35273c9e48dd))
- perf: UTF-8 decoding through built-ins, and 3DS font atlases as LA8 written in one pass (#606) ([1894be8e](https://github.com/pocket-nexus/pocketjs/commit/1894be8efaac00440202a50fec97eb2bb41628f8))
- chore: remove the db module and the Rust data crates (#622) ([7d4f790f](https://github.com/pocket-nexus/pocketjs/commit/7d4f790f2e0e646bd22624512078219a67e12707))
- chore(examples): remove worker-http demo (#630) ([8bc05257](https://github.com/pocket-nexus/pocketjs/commit/8bc0525776efe779ef9592e0b91574cfbc91f60b))
- docs(site): a page that says what a Pocket Applet is (#638) ([84590132](https://github.com/pocket-nexus/pocketjs/commit/84590132dfc823ba132d82e49d6bb31fdb1e2b9f))
- docs(readme): lead with what Pocket Studio shows (#645) ([c997f007](https://github.com/pocket-nexus/pocketjs/commit/c997f007ad62214112282caef57b56ff657ed3bd))
- docs(crates): prepare Rust SDK packages for publication (#646) ([2e4c357b](https://github.com/pocket-nexus/pocketjs/commit/2e4c357bbed1ad03a058d6b02ee48de5fd947a11))

## 0.15.0 — October 20, 2026

**One runtime per console runs any game's .pocket, and `pocket` installs the toolchains and selects the target it builds for.**
The PSP, PS Vita, Nintendo 3DS, iPod touch 4 and Android each get a generic
runtime built once, and a TypeScript repack writes a game's console package
from it. The CLI runs on Bun, creates standalone projects and resolves
targets from one catalog. MicroTS gains a site and a playground, and the
Nintendo 3DS gains the Pocket Link to a Mac.

- **A generic runtime per console, and repacks in TypeScript.**
  `bun tools/runtime.ts <target>` builds a runtime with no game in it;
  `bun tools/repack.ts --target <target>` turns it and a game's `.pocket`
  into a `.3dsx`, a PSP Memory Stick zip, a `.vpk`, an `.ipa` or an APK. At
  boot each runtime reads `app.pocket`, checks its footer hash, its variant
  and its host ABI, and takes the surfaces and raster density from the plan.
  The `.3dsx` and PARAM.SFO writers are byte-identical to `3dsxtool` and
  `vita-mksfoex` for the same inputs. The Android repack rewrites the binary
  manifest and resource table, aligns as `zipalign -p 4` does and signs v1 +
  v2 with Web Crypto, with no SDK tool. `tools/repack/index.ts` gives Pocket
  Studio's Worker one row per target.
- **`pocket` selects targets from one catalog.** `tools/targets/index.ts`
  lists the eighteen targets by the names commands use. A verb acts on the
  first of `+<id>`, `--target` or `--host-profile`, `POCKET_TARGET`, a
  directory override, the first of `targets` in `pocket.config.ts`, and the
  user default, and prints the target and its source. `pocket build --all`
  builds every project target.
- **`pocket target add|list|remove` installs the pinned toolchains.** Pins
  live in `tools/targets/<id>.toolchain.json`; each component is checked
  against its SHA-256 and stored under its digest, so equal pins share one
  entry. `pocket doctor` checks the framework's pins instead of the CLI's.
- **Breaking: the CLI runs on Bun.** `@pocketjs/cli` declares
  `#!/usr/bin/env bun` and `engines.bun`; under Node it prints the install
  hint and exits. `pocket create` writes a standalone project outside a
  checkout, with `--framework solid|vue-vapor|octane`, and derives the
  manifest of an ESP-IDF project from its host contract.
- **Builds write nothing under the framework directory.** The style module is
  served from memory and copied to `<outdir>/<output>.styles.ts`; the
  transform cache moves to `transforms/` under the PocketJS cache root. A
  read-only `node_modules` and concurrent builds work.
- **The guest runtime's dependencies are exact versions.** `solid-js`,
  `@solid-primitives/keyed`, the Babel presets, `opentype.js` and
  `babel-plugin-jsx-dom-expressions` are pinned to the versions the goldens
  use, and the build checks the application's installed copy.
- **Layout regions and build-time rects.** `contain-strict` (prop 33) makes a
  definite-size node its own solver root, so a change reconciles and solves
  only its region. `layout-baked` asserts every rect in a subtree is a
  build-time constant; MicroTS solves it once in the `no_std` core and emits
  the rects into the mount code. Readback rounds with Taffy's `round_layout`
  on unrounded origins, so a region yields the bits the full tree would.
- **The compiler reports class literals it drops.** Each JSX `class` literal
  with unsupported tokens is reported with file, line and column; it is an
  error under `--strict-classes`. The simulator boots any built bundle.
- **The Nintendo 3DS links to a Mac.** `@pocketjs/framework/link` and Pocket
  Companion on the Mac carry net requests and the Mac's clock
  (`companionNow()`), beside the Wi-Fi and QR camera modules. Pocket Home and
  a Hacker News app run on it, and their lists scroll at 58 to 61 fps on an
  Old 3DS through fixed row slots in `contain-strict` regions.
- **Pocket3D games ship as content-addressed packs and play in one browser
  player.** A game's packs are pieces named by their bytes under one
  manifest for every device, and a 3DS fetches the pieces it lacks over the
  LAN. The browser player shows each handheld in its shell, speaks English
  and Japanese, keeps the interface's alpha over the scene, and offers
  Download and Remix in a dock a host may draw. Every Pocket3D game shows
  the Pocket3D icon in each console's launcher. See
  [Introducing Pocket3D](/blog/introducing-pocket3d/).
- **MicroTS has a site and a playground, and drives two more devices.**
  [microts.pocket.nexus](https://microts.pocket.nexus/) carries its docs and a browser playground drawn as the
  real devices. The GBA sprite presenter is generated from the layout and
  paint plan. MicroTS Hero runs as a Rockbox plugin on the iPod nano 2G.
- **Breaking: the iPod nano music player is removed** (`apps/ipod-nano`, the
  Pocket Stage `audio-playlist@1` service and its tracks); the iPod package
  runs Hero.
- **Android builds one APK for any plan**, with a Redmi 1S profile
  (360x640 at density 2) carrying armeabi-v7a and arm64-v8a, and a release
  build.
- **The browser realm draws glyphs at runtime.** `text.glyphs.runtime` draws
  codepoints no atlas holds with the browser and adds them to the atlases.
- **Device fixes.** The PSP's GE display list gets cache lines of its own; a
  shared line's write-back had replaced the first commands of the first list
  and drawn 16-bit pixels into the 32-bit display. The PS Vita keeps a font
  atlas as one byte a texel, 1 MiB instead of 4 MiB for the 36 px page.

## 0.14.0 — October 5, 2026

**Pocket3D gets a homepage, a title card and its own license, and the PS Vita and Nintendo 3DS replace native builds over their development connections.**
The repository now names three technologies: PocketJS, Pocket3D and MicroTS.
The core steps 2D physics, builds without `std` on every target and keeps its
layout tree across structural updates. Pocket Nexus runs on the Old 3DS, the
iPod touch 4 and the Nokia E7.

- **Pocket3D has a homepage and entry points in the repository.**
  [3d.pocket.nexus](https://3d.pocket.nexus) presents it with frames captured
  on consoles. `pocket3d/README.md` states its design and maps its code
  (`devices/`, `engine/pocket3d/`, `site/pocket3d/`); `microts/README.md` does
  the same for MicroTS, and the README gains an "In this repository" table.
- **A Pocket3D game shows a title card at launch.** `pocket3d-title` draws the
  mark and the name into a console's frame buffer **before the game starts
  its renderer**, for 144 ticks at 60 Hz, with no GPU: `vita::play()` on the
  PS Vita, `play(surface, present)` on the PSP, `pocket3d_title_play()` in a C
  header on the Nintendo 3DS and `playTitle()` in a browser. The three
  drawers produce the same frames; the crate's tests record their hashes and
  the C header and the browser module are held to them.
- **Breaking: Pocket3D moves from the MIT License to the Pocket3D License
  1.0.** `pocket3d/`, `devices/` and `engine/pocket3d/` keep the MIT License's
  grant and add one condition: a distributed product that draws 3D scenes
  with Pocket3D shows the title card each time it starts. The PocketJS hosts,
  and software that reaches Pocket3D only through them to draw PocketJS
  interfaces, are exempt. A separate written license waives the condition
  (support@pocket.nexus). PocketJS and MicroTS stay MIT; the npm package's
  license is now `(MIT AND LicenseRef-Pocket3D-1.0)` and ships
  `pocket3d/LICENSE`. Copies published before this release stay MIT.
- **Breaking: the handheld device kernels are shared, and BSP code moved to
  OpenStrike.** `devices/vita/pocket-vita-gxm`, `devices/psp/pocket-psp-ge`
  and `devices/3ds/pocket-3ds-pica` hold GPU memory, patching and texture
  storage for every caller. `pocket3d::bsp`, `pocket3d::collide` and
  `WorldModel::from_bsp` left this repository; OpenStrike owns them. The GXM
  kernel gains float and normalized data targets and aligns owned GXP storage
  on the ARM ABI.
- **PS Vita development runs in Pocket Devkit.** The Devkit app waits for a
  build over USB: `vita:dev push` replaces its JS/PAK guest and
  `vita:dev native` runs another project's native build from the inactive
  slot. Native apps publish renderer telemetry under `engine` in each status
  receipt, and the USB host closes descriptors idle for 30 s, which ends the
  "filedescriptor out of range" stop after about 40 minutes.
- **The Nintendo 3DS installs and starts `.3dsx` files over the dev
  connection.** The Runtime stages an upload, checks its length, CRC-32 and
  3DSX magic, keeps the replaced file as `native-previous.3dsx` and hands the
  new one to `hb:ldr`.
- **`ui.physics` steps 2D jelly bodies inside `Ui::tick`.** Ops 52..56 run a
  fixed-step simulation and write each body's pose into its views as
  paint-only props; a `skewX` transform prop joins rotate and scale. The wasm
  core, the 3DS host, the iPod touch 4 host and the Nokia E7 host bind it.
- **The core builds without `std` on hosts and devices, and keeps its layout
  tree.** Layout rounding at half boundaries no longer differs by one pixel
  between a host test and a device. Inserting, removing or reordering nodes
  reconciles a retained Taffy tree: unchanged nodes keep their handles,
  styles and text measurements.
- **Pocket Nexus fits the Old 3DS frame budget and runs on two more
  devices.** On an Old 3DS it went from 34.6 ms a frame to 16.7 to 17.0 ms.
  It ships as a standalone iPod touch 4 app and installs on the Nokia E7
  beside Pocket Clear. The iPod touch 4 host runs native games with a depth
  buffer and bundled assets.
- **MicroTS admits imperative code in compiled models.** State modules,
  assignable places with in-place array operations, `while`, `do`-`while`,
  `break`, `continue`, general `for` loops, numeric conversions, float math
  and static constant arrays compile to Rust; element reads of stored arrays
  index them in place.
- **Device sessions take leases.** Tools that drive a console take a named
  lease, so two sessions do not drive one device, and validation evidence is
  bound to the build that produced it.
- **Breaking: every `pocket-stack` identifier is `pocket-nexus`.** App ids
  are `dev.pocket-nexus.*`, the Android package and its JNI symbols follow,
  and the toolchain cache is `~/.cache/pocket-nexus`. The canonical origin is
  pocketjs.pocket.nexus; pocketjs.dev keeps working.
- **DevTools and touch fixes.** Replay input survives a pause, the touch
  recorder compacts its history and releases empty pages, retired console
  bridges detach on init, guest trace retention is off by default, and
  native touch captures are released before new contacts are assigned.
- **Sites.** [pocket.nexus](https://pocket.nexus) is the Pocket Nexus
  homepage, and the PocketJS site takes the candy arcade style.

## 0.13.0 — September 26, 2026

**MicroTS compiles Solid and Vue TypeScript apps to native Rust, and the PS Vita gains a wired development runtime.**
MicroTS turns an admitted TypeScript view and model into a `no_std` Rust
application that runs without a guest engine, down to a Game Boy Advance
cartridge. The PS Vita reloads JavaScript and native code over USB. Nokia E7
rendering reaches 60 fps in Pocket Shell, and Pocket3D and the PSP arena
carry larger worlds.

- **MicroTS compiles Solid TSX and Vue SFC views, plus a TypeScript model, to
  Rust.** With `app.aot: true` and `app.model: "compiled"`, state seeds,
  methods, memos, effects and async tasks are generated from the TypeScript
  implementation; the default `"rust"` mode keeps an application-provided
  Rust model behind the same generated trait. Solid and Vue share typed View
  IR format 1; Model IR format 1 records model bodies, dependencies, schedules
  and coroutine states. Admission errors report source locations and there is
  no fallback to another implementation. The package exports new
  `solid/std`, `vue-vapor/std`, `solid/reactive`, `vue-vapor/reactive`,
  `model/tasks`, `model/animation` and `net/model` entries. See the
  [MicroTS guide](/docs/microts/).
- **MicroTS reaches motion sensors and targets without atomic CAS.** A native
  motion driver publishes one fused `MotionState` per estimate at gravity,
  inertial or geomagnetic level; `<MotionHandler>` in Solid and `@update` in
  Vue receive it, and board admission rejects a board below the level a value
  requires. On targets such as ARMv4T, MicroTS and heapless select
  `portable-atomic`. `bun tools/build/gba/build.ts` builds a 656,316-byte Hero ROM
  that boots in mGBA with a 60,268-byte peak heap.
- **The shared Hero runs one view and model in JavaScript guests and
  generated Rust.** The standalone `hero-vue-sfc` and `hero-vue-vapor` apps
  are removed; Vue Vapor and Octane variants remain inside `apps/hero`, and
  the npm package ships the Solid Hero sources.
- **PS Vita builds include a wired development runtime.** L + R + SELECT
  opens a native menu; `bun run vita:dev` reloads JS and resources over USB,
  replaces the native SELF through A/B slots with checksum readback, and
  captures the 960 × 544 GXM framebuffer. A failed reload restores the previous
  bundle in a fresh realm. `--no-usb-debug` omits the USB driver. See
  [docs/VITA-USB.md](https://github.com/pocket-nexus/pocketjs/blob/v0.13.0/docs/VITA-USB.md).
- **Nokia E7 rendering reaches 60 fps in Pocket Shell.** QuickJS builds at
  `-O2` and the Rust core at `opt-level=3`, both with VFPv2. The GLES backend
  drops per-frame error queries, merges adjacent draws, shares glyph coverage
  pages between full-size and scaled text, and bounds border masks and text
  placement caches. The portrait switcher went from 31.70 to 60.31 fps.
  Installed apps stay resident behind a shared return gesture and release
  their EGL resources while in the background.
- **Pocket3D and the PSP carry larger worlds.** BSP maps build spatial draw
  groups once per map, cache PVS membership, cull cooked faces and collision
  hulls, and submit bounded triangle strips; a 28,243-triangle map holds
  59.9 fps on a physical PSP. `arena::alloc_permanent` reserves process-lifetime
  buffers without power-of-two rounding, and the PSP host exposes QuickJS
  allocator counters and an arena free-space snapshot.
- **ESP-IDF sets the guest heap limit through Kconfig.**
  `CONFIG_POCKETJS_GUEST_HEAP_LIMIT` defaults to 4 MiB; an explicit
  `config.heap_limit` takes precedence.
- **Breaking:** the BlackBerry Classic Android Runtime host and the
  `blackberry-android` script are removed; the native QNX host remains. The
  early `vapor/` compiler experiment moved to a standalone repository, taking
  its `vapor:*` scripts with it.
- Tape assertions reject malformed, partial and repeated entries, and the
  suite covers previously omitted tests. The iPod touch 4 installer rejects
  failed digest checks. The site is also served at
  [pocket.nexus](https://pocket.nexus).

## 0.12.0 — September 17, 2026

**Whole-text CJK loading, background resources, and device-aware presentations.**
PSPMAN's Japanese text feedback helped shape this release's CJK work.
PocketJS can keep common characters in memory, load uncommon characters in
the background, and show an animated skeleton until an entire text is ready.
Dynamic content such as song titles and book chapters can appear together,
without characters arriving a few at a time.

- **Prepared text reserves every required glyph before loading begins.**
  `openFontArchive` configures common-character residency and memory limits;
  `prepareText` returns a resource for the complete text. Live resources pin
  their glyphs, including while offscreen, and overlapping texts share cells.
  Solid's `Text` consumes the resource through the existing resource boundary
  with loading and error fallbacks. A batch that exceeds capacity or contains
  an unavailable glyph reports an error instead of displaying partial text.
- **Font I/O runs through companion or PSP storage workers.** Both providers
  use `io.offload` with bounded requests, retries and session checks. Streamed
  source bitmaps share a 2 MiB native ceiling; closing an archive releases its
  allocations, and failed index-page reads cannot poison later cache hits.
  The Text Lab demonstrates a music list and chapter reader with animated
  skeletons. Regression coverage includes 1,000 runtime song titles, uncommon
  characters, eviction, pinned content and reloads; the PSP build was checked
  on hardware. The implementation is available on PSP and through WASM host
  operations. Other native hosts need the batch operations before enabling it.
- **External fonts are generated assets with an explicit migration path.**
  Font tooling builds PJFA archives from application-supplied font files and
  can derive coverage from text files or Unicode ranges. Full font sources
  and generated archives stay outside Git. Downstream apps using custom
  formats, including PSPMAN's PJPF, must regenerate archives and adopt the
  prepared-text lifecycle. This release supplies that framework path; it does
  not migrate PSPMAN itself. See the
  [dynamic text guide](https://github.com/pocket-nexus/pocketjs/blob/v0.12.0/docs/DYNAMIC_TEXT.md).
- **Shared resources and offload queues separate I/O from frame work.**
  Scoped demand, reactive reads and cache ownership connect visibility to
  resource lifetime. Bounded worker mailboxes carry provider requests and
  results without socket or storage calls on the UI thread. Shared companion
  sessions add reconnect and backpressure for stateful services. A bounded
  Rust prediction module reconciles simulation state without rewinding UI or
  repeating external effects.
- **Applications select presentations from device input and display facts.**
  Manifest presentations can target screen count, touch location and control
  availability. Shared actions express confirm, back and media intents;
  keyboards choose layouts for buttons or touch surfaces. Classic controls
  add shared lists, footers, skeletons and sprite spinners, while the system
  sheet exposes application actions and return-to-launcher behavior.
- **Media and text services cover more application flows.** Native 3DS
  playback uses the shared media provider with audio-clock timing and bounded
  buffering. Media support adds local downloads and timed captions. Clear's
  companion input uses reusable glyph resources, revision-checked candidate
  windows and text layouts that preserve cached characters across edits.
- **Native integrations expand.** ESP-IDF integrations provide
  separate package, guest, UI and renderer components for ESP32-P4 and S3.
  The 3DS runtime isolates application state, returns to the Homebrew Launcher,
  and acquires native sources without PSP dependencies. Legacy iPod touch
  installs use removable user applications.
- **Pocket3D shares geometry across rendering and simulation.** Handheld
  animation uses shared skin bindings and indexed PICA skinning. Collision
  geometry also governs water transport; contact-based locomotion, occluder
  fading and themed PocketJS control overlays extend the shared world.
  The site adds handheld application demos, updated use cases and restored
  mobile documentation navigation.

## 0.11.0 — August 30, 2026

**Two more device families run PocketJS, and a paired Nintendo 3DS takes new guests over Wi-Fi.**
0.11.0 adds the Nintendo 3DS and the BlackBerry Classic to the host set and
a System that supervises several guests behind one browser compositor. Both new device profiles remain private
development targets: each records an exact hardware and firmware tuple, and
neither advertises a production capability from a build alone.

- **The Nintendo 3DS runs a QuickJS guest on both screens.** The split follows
  `hosts/iphone2g` rather than `programs/psp`: citro3d is mostly `static inline`,
  so C owns the GPU while a `no_std` Rust staticlib built for the built-in
  `armv6k-nintendo-3ds` target owns the core and exports the DrawList. The top
  screen is a fixed 400×240 viewport and the touch screen a 320×240 auxiliary
  surface; touch arrives on the auxiliary surface alone. `3ds-dev` is host ABI
  8. The demo splits one classic iPhone Contacts app across the two: a
  10,000-row virtual list, its section index and its scrubber below, and the
  detail card the phone had to push a navigation level to reach above. Goldens
  run the same PICA200 code path under Azahar and match hardware.
- **Pocket Runtime accepts a new guest over Wi-Fi.** `bun run 3ds:dev pair`
  installs a 32-byte key once through ftpd; after that a paired TCP connection
  carries `.pocket` updates and dual-screen RGB8 captures as bounded binary
  frames that never enter QuickJS, and `bun run 3ds:dev dev` bridges the
  existing DevTools protocol to the panel. Updates reuse the Runtime's target
  and ABI admission, immutable package storage, retired-frame acceptance and
  rollback path. `L+R+SELECT` opens a Runtime-owned menu on the bottom screen
  with the device's IP, pairing and connection state, generation and package
  hash. The pairing key authenticates but does not encrypt the LAN connection,
  and the channel updates guests only: a new `.3dsx` or CIA still requires
  deployment and a restart.
- **The BlackBerry Classic runs a native QNX host.**
  `hosts/blackberry-classic-qnx` is a BB10 Core Native host (libscreen, BPS,
  EGL/GLES2) built and packaged as an unsigned development BAR inside the
  digest-pinned BBNDK image and installed on a rooted Classic. It registers
  at 720×720 physical, 360×360 logical at density 2, host ABI 9.
  The earlier Android compatibility host has been removed. First device run
  recorded on an SQC100-4 at 10.3.3.3216; the [port write-up](/blog/blackberry-classic/) walks the QNX
  route onto the square screen.
- **A System supervises several guests behind one compositor.** Pocket System
  resolution, role-scoped compositor surfaces and isolated `AppInstance`
  supervision let the browser System host run one resolved plan.
- **The manifest and the resolved plan carry companion adapters and viewport
  policy.** `app.companions` names the exact `svcOpen` service names an app's
  adapters speak, and the plan carries `companions` and `viewport.policy`, so
  a host derives every boot flag from one artifact instead of re-reading the
  raw manifest and matching on the application's name.
- **The gesture layer is framework-neutral and recognizes pinch.** The
  recognizer machinery and the kinetic scroller move into `gesture-core.ts`
  and `kinetics-core.ts` behind per-framework shims, so the Vue Vapor entry
  runs the same touch pipeline as Solid: contacts latch with their
  host-resolved hit facts, the gesture pump runs before app frame hooks, and
  the tap-to-press recognizer installs at mount. A two-contact pinch
  recognizer measures span on the locked axis and claims both contacts when
  the span change beats `pinchSlop` and the centroid travel. The legacy UIKit
  runtime replaces its single-contact globals with an eight-slot touch table.
  Pocket Clear on the iPod touch 4 is the demo the layer was built against.
- **`via-*` adds a middle gradient stop, and vertical gradients point the
  right way on the 3DS.** The core draws a three-stop gradient as two ordinary
  two-stop boxes, so every backend still sees `GRAD_RECT` and clipping stays
  where it was. `products/3ds/src/gfx.c` copies the spec's `GradDir` ordinals
  into C by hand and had `ToTop` and `ToBottom` swapped, which inverted every
  vertical gradient on the one backend that does not read the generated Rust
  enum. The compiler's path handling is portable on Windows again.
- **The site is one design system across a nine-chapter homepage.** Shared
  tokens, chrome and base stylesheets replace the per-page CSS, the landing
  carries compatibility receipts, and an icon family covers every surface from
  the favicon to the Safari bookmark and the iOS home screen.

## 0.10.1 — August 16, 2026

**Three more physical phones run PocketJS, the earlier C/cartridge compiler reduces its reactive graph, and Pocket3D gains a deterministic systemic world.**
0.10.1 carries the connected-device work completed after 0.10.0 together with
the compiler, renderer and tooling fixes those devices exposed. The new phone
profiles remain private development targets: each one records an exact
hardware and firmware tuple, and none advertises a production capability from
a build or upload alone.

- **Windows CE runs a real Solid guest on the Meizu M8.** One ARM executable
  embeds QuickJS, the app and its assets, and the Rust software renderer; the
  native host copies a 480×720 BGRA framebuffer to the LCD through GDI without
  stretching. The host turns WinCE messages into wide touch coordinates,
  closes cleanly on Home or Escape, registers a build-qualified MiniOneShell
  icon, and deploys over the phone's ActiveSync serial function through PPP
  and RAPI. Status requires advancing guest frames, successful GDI composites
  and matching logical and physical viewports; acceptance additionally
  requires a completed touch and changed application action. The
  [field report](/blog/pocketjs-on-windows-ce/) follows the port from the first
  clipped 320×480 frame to the native, readable result.
- **The sixth-generation iPod touch has a transactional native host.** The
  tested `iPod7,1` on iOS 12.5.8 runs an arm64 UIKit application at a 320×568
  logical viewport and density 2. Each deploy re-identifies the device, opens
  a fresh UDID-scoped USB tunnel, verifies the staged bundle byte by byte, and
  keeps a rollback copy until SpringBoard registration succeeds. Wide touch
  words preserve the bottom of the 568-point surface, while the device receipt
  proves a live process, advancing frames, completed release and `hero_tap`.
- **The iPhone 4S runs the retained UI through OpenGL ES 1.1 at Retina
  density.** The private iOS 6.1.3 host builds an ARMv7 bundle against locally
  derived, hash-pinned linker stubs and requires the physical runtime to report
  a 640×960 GLES1 drawable for its 320×480 logical viewport. Transaction leases,
  staged file hashes, signature checks and rollback keep a failed install from
  replacing the working application; the captured device frame comes from the
  actual Retina renderbuffer.
- **The modern iOS shell's 120 Hz path is complete.** Its NativeScript plugin
  pin moves to `@nativescript/pocketjs` 0.2.1, whose native bridge publishes the
  requested tick rate before guest evaluation. This closes 0.10.0's known
  limitation: a 120 Hz bundle and host now establish the same mount invariant
  instead of refusing the unpublished 0.2.0 bridge.
- **The earlier C/cartridge compiler removes work that static analysis proves unreachable.** A
  sparse conditional constant-propagation pass folds constant ref reads,
  selects decidable branches, and removes their dead dependencies and ROM.
  Frame-local view and bounded-string temporaries now share statically colored
  overlay slots when their generated owners cannot be live together, reducing
  permanent RAM and stack pressure on the NES and Game Boy. Linux parity runs
  can supply `MGBA_PREFIX` and `CC65_LIB` without changing the macOS defaults.
- **`pocket3d-world` is a renderer-independent fixed-step simulation.** Stable
  entity IDs, seeded randomness and ordered phases cover sphere and capsule
  bodies, attachments, structural damage, retained water, heat, fuel and
  combustion. Inputs, initial state and configuration replay to a stable state
  hash; shared collision and reaction laws are tested as general invariants,
  while concrete material recipes remain application-owned. Pocket3D model
  sockets and the optional stylized scene path present that state without
  moving simulation policy into the renderer.
- **Font and widget regressions are closed.** The font baker now closes
  implicitly closed CFF contours before scanline filling, retaining their final
  edge, and the Note and widget launchers resolve their Cargo outputs from the
  current `engine/` workspace rather than the retired nested path.
- **Release automation runs on the current Node 24-backed GitHub Actions.** The
  checkout, cache and setup-node upgrades preserve the existing OIDC trusted
  publishing, build gates and deployment behavior.

## 0.10.0 — August 15, 2026

**Apps reach the network, a database and their own files, and a realm declares the rate its virtual time runs at.**
0.10.0 adds three modules — `net`, `db` and `fs` — each behind its own
append-only op spec, a deterministic sim host and a reference Rust core, and
turns the core's fixed 1/60 s step into a per-realm constant chosen before the
first tick. Every default remains 60 and the 60 Hz path is the identical
expression throughout, so existing bundles, tapes and frame-hash goldens are
byte-for-byte unchanged.

- **`net` — bounded whole-response HTTP.** `fetch()` and `globalThis.net` over
  five ops (`start`, `take`, `cancel`, `poll`, `lastError`), with the bounds in
  the spec rather than in each host: **2 in flight**, **64 KB** of request,
  **128 KB** of response by default and **256 KB** at most, 32 headers. The
  transport never calls into QuickJS — completions are staged to tick
  boundaries and drained one batch per tick — so a network answer cannot land
  in the middle of a frame. Transport adapters stay host-owned; the browser dev
  host, the sim and `engine/crates/pocket-net` exercise the contract without
  granting network access to every host.
- **`db` — SQLite behind five synchronous ops.** `open`, `close`, `exec`,
  `query`, `lastError`, with rows arriving as one JSON line per `query()` call
  rather than a cursor: at most **4 databases** per app, **4096 rows** per
  result, names matched against a fixed pattern, and storage the host confines
  to the app. `:memory:` is spelled the same as SQLite spells it.
- **`fs` — a per-app file tree behind nine ops.** `read`, `write`, `remove`,
  `list`, `stat`, `mkdir`, `rename`, `usage`, `lastError`, plus a
  `readFileSync`/`writeFileSync` surface for code that expects one. **Every
  path is confined to the app's own data root** — apps cannot name, let alone
  reach, each other's trees — and the shape of a path is bounded too: **160
  bytes**, **8 levels**, 64 bytes per segment.
- **No stock target advertises the three capabilities yet.** `net.http`,
  `data.sqlite` and `data.fs` are registered ahead of any console host shipping
  them, exactly as `audio.pcm` was: the sim host and the reference cores
  implement the whole contract, so an app can declare the requirement today,
  run against the sim (and, for `net`, the browser dev host), and fail
  admission cleanly where the module is absent. A device target appends the id
  to its profile when its native host ships the module — not before.
- **A realm declares its tick rate before its first tick.** `Ui::set_tick_rate`
  threads `dt` through the spring integrators and every ms-to-frame conversion,
  keeping exact integer hz alongside it so frame counts stay integers;
  `tools/build.ts --hz` bakes the same rate into the bundle, and clock,
  kinetics, input, deepzoom and the styles.bin ANIM TABLE all derive their
  per-tick constants from it. The rate is **fixed for the whole run** — a
  realm's frame content stays a pure function of its frame index, which is what
  keeps goldens byte-exact.
- **A bundle refuses a host that drives another rate.** The host publishes its
  rate as `ui.__tickHz` and the bundle checks it where it already checks target
  and host ABI. **An absent `__tickHz` means 60**, so every host that predates
  per-realm rates keeps mounting every bundle built the ordinary way. Without
  this a 120-baked bundle mounted on a 60-stepped core and ran at half speed
  silently; it now fails at mount with both rates named.
- **Modern iOS runs guests, as a transitional target.** `pocket ios
  doctor|build|stage|play` builds against an `ios-dev` plan and launches inside
  a NativeScript shell on an arm64 simulator, over the `pocket-apple` crate:
  one guest realm, one UI surface, and the software rasterizer driven
  incrementally through a damage tracker behind a small C ABI, with a UIKit
  view compositing only what changed. The profile stays **out of
  `POCKET_TARGETS`** until it has device-level acceptance, following the same
  convention the iPhone 2G target used. **Known limitation:** the 120 Hz path
  needs `@nativescript/pocketjs` 0.2.1, which is not published yet — against
  the current 0.2.0 plugin a 120 Hz bundle refuses to mount (loudly, by the
  rule above) while 60 Hz is unaffected.
- **Hosts choose the guest allocator**, so an embedder with its own arena no
  longer has to accept the default one.
- **Site**: the landing page leads with a machine collage and per-audience
  `/for/` pages, the in-browser playground reuses the landing PSP model, and
  every playground demo is validated and restored on build.

## 0.9.3 — August 8, 2026

**The PSP arena no longer strands the memory a QuickJS boot needs.**
A guest whose boot parses a megabyte of JSON could exhaust the heap while
megabytes sat free, because the arena's power-of-two size classes never hand a
block to a different class. 0.9.3 closes that, and
[Pocket Voxel](https://github.com/pocket-nexus/pocket-voxel) boots on a real
PSP-2000 at the default arena size again.

- **`realloc` keeps the pointer when the new size stays inside the block's
  class.** The arena rounds every request up to a power of two, so a grow that
  stays in class already owns those bytes. QuickJS grows its string and array
  builders geometrically, and the previous allocator answered every one of those
  grows with an allocate, a copy, and a free that put the old block into a class
  nothing asked for again. A boot parsing 1.15 MB of game data stranded
  megabytes this way.
- **`arena::alloc` splits a larger free block when the bump is spent**, halving
  down to the class it needs. It runs last on purpose: a heap with room behaves
  exactly as it did in 0.9.2, and large blocks stay whole for the callers that
  want them.
- **A null exception object is an out-of-memory signature.** `[PocketJS js
  error] null` followed by `JS_Eval threw` means QuickJS could not allocate an
  `Error` to throw, so the guest source is not the suspect. The same halt line
  covers every eval failure, which is what made this one read as a code bug for
  a day.
- **`globalThis.audio` mounts without the `ui` surface.** `register_audio` is
  split out of `register`, so a host that owns its own surface can still offer
  the `audio.pcm` capability. The credit mirror also decays with the hardware
  stream: `poll()` never subtracted what `write()` accepted, so a ring the mixer
  drained completely between two polls sent no credit and the guest went
  permanently silent after a couple of seconds.

Measured on the hardware that found it. The same guest bundle peaks at
**12.3 MB** under desktop QuickJS and needed more than **15.5 MB** on the device
before this release; it now boots inside the **14.3 MB** an XMB launch leaves
after a 32 MB pak, with the emulator journey green at 11 of 11 marks and
frame-hash goldens byte-identical at both quality rungs.

## 0.9.2 — August 6, 2026

**A locked 60 fps on a 2007 iPhone, because the composite was the only stage that was never damage-limited.**
PocketJS 0.9.2 makes the software rasterizer scope its screen composite to the
damaged rectangle, which takes the original iPhone from 22–26 fps to **59.99**,
and exposes the damage statistics that made the diagnosis possible. The
[deep dive](/blog/pocketjs-on-the-first-iphone/) has the numbers.

- **The composite now follows the damage plan.** The rasterizer was always
  incremental; the composite was not. The tick called `setNeedsDisplay` on the
  whole view and `drawRect:` discarded the dirty rectangle UIKit passes, so every
  frame rebuilt a `CGImage` over all 320×480 — **22–27 ms**. An empty plan now
  invalidates nothing (626 of 961 frames in one sample), and a non-empty plan
  goes to `setNeedsDisplayInRect:` with `drawRect:` clipping to what it is
  handed. The composite costs **0.26 ms**, and the frame **7.63 ms** of a
  16.67 ms budget. No preservation guarantee is relied on: when UIKit discards
  the backing store it passes full bounds and the full frame is drawn.
- **Damage is observable.** `programs/native/cabi` was discarding the `DamagePlan` the
  incremental rasterizer returns. Six new C ABI accessors expose attempts,
  failures, policy-chosen full redraws, region count, pixel area and union
  bounds, and four of them ride in the device record. **`damage_failures` is the
  one that matters:** planning that errors silently draws a complete frame, and
  without a counter that is indistinguishable from a slow machine. A
  `composites` counter sits beside it, because a scoped invalidation that never
  fires looks exactly like a very fast one.
- **The software rasterizer is now the default on this target**, and the OpenGL
  ES 1.1 backend is opt-in. The GL path is correct and pixel-verified but costs
  17.2–19.7 ms and delivers 48.6–50.7 fps, because it re-submits and re-fills
  the entire DrawList every frame. **This supersedes rather than corrects
  0.9.1:** the GPU path really was faster than the CPU path as that code stood;
  the CPU path then got an optimization the GPU path still lacks.
- **Both paths can be captured and diffed.** The capture works on the software
  path too, which is the test that matters for a damage-limited rasterizer —
  the framebuffer persists and only damaged spans are rewritten, so
  under-reported damage would accumulate as staleness. After **2,581 frames**:
  mean absolute channel difference 0.039 of 255, with the only residue inside
  the animating spinner's own 40×40 box. Note the two captures disagree about
  format — `glReadPixels` is R,G,B,A bottom-up, the core's ARGB32 words are
  B,G,R,A top-down — and comparing the software one unswapped reports a
  convincing 9.3/255 failure that is entirely in the comparison.

## 0.9.1 — August 6, 2026

**The GPU path on the original iPhone was never losing; three stacked measurement bugs said it was.**
PocketJS 0.9.1 corrects the central performance claim of 0.9.0, fixes the two
real defects that produced it, and adds the instrument that settled it — the
device's own framebuffer, read back and diffed against the reference
rasterizer. The [rewritten deep
dive](/blog/pocketjs-on-the-first-iphone/) tells it in order.

- **Correction to 0.9.0.** That release reported the OpenGL ES 1.1 path as
  **2.4× slower** than the software rasterizer on the original iPhone. It is
  **1.8–2× faster**: 46.7–49.4 fps against 21.9–26.5, and 19.4–20.5 ms per
  frame against 33.9–40.8. The old comparison timed GL's rasterize *and*
  present against software's rasterize *only*, because the software
  composite runs in `drawRect:` later in the run loop. (0.9.2 then scoped that
  composite and the ordering flipped again — see above.)
- **Fixed: the software fallback never composited.** `+layerClass` returned
  `CAEAGLLayer` unconditionally, and a GL-backed layer never receives
  `drawRect:`. The documented fallback — the one the host drops to whenever GL
  fails — computed frames that could not reach the screen. The layer class now
  agrees with the selected renderer.
- **Fixed: the GPU drew colour blocks.** In OpenGL ES 1.1 texturing is a
  per-unit enable, and `glEnable(GL_TEXTURE_2D)` was missing, so every fragment
  took only its vertex colour: flat fills looked right while all text, images
  and font-atlas content silently vanished. ES 2 has no equivalent, which is
  exactly why deriving the ES 1 pipeline from the ES 2 one hid it. Also states
  `GL_MODULATE`, `glShadeModel(GL_SMOOTH)` and an identity texture matrix, with
  a test pinning all four.
- **Pixel parity, off the device.** A one-shot `glReadPixels` capture writes the
  phone's framebuffer to a file the host pulls over USB. Against the same guest
  rendered by the reference core: **mean absolute channel difference 0.04 of
  255**, no channel off by more than 32, worst single channel 7 — the residue
  being antialiased glyph edges. First PocketJS host verified by reading pixels
  back off physical hardware.
- **A frame rate you can trust.** The device now reports `window_frames` and
  `window_us`, so the rate is computed from exact on-device counters instead of
  differencing two status records with one-second timestamps — the ±4 fps of
  slop that let the original discrepancy hide.

## 0.9.0 — August 6, 2026

**The runtime reaches the original iPhone, and its GPU backend learns a second generation.**
PocketJS 0.9.0 adds an experimental ARMv6 target for the 2007 `iPhone1,1`
running iPhone OS 3.1.3, generalizes the hardware DrawList backend so it
serves both OpenGL ES 2 and the fixed-function OpenGL ES 1.1 that older
GPUs speak, and hardens what the project accepts as proof that something
ran on hardware. Its performance claim about that GPU path was wrong and is
corrected in 0.9.1 above.

- **An ARMv6 UIKit host for the original iPhone.** Current Xcode still
  emits ARMv6 and `ld-classic` still links a 2008 sysroot, so the host is
  built against an iPhone OS 1.1.4 ABI floor and targets 3.1.3, probing
  both UIKit generations at runtime with `respondsToSelector:` and
  `dlsym`. It contains **no Objective-C**: the classic linker crashes on
  the ObjC1 relocations current Clang emits, so the view and app delegate
  are registered through `objc_allocateClassPair` at startup. The guest
  JavaScript and asset pack ride inside the executable as Mach-O sections,
  and deployment is a signed transaction with byte-exact readback and
  rollback over key-only USB SSH. The target stays deliberately outside
  the production registry, with a test asserting it.
- **The GL backend now serves two GPU generations.** `programs/native/cabi`'s
  renderer split into a generation-independent DrawList walker plus two
  pipelines: the existing ES 2 shader program, and a new fixed-function ES
  1.1 path for GPUs that predate shaders. The two shader lines turned out
  to have exact fixed-function equivalents — the pixel-to-NDC transform is
  `glOrthof`, and `texture2D(…) * v_color` is `GL_MODULATE` — so the
  interleaved vertex layout is reused byte for byte. All ten backend tests
  pass on either pipeline, and Symbian's verified ES 2 output is unchanged.
- **A GPU path measured, and reported wrongly — see 0.9.1.** This release
  reported the hardware path as 2.4× slower than the software rasterizer. That
  conclusion was the product of three stacked measurement bugs and is exactly
  backwards; the corrected figures and the two defects behind them are in
  0.9.1 above. What stands from this entry: the device record reports which
  renderer and which clock actually ran rather than leaving it to be inferred,
  and a marker file selects between both paths so they can be measured from
  one binary.
- **Runtime acceptance got harder to fool.** A review found that the
  first "it runs on hardware" receipt could pass before the finger lifted
  and could be re-read from a process that had already died. The record is
  now schema 2 and requires a live PID, an advancing heartbeat, a
  completed touch release, and an application-reported action — which
  arrives through the new `reportAppAction` framework surface and its
  optional host sink, so the evidence path runs through the reactive
  graph. Frame-loop timings ride in the same record.

## 0.8.0 — August 5, 2026

**The runtime learns to be touched and heard, and reaches four new kinds
of machine.** PocketJS 0.8.0 makes Octane the third first-class framework
beside Solid and Vue Vapor, grows a real touch system with gesture
physics and a deterministic audio pipeline, and adds four machine
families: Symbian phones, PocketBook e-readers, the ESP32-P4, and the
Playdate. The [landing page](/) now tells that story: rich interactive
JavaScript where no browser fits.

- **Octane, the third framework.** Dominic Gannaway's compiled
  implementation of the React programming model (`useState`, `useEffect`,
  JSX, no virtual DOM) drives the same native tree as Solid and Vue Vapor
  through a universal framework driver. Every Vue Vapor demo has an Octane
  twin; 14 of the 23 committed Octane PSP goldens are byte-identical to
  the Vue Vapor frame, and the [three-framework
  benchmark](/blog/octane-on-psp/) lands every demo inside the 16.7 ms
  frame budget on real hardware. The port also uncovered that every PSP
  build since 2021 had shipped an unoptimized QuickJS interpreter; the fix
  speeds up every guest app.
- **A real touch system.** Per-contact snapshots carry host-resolved hit
  facts; a gesture layer sits on top with a kinetic scroller tuned to
  iOS-feel physics, axis dominance that defers instead of killing so a
  thumb can arc, and tap activation that presses any focusable.
  `VirtualList` turns the IM thread pattern into a component. The OSK
  gains a modern touch press model, backspace auto-repeat, and
  `TextField`, the editable activation semantic. DevTools tapes add a
  sparse touch track, e2e gains scripted touch input and the first touch
  goldens, and
  [Touch & gestures](/docs/touch-gestures/)
  writes down the measured cost model.
- **Audio, credit-based and deterministic.** `globalThis.audio` is a
  spec-first PCM streaming interface: apps push samples against a credit
  budget and hosts drain it, with a web worklet, a sim sink, and a PSP
  hardware channel behind the same contract. Playback defers until fed, so
  replays stay byte-stable, and the music demo plays real WAV files.
- **Symbian, the first phone family.** PocketJS apps run natively on a
  2011 Nokia E7 as installed Symbian applications with their own UIDs: a
  GLES2 renderer, an app catalog, live portrait and landscape relayout,
  and the slide-out QWERTY. The write-up is [Symbian Wanted a Frame
  Function](/blog/pocketjs-on-symbian/).
- **PocketBook, the first e-ink surface.** The inkview host renders
  incrementally and chooses partial, dynamic, or full refresh per update
  from tile diffs, on a display that fights every frame.
- **ESP32-P4, rendered by damage.** An RGB565 raster path and a hybrid
  PPA hardware backend (contributed by @HalfSweet, hardware-verified on an
  M5Stack Tab5 at 1280×720), built on new backend-independent damage
  rendering and transactional strip rendering with a strip-equals-full
  parity suite.
- **Playdate, the fifth target of the earlier C/cartridge compiler.** The 400×240 1-bit panel
  as a 50×30 grid, `.pdx` packaging for device and Simulator, and the
  crank arriving through the hardware-neutral `RelativeAxis` contract:
  hosts preserve signed millidegrees, apps own their detents, and
  admission is checked per target against the real Vue oracle.
- **Vita system services.** The Cover Flow launcher ports to Vita, and
  the svc mailbox goes wireless: a PKNT wire protocol, RAM-assembled
  `.pkst` streams, a video plane, and audio over WiFi TCP.
- **Toolchain.** `--font-regular`/`--font-bold` source overrides in the
  build, Vue SFC template comments handled correctly, and the npm files
  map pinned to its governed surface.
- **Compatibility:** apps and the npm packages build unchanged.
  **Breaking** for native embedders only: `render_scaled_argb` now emits
  the documented little-endian ARGB8888 word layout instead of the
  byte-swapped surface it produced before; re-check any code that consumed
  the old order.

## 0.7.0 — July 23, 2026

The C/cartridge compiler entries below describe an earlier experiment, now
maintained in [its own repository](https://github.com/pocket-nexus/pocket-vapor).
Its target support and commands belong to that repository. The current
[MicroTS compiler](/docs/microts/) generates Rust views and models.

**Vue compiles all the way down.** The earlier C/cartridge compiler takes a real Vue Vapor
component — actual `ref`/`computed`, actual JSX — and emits native code for
machines that could never host a JavaScript engine: Game Boy Advance, Game
Boy, NES cartridges, and now an ESP32 dev board, with the same file proven
cell-identical against real `vue@3.6` after every button press. [The film
and the whole argument](https://github.com/pocket-nexus/pocket-vapor/blob/experiment/standalone/site/content/blog/pocket-vapor.md). Around it, the platform grew
a launcher, a package format, and a desktop widget runtime.

- **[The earlier C/cartridge compiler](https://github.com/pocket-nexus/pocket-vapor)** — an AOT compiler for a strict TypeScript
  subset of Vue Vapor: reactivity lowered to dirty-bit dependency masks
  baked into ROM, template bindings to span-merged paint effects, every
  byte planned at compile time (no allocator, no GC). One TodoMVC component
  becomes `.gba`, `.gb`, and `.nes` carts; `SCREEN` folds make layout a
  compile-time constant per target — responsive UI with zero bytes of
  runtime cost.
- **The oracle is real Vue** — the same file runs unmodified on
  `vue@3.6` `runtime-with-vapor`, and the parity suite replays one
  interaction tape through the oracle and every console emulator, comparing
  the full logical grid — characters *and* palettes — after each press.
  Its development command serves the oracle in a browser to make degradation
  visible before you burn a cart.
- **A class DSL with per-target style contracts** — the same Tailwind
  names the big framework compiles, lowered per machine: GBA palette
  banks (rgb555), ESP32 RGB565 ink/paper pairs, GB/NES two glyph styles by
  luminance. Its admission command prints the whole cross-target diagnostics
  matrix in one run; `--strict` turns lossy lowering into failure.
- **ESP32 MeowBit, the fourth target** — an ST7735 RGB565 cell raster,
  release-latched button chords, and a USB verifier that replays the shared
  tape against the *physical* board: 32 full-grid receipts, 23,040
  character/palette cell comparisons, zero tripwires, firmware identity
  hash-checked so a stale flash can't pass.
- **Boards as data, execution classes in the contract** — MCU devices are
  JSON board profiles (pins, panel, pad coverage) validated against the
  runtime; the compiler derives what an app demands (buttons statically
  used, style pairs, grid) and `check --json` judges every registered
  board. pocket.json v2 names the guest/aot split (`execution.classes`) —
  [board contracts](https://github.com/pocket-nexus/pocket-vapor/blob/experiment/standalone/vapor/BOARDS.md)
  is the scaling argument.
- **Cover Flow launcher + whole-guest app switching** — the launcher is
  Home: scrub a cover deck with real momentum, boot any installed app, and
  SELECT summons the deck from inside a running guest behind a frozen-shot
  veil (ops 39–41). Verified on real PSP hardware.
- **`.pocket` v1** — one app, every target, one file: identity, build
  plan, bundle, and assets as sorted sections with deterministic encoding;
  `build --all-targets`, `thin`, `inspect`, and `verify` in the CLI.
  Devices re-verify the embedded plan against their own profile before
  booting.
- **Widgets grow a family** — the `pocket-widget` crate (demand-rendered
  embedded surfaces with parts + picking), flat widgets — Pocket Note, a
  markdown sticky with selection/undo/clipboard/IME on a new
  `desktop-widget-macos` target — and `pocket-stage` authored 3D stage
  packages: the landing page's PSP is one, an iPod nano is another.
- **Vita renders through GXM** — Pocket3D worlds move off the CPU blitter
  onto the native GPU pipeline.
- **Vue single-file components** — `.vue` SFCs compile through
  `@vue/compiler-sfc` vapor mode in the guest vue-vapor framework, and Vue
  itself moves up to `3.6.0-rc.1` (functional props arrive resolved).
- **Contracts: semantics as fields** — target profiles carry `platform`
  and `form` as queryable fields (ids stay labels nothing may parse), and
  apps declare viewport intent per policy (`fixed`/`dynamic`) instead of
  per target.
- **Compatibility:** existing apps and the npm packages build unchanged;
  the bare fixed-viewport manifest spelling remains valid, and
  `execution.classes` is optional (omitted means guest). The repository
  itself moved to one-axis-per-top-level-directory (`docs/STRUCTURE.md`) —
  contributor-facing only.

## 0.6.0 — July 19, 2026

**The engine leaves the handheld.** The Pocket runtime's first desktop
product surface: transparent widget windows and a VRM character stack,
proven by rebuilding airi's 3D digital human as one native process at
118 MB / 3.9 % of a core — an [order of magnitude below its Electron
stage](/blog/pocket-character/) on every axis, same character, same
behaviors.

- **Widget windows** (pocket3d): `AppConfig` grows `transparent`,
  `decorations`, `always_on_top`, `resizable`, `drag_window`, and `max_fps`
  frame pacing that sleeps between frames instead of spinning on vsync;
  scenes can clear to alpha 0 for desktop-composited windows.
- **Morph targets** (pocket3d): sparse CPU deltas + per-instance overlay
  vertex buffers, flushed only when a weight changes — blend-shape faces
  cost nothing at rest. Draws redirect via `base_vertex`; shared index
  buffers stay untouched.
- **Procedural poses** (pocket3d): `Skeleton::sample_locals` /
  `globals_from_locals` split plus `ModelInstance::pose`, so hosts inject
  look-at and physics edits between clip sampling and the hierarchy walk.
  Joint palettes grow 128 → 512 matrices for VRoid-scale humanoid rigs.
- **pocket-vrm** (new crate): VRM 0.x parsing (humanoid map, blend-shape
  groups, spring config, MToon material info, look-at ranges), a
  deterministic allocation-free spring-bone verlet solver, VRMA retargeting
  with the VRM1 +Z → VRM0 −Z conversion, and bone-type eye look-at —
  21 tests against the real VRoid sample fixture.
- **Asset diet** (pocket3d): `load_glb_opts` skips images no material
  references and caps authoring-resolution textures
  (`max_texture_dim`) — 413 MB of GPU memory back on the reference
  character.
- [pocket-character](https://github.com/pocket-nexus/pocket-character):
  the airi-parity widget itself — character surface + QuickJS policy
  bundle, blink/saccade schedulers with airi's exact constants, headless
  render harness, and the [measured report](/blog/pocket-character/).
- **Compatibility:** no breaking changes; `AppConfig` and `ModelInstance`
  gained fields (struct-literal constructors need `..Default::default()`).

## 0.5.0 — July 17, 2026

**The console grows system software.** Streaming media, a system keyboard, a
virtual pointer, and self-diagnosing devices — capabilities every handheld
app needs, now owned by the framework instead of copy-pasted per demo —
proven by [streaming YouTube to a PSP over USB](/blog/pocket-youtube/).

- **App services over USB** — the `pocket-svc` mailbox gives any app a JSON
  command channel to a companion desktop service (request/reply with side
  files for bulk bytes), the same file-transport model DevTools proved,
  hardened against host restarts. Pocket YouTube — search, host-rendered CJK
  result rows, and full-motion playback on real hardware — ships as its own
  app repo (`pocket-nexus/pocket-youtube`) built entirely on these APIs.
- **A streaming video plane** — `.pkst` ring files carry palettized frames
  and PCM audio from the host; the native side pumps them under a per-frame
  IO budget, commits texture updates only in the GE-idle window (tear-free
  by construction), and plays audio on a dedicated hardware channel with a
  software resampler. Seek, pause, and epoch resync are part of the
  contract, not the app.
- **A system on-screen keyboard** — `@pocketjs/framework/osk`: an LVGL-style
  variable-width key grid with letters/caps/symbols layers, dark and light
  themes, and a caret-editing session (`createOsk`). While open it owns
  input outright (modal focus scope + button block), retiring the
  gate-every-handler pattern. One component, per-platform input: d-pad
  spatial navigation and the classic PSP chords, front-touch on Vita, and
  the virtual cursor for free.
- **A virtual cursor capability** (`input.cursor`) — the analog nub steers a
  core-drawn pointer; hover *is* focus, so every `focus:` style doubles as
  the hover style, presses arm and fire like real buttons, and d-pad
  traversal stays available as a fallback. Opt-in via `enableCursor()`.
- **Devices that vouch for themselves** — every build embeds an FNV-1a64
  hash of its app bundle; the PSPLINK bridge verifies it against `dist/` on
  every boot and calls out a stale embed (or a silent, pre-handshake build)
  before you trust a single observation. `OP.debugStats` exposes live
  audio/video/transport counters through the new DevTools `devStats` query —
  underruns, torn frames, and truncation resets become one request instead
  of a thread autopsy.
- **Compatibility:** existing apps build unchanged. New host ops (30–38) are
  optional capabilities — hosts that lack them simply omit the op, and the
  framework degrades gracefully (the OSK falls back to bottom-dock geometry
  without hit testing; `devStats` replies `data: null`). PS Vita builds now
  ship complete default LiveArea artwork.

## 0.4.0 — July 13, 2026

**One app, two PlayStations.** PocketJS now treats PSP and PS Vita as two
profiles of one [portable application contract](/docs/platform-contracts/),
with native-density rendering, touch, a reproducible PSP toolchain, and
target-specific golden tests.

- **PS Vita is a first-class target** — the QuickJS + vita2d host renders a
  480×272 logical scene directly at 960×544, bakes fonts, SVGs, and masks at 2×,
  accepts buttons, left-analog, and front multi-touch input, and gives every
  app a stable Title ID and named VPK. `bun play vita <demo>` builds, installs,
  and launches the selected demo in Vita3K; the Vita golden suite exercises
  the same native plan and package path used by release builds.
  [Read the port story](/blog/pocketjs-on-ps-vita/).
- **Portable build contracts** — strict `pocket.json` v2 manifests declare app
  identity, entrypoint, logical viewport, required APIs, and optional
  enhancements. One resolver produces the checked build plan consumed by the
  JS compiler and native backend; unavailable literal `hasFeature()` branches
  fold away at build time. A PSP-baseline app resolves unchanged for Vita,
  while Vita-only touch code can retain a controller fallback.
- **A self-contained PSP toolchain** — `bun run bootstrap` and `pocket setup`
  install exact `pocket-nexus` revisions plus a SHA-256-verified SDK into one
  shared cache. `PSP_SDK` and `PSPDEV` remain explicit overrides, but builds no
  longer inspect DreamCart or sibling source checkouts. Cache receipts, staged
  publication, and host-revision checks make setup repeatable across PocketJS,
  OpenStrike, and Pocket Figma.
- **Pocket3D ships on the PSP GE** — the new `no_std` backend consumes cooked
  `.p3d` worlds with PVS/frustum culling, shared collision, CLUT8 mip chains,
  baked vertex lighting, and a composable JSX HUD pass. It is the framework
  path behind [OpenStrike](/blog/shipping-openstrike/), including the texture
  and light-baking improvements proven on real hardware.
- **Determinism now includes time and effects** — the virtual clock,
  frame-boundary effect shell, and headless simulation host make async product
  journeys repeatable across 60 Hz and deliberately slow worlds. Desktop wgpu
  apps join the same DevTools mailbox, while cached text shaping and the
  imperative `hot.text` / `hot.prop` path remove interaction-time PSP spikes.
  [Read the model](/blog/ui-runtime-that-cant-flake/).
- **Large native canvases and richer app chrome** — streamed TILESET entries,
  generation-tagged textures, CLUT8 palettes, and `<DeepZoom>` power the
  compile-time [Pocket Figma](/blog/pocket-figma/) viewer; Vita adds anchored
  pinch, inertial pan, and native-detail tiles. Classic bevel rings, working
  `active:` pressed styles, Pocket Talk's virtualized IM/OSK demo, and a real
  PSP texture-cache fix round out the 2D runtime.
- **Compatibility:** existing script-driven PSP apps continue to build, while
  `pocket.json` is required when opting into `bun pocket` and target-aware
  Vita builds. **Breaking for custom hosts:** `Host.kind` now reports
  `"native"` instead of `"psp"`; manifest bundles require `__host` and
  `__hostAbi`. Rebuild framework/compiler/core/host artifacts together and consume the
  stable `HostBuildInputs` projection rather than the internal build plan.
  Vita builds still require VitaSDK + `cargo-vita`; arbitrary logical sizes
  and dynamic host text are not part of this release.

## 0.3.0 — July 8, 2026

**Pocket DevTools.** Time travel + inspection as framework primitives —
[read the deep-dive](/blog/time-travel-devtools/), design in
[docs/DEVTOOLS.md](https://github.com/pocket-nexus/pocketjs/blob/main/DEVTOOLS.md).

- **Component inspector with on-device highlight** — a desktop panel
  (`/devtools`) shows the component tree with semantic names (`debugName`
  prop, `<Named>` wrapper; all demos annotated); hovering a node draws a
  highlight overlay **on the device screen** — the core emits it into the
  DrawList, so real PSP hardware, the wasm rasterizer and wgpu all render
  it. Switching nodes glides the box across the screen.
- **Time travel on an always-on flight recorder** — every bundle records
  its input tape (one `u16`/frame, 10 min ≈ 70 KB); sessions replay
  byte-exactly. Pause / single-step freeze the whole world in the core;
  click the tape strip to seek (reload + deterministic fast-forward).
  `bun run tape` replays headlessly: per-frame hashes,
  first-divergent-frame asserts (session goldens, `bun run tape:check`),
  PNG of any frame, component tree as JSON at any frame.
- **Real PSP debugging over the PSPLINK USB cable** — a `host0:` file
  mailbox (the trace/bench channel, formalized): REPL `eval` into the
  running handheld, the first working `console.log` on PSP, frame-stamped
  error reports, and on-demand 📷 screenshots (raw VRAM rides usbhostfs;
  the desktop bridge encodes the PNG). Verified on hardware.
- **One command** — `bun run devtools [app]` runs the panel, WS hub, USB
  bridge and (optionally) the whole PSP session; detects an existing
  tools/psplink/hw link and bridges into it. Also via the CLI: `pocket devtools`.
- **Breaking:** the `@pocketjs/cli` binary is renamed `pocketjs` → `pocket`.
- New spec ops 18–22 (`debugInspect/RectXY/RectWH/Pause/Step`), all
  debug-only and default-off — shipped rendering is byte-identical.

## 0.2.1 — July 7, 2026

**On npm.** PocketJS is now installable.

- [`@pocketjs/framework`](https://www.npmjs.com/package/@pocketjs/framework)
  and [`@pocketjs/cli`](https://www.npmjs.com/package/@pocketjs/cli) published
  under the MIT license.
- New `pocketjs` CLI — flutter-style `doctor` / `setup` for the bun + Rust +
  PSP toolchain, `create` app scaffolding, and `dev` / `build` / `psp` / `hw` /
  `psplink` passthrough.
- Releases are automated: pushing a version tag publishes both packages from
  GitHub Actions via npm trusted publishing (OIDC), with provenance.

## 0.2.0 — July 7, 2026

**The animation engine.** The Tailwind style table learned motion —
[read the deep-dive](/blog/baking-motion/).

- **Baked keyframe timelines** — `theme.keyframes` / `theme.animation` in
  `pocket.config.ts` (tailwind.config shape) compile into frame-precise,
  per-property segment timelines inside `styles.bin`; `animate-<name>`
  utilities apply them. Full CSS shorthand semantics: comma lists, fills,
  delays, `reverse`, `infinite`, `cubic-bezier(…)` with named easings baked
  to their canonical curves.
- **`animate-loop-[Nms]`** — a style-level loop period that replays a node's
  whole choreography (delays included), the loop plain CSS can't express
  without a remount.
- **3D transform pipeline** — `perspective-[N]` context roots,
  `rotate-x/-y-[deg]`, `translate-z-[px]`; subtrees compose 3×4 matrices,
  project about the root center and painter-sort into clipped triangles.
- **Arc primitive** — `arc-start/-sweep/-width` stroke a round-capped
  annular sector from the background color; all three animatable.
- **`TEX_TRI` DrawList op** — textured triangles in all three backends;
  2D-rotated images un-culled, textures ride 3D surfaces.
- **SVG path baking** — `framework/compiler/bake-svg.ts` rasterizes `<path>` data
  (beziers, winding rules, transforms, `fill="hole"` masks) into pak
  textures.
- **Real-hardware performance** (measured on a PSP over PSPLINK): baked-disc
  rounded corners, incremental taffy layout, a radius-capped disc cache and
  a pipelined CPU/GPU frame loop took the busiest demo page from 17.4 ms
  and dropped frames to a locked 60 FPS.
- **Motion Lab demo** — four pages of yui540's motion studies ported
  one-to-one; now the homepage hero and the playground default.
- Tooling: `bun psplink` rebuilds stale cached PRXs by input mtime.

## 0.1.0 — July 6, 2026

**Initial public release** — [Introducing PocketJS](/blog/introducing-pocketjs/).

- `#![no_std]` Rust core: retained tree, taffy flexbox, compiled Tailwind
  styles, baked font atlases, tween/spring animation, deterministic
  fixed-dt DrawList rendering.
- Real Solid and Vue Vapor components through their official custom
  renderers; React Native-style `<View>` / `<Text>` / `<Image>` primitives.
- Hosts: Sony PSP (QuickJS + sceGu), browser WebAssembly (software
  rasterizer), desktop wgpu window, headless Bun for byte-exact golden
  tests, PPSSPP end-to-end capture harness.
- Two-pass build: class literals and codepoints collected from the AST,
  styles/fonts/images baked into a `.pak`.
- pocketjs.dev: docs, blog, and the in-browser live-recompile playground.
