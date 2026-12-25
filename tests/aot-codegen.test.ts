import { expect, test } from "bun:test";
import { buildAot } from "../microts/compiler/aot-build.ts";
import { emitAot } from "../microts/compiler/aot-codegen.ts";
import { generateVueAotMock } from "../microts/compiler/aot-browser.ts";
import { registerRepositoryApp } from "./app-fixtures.ts";

test("Vue lab generated Rust compiles against its handwritten model", async () => {
  await registerRepositoryApp("vue-sfc-lab");
  await buildAot("vue-sfc-lab", { strict: true });
  const child = Bun.spawn(["cargo", "check", "--locked", "--quiet", "--manifest-path", resolve("apps/vue-sfc-lab/Cargo.toml")], { stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const output = resolve(".pocket-build/validation/model-aot/snapshot-cleanup");
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, "vue-lab-cargo.log"), stdout + stderr);
  expect(status, stdout + stderr).toBe(0);
}, 120_000);

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AOT_CARGO_ENV } from "../microts/compiler/cargo-target.ts";
import type { AotComponent, AotExpr, AotHandler, AotNode, AotProgram, AotType } from "../microts/compiler/aot-ir.ts";

const loc = { file: "backend-fixture.tsx", line: 1, column: 1, offset: 0 };
const boolean: AotType = { kind: "boolean" }, string: AotType = { kind: "string" }, integer: AotType = { kind: "number", name: "i32" };
const read = (name: string, type: AotType): AotExpr => ({ kind: "binding", scope: "vm", name, type, loc });
const call = (name: string, args: AotExpr[] = [], returns: AotType = { kind: "void" }): AotHandler => ({ kind: "call", expression: { kind: "call", target: "vm", name, arguments: args, type: returns, loc }, id: 0, loc });
const component = (name: string, nodes: AotNode[] = []): AotComponent => ({ name, file: `${name}.tsx`, root: name === "App", props: [], events: [], slots: [], values: [], functions: [], constants: [], children: [], nodes, nodeCount: 0, memoCount: 0, handlerCount: 0 });
function program(components: AotComponent[]): AotProgram { return { version: 1, root: "App", components, types: [], styles: { records: [], anims: [], ids: {}, bytes: [], usedFontSlots: [] }, diagnostics: [] }; }
function method(name: string, parameters: { name: string; type: AotType }[] = [], returns: AotType = { kind: "void" }) { return { name, sourceName: name, parameters, returns, binding: false, handler: true }; }
function childNode(name: string): AotNode { return { kind: "component", id: 0, component: name, props: [], events: [], slots: [], loc }; }
function branch(name: string, binding: string): AotNode { return { kind: "if", id: 0, branches: [{ condition: read(binding, boolean), children: [childNode(name)] }], loc }; }
function cargoFixture(name: string, generated: string, rust: string, features: string[] = []) {
  const directory = resolve(".pocket-build/validation/solid-aot/backend", name);
  mkdirSync(`${directory}/src`, { recursive: true });
  writeFileSync(`${directory}/Cargo.toml`, `[package]\nname = "aot-backend-${name}"\nversion = "0.0.0"\nedition = "2021"\n[workspace]\n[dependencies]\nmicrots = { path = ${JSON.stringify(resolve("engine/microts-runtime"))}, features = ${JSON.stringify(features)} }\n`);
  writeFileSync(`${directory}/src/generated.rs`, generated);
  writeFileSync(`${directory}/src/lib.rs`, `mod generated;\nuse generated::*;\n${rust}`);
  const result = Bun.spawnSync(["cargo", "test", "--quiet", "--manifest-path", `${directory}/Cargo.toml`], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...AOT_CARGO_ENV } });
  expect(result.stderr.toString()).not.toContain("error[");
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
}

test.each([0, 2, 3, 4])("IR consumers reject unsupported version %i", version => {
  const app = component("App");
  const unsupported = { ...program([app]), version } as unknown as AotProgram;
  const message = `Unsupported AOT IR version ${version}; expected 1`;
  expect(() => emitAot(unsupported)).toThrow(message);
  expect(() => generateVueAotMock(unsupported, app)).toThrow(message);
});

