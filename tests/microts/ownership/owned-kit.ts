// Programs in the phase "owned" as text, for the tests of the rules that hold there.

import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { parse, type Parsed } from "../passes/kit.ts";
import { MAIN as M } from "./state.ts";

const HEADER = `mir phase=owned dialect=solid
struct Item { name: str, n: i32 }
recursive struct Link { name: str, boxed next: Link?null }
sum Job task-state { Run { item: Item }, Done { last: Item } }
cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  cells items, current, pick
  setup @main.setup
  dispose @main.dispose
}
cell items: [Item] unit main kind plain
cell current: Item unit main kind plain
cell pick: Item? unit main kind plain
entry init=@init
fn @init() -> unit role=entry {}
fn @main.setup() -> unitref<main> role=unit-setup {
  trap unreachable
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}
fn @use(_0: Item) -> unit role=function {}
fn @drop(_0: Link) -> unit role=function {}
fn @look(_0: &Item) -> unit role=function {}
fn @change(_0: &mut Item) -> unit role=function {}
fn @both(_0: &mut Item, _1: &Item) -> unit role=function {}
fn @two(_0: &mut str, _1: &mut i32) -> unit role=function {}
fn @touch(_0: str) -> unit role=function {
  ${M}.cell(current).name = move _0
}`;

/** A function `f` that returns nothing. */
export const f = (params: string, ...lines: readonly string[]) => `fn @f(${params}) -> unit role=function {\n${lines.join("\n")}\n}`;

/** Functions some of the cases call besides those of HEADER. */
const MORE = `fn @item.change(_0: &mut Item) -> unit role=function {
  ${M}.cell(items)[0i32].n = 1i32
}
fn @step(_0: &mut i32) -> str role=function {
  _0 = 1i32
  return "x"
}`;

/** The functions of `text` among some state and functions to call. */
export function ownedProgram(text: string): Parsed {
  const parsed = parse(`${HEADER}\n${MORE}\n${text}`);
  computeEffects(parsed.program);
  return parsed;
}