test("lifecycle hooks settle structural updates and unmount immediately", () => {
  const child = component("Child"); child.factory = { name: "createChild", sourceName: "createChild", module: "./Child" };
  child.functions = [method("load"), method("release")]; child.hooks = { mount: call("load"), unmount: call("release") };
  const app = component("App", [{ kind: "element", id: 0, tag: "Text", style: 0, props: [], focusable: false, children: [], events: [], text: { memo: 0, parts: [read("count", integer)] }, loc }, branch("Child", "visible")]); app.children = ["Child"];
  app.values = [{ name: "visible", sourceName: "visible", type: boolean, writable: false }, { name: "count", sourceName: "count", type: integer, writable: false }];
  app.functions = [method("load"), method("release")]; app.hooks = { mount: call("load"), unmount: call("release") };
  const output = emitAot(program([child, app])).files["app.rs"]!;
  cargoFixture("lifecycle", output, `
use std::{cell::{Cell, RefCell}, rc::Rc};
thread_local! { static TRACE: RefCell<Vec<&'static str>> = RefCell::new(Vec::new()); static COUNT: Cell<i32> = const { Cell::new(1) }; }
fn log(value: &'static str) { TRACE.with(|trace| trace.borrow_mut().push(value)); }
struct ChildModel;
impl Default for ChildModel { fn default() -> Self { log("child created"); Self } }
impl ChildViewModel for ChildModel { fn load(&mut self) { log("child mount"); } fn release(&mut self) { log("child unmount"); COUNT.with(|count| count.set(count.get() - 1)); } }
struct Model { visible: bool }
impl AppViewModel for Model {
  type Child = ChildModel;
  fn visible(&self) -> bool { self.visible }
  fn count(&self) -> i32 { COUNT.with(Cell::get) }
  fn load(&mut self) { log("parent mount"); self.visible = false; }
  fn release(&mut self) { log("parent unmount"); }
}
#[test] fn settles_and_destroys() {
  TRACE.with(|trace| trace.borrow_mut().clear());
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model { visible: true });
  app.frame(&microts::Input::default());
  TRACE.with(|trace| assert_eq!(*trace.borrow(), ["child created", "parent mount", "child mount", "child unmount"]));
  let text = app.ui().core().node_children(microts::NodeId::ROOT.0)[0];
  assert_eq!(app.ui().core().node_text(text), Some("0"));
  app.unmount();
  TRACE.with(|trace| assert_eq!(trace.borrow().last(), Some(&"parent unmount")));
}
`);
}, 120_000);

function button(handler: AotHandler, mask = 1): AotNode { return { kind: "input", id: 0, input: { kind: "button", name: "CONFIRM", button: mask, latched: false }, active: { kind: "literal", value: true, type: boolean, loc }, events: [{ name: "press", handler }], children: [], loc }; }
const eventRead = (): AotExpr => ({ kind: "binding", scope: "event", name: "$event", type: string, loc });
const twice = (): AotHandler => ({ kind: "sequence", steps: [call("record", [eventRead()]), call("record", [eventRead()])], id: 0, loc });

test("optional callbacks skip argument effects and owned event arguments can be consumed twice", () => {
  const child = component("Child"); child.factory = { name: "createChild", sourceName: "createChild", module: "./Child" };
  child.functions = [method("press", [], string)]; child.events = [{ name: "saved", parameters: [{ name: "value", type: string }, { name: "index", type: integer }], optional: true }];
  child.nodes = [button({ kind: "emit", name: "saved", optional: true, arguments: [(call("press", [], string) as Extract<AotHandler, { kind: "call" }>).expression, { kind: "literal", value: 7, type: integer, loc }], id: 0, loc })];
  const app = component("App", [childNode("Child"), { ...childNode("Child"), events: [{ name: "saved", handler: { kind: "sequence", steps: [twice(), call("recordIndex", [{ kind: "binding", scope: "event", name: "$event1", type: integer, loc }])], id: 0, loc } }] } as AotNode]);
  app.children = ["Child"]; app.functions = [method("record", [{ name: "value", type: string }]), method("recordIndex", [{ name: "value", type: integer }])];
  cargoFixture("callbacks", emitAot(program([child, app])).files["app.rs"]!, `
use std::cell::Cell;
thread_local! { static PRESSES: Cell<usize> = const { Cell::new(0) }; }
#[derive(Default)] struct ChildModel;
impl ChildViewModel for ChildModel { fn press(&mut self) -> String { PRESSES.with(|value| value.set(value.get() + 1)); "payload".into() } }
#[derive(Default)] struct Model { received: Vec<String> }
impl AppViewModel for Model { type Child = ChildModel; fn record(&mut self, value: String) { self.received.push(value); } fn recordIndex(&mut self, value: i32) { assert_eq!(value, 7); } }
#[test] fn optional_and_owned() {
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model::default());
  app.frame(&microts::Input::default());
  app.frame(&microts::Input { buttons: 1, ..Default::default() });
  assert_eq!(app.model.received, ["payload", "payload"]);
  PRESSES.with(|value| assert_eq!(value.get(), 1));
}
`);
}, 120_000);

test("inlined listeners bind payloads once and clone before their final consuming use", () => {
  const child = component("Child"); child.props = [{ name: "value", type: string }];
  child.events = [{ name: "saved", parameters: [{ name: "value", type: string }] }];
  child.nodes = [button({ kind: "emit", name: "saved", arguments: [{ kind: "binding", scope: "prop", name: "value", type: string, loc }], id: 0, loc })];
  const app = component("App", [{ ...childNode("Child"), props: [{ name: "value", value: { kind: "literal", value: "payload", type: string, loc } }], events: [{ name: "saved", handler: twice() }] } as AotNode]);
  app.children = ["Child"]; app.functions = [method("record", [{ name: "value", type: string }])];
  cargoFixture("inline-callback", emitAot(program([child, app])).files["app.rs"]!, `
#[derive(Default)] struct Model { received: Vec<String> }
impl AppViewModel for Model { fn record(&mut self, value: String) { self.received.push(value); } }
#[test] fn inline_owned() {
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model::default());
  app.frame(&microts::Input::default());
  app.frame(&microts::Input { buttons: 1, ..Default::default() });
  assert_eq!(app.model.received, ["payload", "payload"]);
}
`);
}, 120_000);

test("StyleId props and scalar array constants compile without a model binding", () => {
  const child = component("Child", [{ kind: "element", id: 0, tag: "View", style: 0, dynamicStyle: { id: 0, expression: { kind: "binding", scope: "prop", name: "tone", type: { kind: "style" }, loc } }, props: [], focusable: false, children: [], events: [], loc }]);
  child.factory = { name: "createChild", sourceName: "createChild", module: "./Child" }; child.props = [{ name: "tone", type: { kind: "style" } }];
  const table: AotExpr = { kind: "constant", name: "FILTERS", type: { kind: "array", element: string, length: 3 }, loc };
  const selection: AotExpr = { kind: "binary", operator: "??", left: { kind: "index", object: table, index: read("filter", integer), type: { kind: "option", value: string }, loc }, right: { kind: "literal", value: "", type: string, loc }, type: string, loc };
  child.constants = [{ name: "FILTERS", type: { kind: "array", element: string, length: 1 }, value: ["CHILD"] }];
  const childLabel: AotExpr = { kind: "binary", operator: "??", left: { kind: "index", object: { kind: "constant", name: "FILTERS", type: child.constants[0]!.type, loc }, index: { kind: "literal", value: 0, type: integer, loc }, type: { kind: "option", value: string }, loc }, right: { kind: "literal", value: "", type: string, loc }, type: string, loc };
  (child.nodes[0] as Extract<AotNode, { kind: "element" }>).children.push({ kind: "element", id: 1, tag: "Text", style: 0, props: [], focusable: false, children: [], events: [], text: { memo: 0, parts: [childLabel] }, loc });
  child.props.push({ name: "labels", type: table.type }, { name: "numbers", type: { kind: "array", element: { kind: "number", name: "u64" }, length: 1 } });
  const label: AotExpr = { kind: "binding", scope: "local", name: "label", type: string, loc };
  const list: AotNode = { kind: "for", id: 0, source: table, item: "label", itemType: string, key: label, children: [{ kind: "element", id: 0, tag: "Text", style: 0, props: [], focusable: false, children: [], events: [], text: { memo: 0, parts: [label] }, loc }], loc };
  const app = component("App", [{ ...childNode("Child"), props: [{ name: "tone", value: { kind: "literal", value: 7, type: { kind: "style" }, loc } }, { name: "labels", value: table }, { name: "numbers", value: { kind: "constant", name: "BIG_TABLE", type: child.props.find(prop => prop.name === "numbers")!.type, loc } }] } as AotNode, button(call("record", [selection])), list]);
  app.children = ["Child"]; app.constants = [{ name: "FILTERS", type: table.type, value: ["ALL", "ACTIVE", "DONE"] }, { name: "BIG_TABLE", type: { kind: "array", element: { kind: "number", name: "u64" }, length: 1 }, value: [Number("18446744073709551615")], rawNumbers: ["18446744073709551615"] }];
  app.functions = [method("record", [{ name: "value", type: string }])]; app.values = [{ name: "filter", sourceName: "filter", type: integer, writable: false }];
  cargoFixture("styles-constants", emitAot(program([child, app])).files["app.rs"]!, `
#[derive(Default)] struct ChildModel; impl ChildViewModel for ChildModel {}
#[derive(Default)] struct Model { received: Vec<String> }
impl AppViewModel for Model { type Child = ChildModel; fn filter(&self) -> i32 { 1 } fn record(&mut self, value: String) { self.received.push(value); } }
#[test] fn style_and_constants() {
  assert_eq!(FILTERS, ["ALL", "ACTIVE", "DONE"]);
  assert_eq!(BIG_TABLE[0], u64::MAX);
  assert_eq!(Child_FILTERS, ["CHILD"]);
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model::default());
  app.frame(&microts::Input::default());
  app.frame(&microts::Input { buttons: 1, ..Default::default() });
  assert_eq!(app.model.received, ["ACTIVE"]);
  let labels: Vec<_> = app.ui().core().node_children(microts::NodeId::ROOT.0).iter().filter_map(|node| app.ui().core().node_text(*node)).filter(|text| !text.is_empty()).collect();
  assert_eq!(labels, ["ALL", "ACTIVE", "DONE"]);
  let child_view = app.ui().core().node_children(microts::NodeId::ROOT.0)[0];
  let child_text = app.ui().core().node_children(child_view)[0];
  assert_eq!(app.ui().core().node_text(child_text), Some("CHILD"));
}
`);
}, 120_000);

test("Text style props and a conditional Image src follow the model after mount", () => {
  const color: AotType = { kind: "named", name: "Color" }, f32: AotType = { kind: "number", name: "f32" };
  const literal = (value: string | number, type: AotType): AotExpr => ({ kind: "literal", value, type, loc });
  const above = (value: number): AotExpr => ({ kind: "binary", operator: ">", left: read("level", integer), right: literal(value, integer), type: boolean, loc });
  const text: AotNode = { kind: "element", id: 0, tag: "Text", style: 0, focusable: false, children: [], events: [], text: { memo: 0, parts: ["A"] }, loc, props: [
    { name: "textColor", prop: 96, value: read("tint", color), memo: 1 },
    { name: "opacity", prop: 69, value: { kind: "conditional", condition: above(1), consequent: literal(0.5, f32), alternate: literal(1, f32), type: f32, loc }, memo: 2 },
  ] };
  const image: AotNode = { kind: "element", id: 1, tag: "Image", style: 0, props: [], focusable: false, children: [], events: [], loc,
    dynamicSrc: { id: 3, expression: { kind: "conditional", condition: above(0), consequent: literal("on.png", string), alternate: literal("off.png", string), type: string, loc } } };
  const app = component("App", [text, image]);
  app.values = [{ name: "tint", sourceName: "tint", type: color, writable: false }, { name: "level", sourceName: "level", type: integer, writable: false }];
  const output = emitAot({ ...program([app]), types: [{ kind: "newtype", name: "Color", base: { kind: "number", name: "u32" }, unit: "Color" }] }).files["app.rs"]!;
  expect(output).toMatch(/src_memo\d+: Option<&'static str>/);
  cargoFixture("text-style-image-src", output, `
struct Model { tint: u32, level: i32 }
impl AppViewModel for Model { fn tint(&self) -> Color { Color(self.tint) } fn level(&self) -> i32 { self.level } }
fn read(app: &AppApp<Model>) -> (u32, f32, Option<String>) {
  let nodes = app.ui().core().node_children(microts::NodeId::ROOT.0).to_vec();
  let style = app.ui().core().resolved_style(nodes[0]).unwrap();
  (style.text_color, style.opacity, app.ui().image_asset(microts::NodeId(nodes[1])).map(str::to_owned))
}
#[test] fn text_style_and_image_src() {
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model { tint: 0xff0000ff, level: 0 });
  app.frame(&microts::Input::default());
  assert_eq!(read(&app), (0xff0000ff, 1.0, Some("off.png".into())));
  app.model.level = 1; app.model.tint = 0xffff0000; app.invalidate(); app.frame(&microts::Input::default());
  assert_eq!(read(&app), (0xffff0000, 1.0, Some("on.png".into())));
  app.model.level = 2; app.invalidate(); app.frame(&microts::Input::default());
  assert_eq!(read(&app), (0xffff0000, 0.5, Some("on.png".into())));
  app.model.level = 0; app.invalidate(); app.frame(&microts::Input::default());
  assert_eq!(read(&app), (0xffff0000, 1.0, Some("off.png".into())));
}
`);
}, 120_000);

test("hook queues preserve ownership through slots and descending destruction", () => {
  const child = component("Child"); child.factory = { name: "createChild", sourceName: "createChild", module: "./Child" };
  child.functions = [method("load"), method("release")]; child.hooks = { mount: call("load"), unmount: call("release") };
  const page = component("Page", [{ kind: "slot", id: 0, name: "default", fallback: [], loc }]);
  page.factory = { name: "createPage", sourceName: "createPage", module: "./Page" }; page.slots = ["default"];
  page.functions = [method("load"), method("release")]; page.hooks = { mount: call("load"), unmount: call("release") };
  const app = component("App", [{ ...childNode("Page"), slots: [{ name: "default", children: [childNode("Child")] }] } as AotNode]); app.children = ["Page", "Child"];
  app.functions = [method("load"), method("release")]; app.hooks = { mount: call("load"), unmount: call("release") };
  cargoFixture("lifecycle-slots", emitAot(program([child, page, app])).files["app.rs"]!, `
use std::cell::RefCell;
thread_local! { static TRACE: RefCell<Vec<&'static str>> = RefCell::new(Vec::new()); }
fn log(value: &'static str) { TRACE.with(|trace| trace.borrow_mut().push(value)); }
struct ChildModel; impl Default for ChildModel { fn default() -> Self { log("child created"); Self } }
impl ChildViewModel for ChildModel { fn load(&mut self) { log("child mount"); } fn release(&mut self) { log("child unmount"); } }
struct PageModel; impl Default for PageModel { fn default() -> Self { log("page created"); Self } }
impl PageViewModel for PageModel { fn load(&mut self) { log("page mount"); } fn release(&mut self) { log("page unmount"); } }
struct Model;
impl AppViewModel for Model { type Page = PageModel; type Child = ChildModel; fn load(&mut self) { log("root mount"); } fn release(&mut self) { log("root unmount"); } }
#[test] fn slots_and_destruction() {
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model);
  app.frame(&microts::Input::default());
  TRACE.with(|trace| assert_eq!(*trace.borrow(), ["page created", "child created", "root mount", "page mount", "child mount"]));
  app.unmount();
  TRACE.with(|trace| assert_eq!(&trace.borrow()[5..], ["child unmount", "page unmount", "root unmount"]));
}
#[test] fn unmount_without_frame_runs_cleanup_without_mounts() {
  let app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model);
  app.unmount();
  TRACE.with(|trace| assert_eq!(*trace.borrow(), ["page created", "child created", "child unmount", "page unmount", "root unmount"]));
}
`);
}, 120_000);

test("keyed hook instances are created in source order, retained on moves and recreated after removal", () => {
  const child = component("Child", [{ kind: "element", id: 0, tag: "Text", style: 0, props: [], focusable: false, children: [], events: [], text: { memo: 0, parts: [{ kind: "binding", scope: "prop", name: "value", type: integer, loc }, ":", read("token", integer)] }, loc }]);
  child.factory = { name: "createChild", sourceName: "createChild", module: "./Child" }; child.props = [{ name: "value", type: integer }];
  child.values = [{ name: "token", sourceName: "token", type: integer, writable: false }];
  child.functions = [method("load"), method("release")]; child.hooks = { mount: call("load"), unmount: call("release") };
  const row: AotExpr = { kind: "binding", scope: "local", name: "item", type: integer, loc };
  const list: AotNode = { kind: "for", id: 0, source: read("rows", { kind: "array", element: integer }), item: "item", itemType: integer, key: row, children: [{ kind: "if", id: 0, branches: [{ condition: read("visible", boolean), children: [{ ...childNode("Child"), props: [{ name: "value", value: row }] } as AotNode] }], loc }], loc };
  const app = component("App", [list]); app.children = ["Child"];
  app.values = [{ name: "rows", sourceName: "rows", type: { kind: "array", element: integer }, writable: false }, { name: "visible", sourceName: "visible", type: boolean, writable: false }];
  app.functions = [method("load")]; app.hooks = { mount: call("load") };
  cargoFixture("lifecycle-keyed", emitAot(program([child, app])).files["app.rs"]!, `
use std::cell::{Cell, RefCell};
thread_local! { static NEXT: Cell<i32> = const { Cell::new(0) }; static TRACE: RefCell<Vec<String>> = RefCell::new(Vec::new()); }
struct ChildModel(i32); impl Default for ChildModel { fn default() -> Self { Self(NEXT.with(|next| { next.set(next.get() + 1); next.get() })) } }
impl ChildViewModel for ChildModel { fn token(&self) -> i32 { self.0 } fn load(&mut self) { TRACE.with(|trace| trace.borrow_mut().push(format!("mount {}", self.0))); } fn release(&mut self) { TRACE.with(|trace| trace.borrow_mut().push(format!("unmount {}", self.0))); } }
struct Model { rows: Vec<i32>, visible: bool }
impl AppViewModel for Model { type Child = ChildModel; fn rows(&self) -> &[i32] { &self.rows } fn visible(&self) -> bool { self.visible } fn load(&mut self) { self.visible = true; } }
fn texts(ui: &microts::Ui) -> Vec<String> { ui.core().node_children(microts::NodeId::ROOT.0).iter().filter_map(|id| ui.core().node_text(*id).map(str::to_owned)).collect() }
#[test] fn retained_keyed_models() {
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model { rows: vec![10,20], visible: false });
  app.frame(&microts::Input::default()); assert_eq!(texts(app.ui()), ["10:1", "20:2"]);
  app.model.rows = vec![20,10]; app.invalidate(); app.frame(&microts::Input::default()); assert_eq!(texts(app.ui()), ["20:2", "10:1"]);
  app.model.rows = vec![10]; app.invalidate(); app.frame(&microts::Input::default()); assert_eq!(texts(app.ui()), ["10:1"]);
  app.model.rows = vec![10,20]; app.invalidate(); app.frame(&microts::Input::default()); assert_eq!(texts(app.ui()), ["10:1", "20:3"]);
  app.unmount(); TRACE.with(|trace| assert_eq!(*trace.borrow(), ["mount 1", "mount 2", "unmount 2", "mount 3", "unmount 3", "unmount 1"]));
}
`);
}, 120_000);

// Rows of one conditional Text over three keys, then a Text after the list.
// `hidden` closes the row of one key. While the keys keep their sequence a
// row opens before the first node of the rows after it and no node moves:
// the layout tree is not reconciled.
test("keyed rows open and close in place while their keys keep their sequence", () => {
  const row: AotExpr = { kind: "binding", scope: "local", name: "item", type: integer, loc };
  const text = (parts: (string | AotExpr)[]): AotNode => ({ kind: "element", id: 0, tag: "Text", style: 0, props: [], focusable: false, children: [], events: [], text: { memo: 0, parts }, loc });
  const shown: AotExpr = { kind: "binary", operator: "!==", left: row, right: read("hidden", integer), type: boolean, loc };
  const list: AotNode = { kind: "for", id: 0, source: read("rows", { kind: "array", element: integer }), item: "item", itemType: integer, key: row, children: [{ kind: "if", id: 0, branches: [{ condition: shown, children: [text([row])] }], loc }], loc };
  const app = component("App", [list, text(["end"])]);
  app.values = [{ name: "rows", sourceName: "rows", type: { kind: "array", element: integer }, writable: false }, { name: "hidden", sourceName: "hidden", type: integer, writable: false }];
  app.functions = [method("load")]; app.hooks = { mount: call("load") };
  const output = emitAot(program([app])).files["app.rs"]!;
  expect(output).toContain("fn aot_reconcile");
  cargoFixture("keyed-places", output, `
struct Model { rows: Vec<i32>, hidden: i32 }
impl AppViewModel for Model { fn rows(&self) -> &[i32] { &self.rows } fn hidden(&self) -> i32 { self.hidden } fn load(&mut self) {} }
type App = AppApp<Model, microts::CoreHost>;
fn texts(app: &App) -> Vec<String> { let ui = app.ui(); ui.core().node_children(microts::NodeId::ROOT.0).iter().filter_map(|id| ui.core().node_text(*id).map(str::to_owned)).collect() }
fn hide(app: &mut App, hidden: i32) -> Vec<String> { app.model.hidden = hidden; app.invalidate(); app.frame(&microts::Input::default()); texts(app) }
/// Layout tree reconciliations of one more frame and tick.
fn syncs(app: &mut App) -> u64 {
  app.ui_mut().core_mut().reset_counters(); app.invalidate(); app.frame(&microts::Input::default()); app.ui_mut().core_mut().tick();
  app.ui().core().layout_counters().structure_syncs
}
#[test] fn rows_open_in_place() {
  let mut app = App::new(microts::CoreHost::new(), AppProps {}, Model { rows: vec![10, 20, 30], hidden: 10 });
  app.frame(&microts::Input::default()); assert_eq!(texts(&app), ["20", "30", "end"]);
  assert_eq!(hide(&mut app, 0), ["10", "20", "30", "end"], "the first row opens before the rows after it");
  assert_eq!(hide(&mut app, 20), ["10", "30", "end"]);
  assert_eq!(hide(&mut app, 0), ["10", "20", "30", "end"], "a row between two others");
  assert_eq!(hide(&mut app, 30), ["10", "20", "end"]);
  assert_eq!(hide(&mut app, 0), ["10", "20", "30", "end"], "the last row opens before the node after the list");
  // Closed rows between an opening row and the next open one.
  app.model.rows = vec![10, 11, 12, 30]; assert_eq!(hide(&mut app, 11), ["10", "12", "30", "end"]);
  app.model.rows = vec![10, 11, 30]; assert_eq!(hide(&mut app, 11), ["10", "30", "end"]);
  assert_eq!(hide(&mut app, 0), ["10", "11", "30", "end"]);
  // A changed sequence moves the rows; the next frames keep them there.
  app.model.rows = vec![30, 10, 11]; assert_eq!(hide(&mut app, 10), ["30", "11", "end"]);
  assert_eq!(hide(&mut app, 0), ["30", "10", "11", "end"]);
  app.ui_mut().core_mut().tick();
  assert_eq!(syncs(&mut app), 0, "unchanged keys and rows");
  app.model.rows = vec![10, 30, 11];
  assert!(syncs(&mut app) > 0, "a changed sequence");
  assert_eq!(texts(&app), ["10", "30", "11", "end"]);
  assert_eq!(syncs(&mut app), 0, "the same keys again");
}
`, ["counters"]);
}, 120_000);

const textNode = (...parts: (string | AotExpr)[]): AotNode => ({ kind: "element", id: 0, tag: "Text", style: 0, props: [], focusable: false, children: [], events: [], text: { memo: 0, parts }, loc });

// Siblings that can have no node: conditions, a condition with two nodes, a
// list and a component whose only node is the content of its slot. A node that
// appears goes before the next sibling that has one.
test.each([["hooks", true], ["no hooks", false]] as const)("siblings appear in source order between every pair of states (%s)", (_, hooks) => {
  const shown = (name: string, ...children: AotNode[]): AotNode => ({ kind: "if", id: 0, branches: [{ condition: read(name, boolean), children }], loc });
  const page = component("Page", [{ kind: "slot", id: 0, name: "default", fallback: [], loc }]);
  page.factory = { name: "createPage", sourceName: "createPage", module: "./Page" }; page.slots = ["default"];
  const row: AotExpr = { kind: "binding", scope: "local", name: "item", type: integer, loc };
  const list: AotNode = { kind: "for", id: 0, source: read("rows", { kind: "array", element: integer }), item: "item", itemType: integer, key: row, children: [textNode("row ", row)], loc };
  const app = component("App", [
    shown("a", textNode("a")), shown("b", textNode("b1"), shown("c", textNode("b2"))), list,
    { ...childNode("Page"), slots: [{ name: "default", children: [shown("d", textNode("d"))] }] } as AotNode, shown("e", textNode("e")), textNode("end"),
  ]);
  app.children = ["Page"];
  app.values = [..."abcde"].map(name => ({ name, sourceName: name, type: boolean, writable: false }));
  app.values.push({ name: "rows", sourceName: "rows", type: { kind: "array", element: integer }, writable: false });
  if (hooks) { app.functions = [method("load")]; app.hooks = { mount: call("load") }; }
  cargoFixture(`sibling-order-${hooks ? "hooks" : "plain"}`, emitAot(program([page, app])).files["app.rs"]!, `
#[derive(Default)] struct PageModel; impl PageViewModel for PageModel {}
struct Model { state: usize }
impl Model { fn on(&self, bit: usize) -> bool { self.state >> bit & 1 == 1 } }
impl AppViewModel for Model {
  type Page = PageModel;
  fn a(&self) -> bool { self.on(0) } fn b(&self) -> bool { self.on(1) } fn c(&self) -> bool { self.on(2) } fn d(&self) -> bool { self.on(3) } fn e(&self) -> bool { self.on(4) }
  fn rows(&self) -> &[i32] { if self.on(5) { &[1, 2] } else { &[] } }
  ${hooks ? "fn load(&mut self) {}" : ""}
}
fn texts(ui: &microts::Ui) -> Vec<String> { ui.core().node_children(microts::NodeId::ROOT.0).iter().filter_map(|id| ui.core().node_text(*id).map(str::to_owned)).collect() }
fn expected(state: usize) -> Vec<&'static str> {
  let on = |bit: usize| state >> bit & 1 == 1;
  [(on(0), "a"), (on(1), "b1"), (on(1) && on(2), "b2"), (on(5), "row 1"), (on(5), "row 2"), (on(3), "d"), (on(4), "e"), (true, "end")].iter().filter(|(shown, _)| *shown).map(|(_, text)| *text).collect()
}
#[test] fn every_transition() {
  let mut app = AppApp::new(microts::CoreHost::new(), AppProps {}, Model { state: 0 });
  for from in 0..64 { for to in 0..64 { for state in [from, to] {
    app.model.state = state; app.invalidate(); app.frame(&microts::Input::default());
    assert_eq!(texts(app.ui()), expected(state), "{from} to {to}");
  } } }
}
`);
}, 120_000);

test("equal subtrees share one generated type", () => {
  const f32: AotType = { kind: "number", name: "f32" };
  const child = component("Child"); child.props = [{ name: "opacity", type: f32 }];
  const faded: AotNode = { ...textNode("A"), props: [{ name: "opacity", prop: 69, value: { kind: "binding", scope: "prop", name: "opacity", type: f32, loc }, memo: 1 }] } as AotNode;
  child.nodes = [{ ...textNode(), tag: "View", text: undefined, children: [faded, textNode("B"), textNode("C"), textNode("D")] } as AotNode];
  const use = (value: number): AotNode => ({ ...childNode("Child"), props: [{ name: "opacity", value: { kind: "literal", value, type: f32, loc } }] } as AotNode);
  const generate = (nodes: AotNode[]) => {
    const app = component("App", nodes); app.children = ["Child"]; app.values = [{ name: "shown", sourceName: "shown", type: boolean, writable: false }];
    const output = emitAot(program([child, app])).files["app.rs"]!;
    // The views that use Child contain it: no view of its own.
    expect(output).not.toContain("struct ChildView ");
    return output;
  };
  const conditions = (...values: number[]) => generate(values.map(value => ({ kind: "if", id: 0, branches: [{ condition: read("shown", boolean), children: [use(value)] }], loc }))).match(/^enum AppIf\d+ /gm)!.length;
  expect(conditions(1, 1, 1)).toBe(1);
  expect(conditions(1, 0.5, 1)).toBe(2);
  expect(conditions(0, -0)).toBe(2);
  expect(conditions(Infinity, -Infinity)).toBe(2);
  // Child has 5 elements. Four copies in one view are one block.
  const elements = (...values: number[]) => generate(values.map(use)).match(/ui\.create_node\(/g)!.length;
  expect(elements(1, 1, 1, 1)).toBe(5);
  expect(elements(1, 1, 1, 0.5)).toBe(10);
  expect(elements(1, 0.5)).toBe(10);
});

test("a group's code is linear in its children", () => {
  const size = (count: number) => emitAot(program([component("App", Array.from({ length: count }, (_, i) => textNode(`${i}`)))])).files["app.rs"]!.length;
  expect(size(300) - size(200)).toBeLessThan(1.1 * (size(200) - size(100)));
});
