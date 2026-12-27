// PocketUI ui/textview.ts — the Text element: a paragraph that wraps to the
// width it is offered and reports the height that takes; and which characters
// a font slot of this host draws.
//
// On a host with a system font (docs/SYSTEM-FONT.md) a font slot draws any
// script in its own size. Without one it draws what the build baked into the
// application's pack, and nothing an application did not name.
//
// A paragraph is one native text node whatever its length: its lines are
// joined with "\n", the only break the core makes (engine/core/src/text.rs).
// A glyph is a codepoint and text runs left to right: no shaping, no joining.
import { createRenderEffect } from "solid-js";
import { createBakedFontCoverage } from "../../font-coverage.ts";
import { getOps } from "../../host.ts";
import { createTextNode, insertNode, replaceText, setProp, type NodeMirror } from "../../renderer.ts";
import { cachedMeasure, ellipsize, wrapText, type Line, type Measure } from "../core/text.ts";
import { Instance, type BoxProps, type Kind, type Size, type UINode, type UIRoot } from "./engine.ts";
import { FACES, type Face, type TextRole, type Tone } from "./theme.ts";

export interface TextProps extends BoxProps {
  /** the text; children do the same */
  value?: string | number;
  children?: UINode;
  /** the face by its role (default: the part's it is in, else "body"), or a face */
  role?: TextRole | Face;
  /** what it means: the theme and the part it is in give the colour (default "plain") */
  tone?: Tone;
  /** a colour, in place of the tone's */
  color?: string;
  /** at most this many lines, the last cut with an ellipsis */
  lines?: number;
  align?: "left" | "center" | "right";
}

const measures = new Map<number, Measure>();
/** Width of one line of text in a font slot, from the host and remembered per word. */
export function measureIn(slot: number): Measure {
  let measure = measures.get(slot);
  if (!measure) {
    measure = cachedMeasure((text) => getOps().measureText(text, slot));
    measures.set(slot, measure);
  }
  return measure;
}

/** Whether every font slot draws any script: asked once of the host the realm is mounted on. */
let systemFont: { ops: unknown; present: boolean } | null = null;
function hasSystemFont(): boolean {
  const ops = getOps();
  if (systemFont?.ops !== ops) systemFont = { ops, present: ops.hasSystemFont?.() === true };
  return systemFont!.present;
}

/** The characters each baked slot of the pack holds (font-coverage.ts): a
 *  build bakes what the application's literals and the device's button marks
 *  name, so text outside ASCII can still be the baked face's. */
let coverage: ((scalar: string, slot: number) => boolean) | null = null;
function baked(scalar: string, slot: number): boolean {
  if (scalar <= "\x7f") return true;
  try {
    coverage ??= createBakedFontCoverage();
    return coverage(scalar, slot);
  } catch {
    // no pack (a unit test's realm): the baked faces are ASCII's
    return false;
  }
}
function allBaked(text: string, slot: number): boolean {
  if (/^[\x00-\x7f]*$/.test(text)) return true;
  for (const scalar of text) if (!baked(scalar, slot)) return false;
  return true;
}

/** Tabs and no-break spaces as the spaces every face holds; and without the
 *  characters that draw nothing by themselves (zero-width spaces and joiners,
 *  variation selectors, a byte-order mark): a glyph is a codepoint here, so
 *  each would otherwise be a missing character's width of nothing. */
const plainSpaces = (value: string): string => (/[\t\u00a0\u200b-\u200d\u2060\ufe00-\ufe0f\ufeff]/.test(value) ? value.replace(/[\u200b-\u200d\u2060\ufe00-\ufe0f\ufeff]/g, "").replace(/\u00a0/g, " ").replace(/\t/g, "  ") : value);

/** Curly quotes, dashes and ellipses as the ASCII the baked faces hold. */
function plainPunctuation(value: string): string {
  return value.replace(/[\u2018\u2019\u201a\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u2033]/g, '"').replace(/[\u2013\u2014\u2015\u2212]/g, "-").replace(/\u2026/g, "...");
}

/** `text` as the font slot of `face` draws it. With a system font that is the
 *  text. Without one, prose punctuation the pack lacks is folded to ASCII and
 *  another character it lacks is a question mark. `exact`: the result has the
 *  text's length, character for character, and only characters without a glyph
 *  are replaced (an editor's offsets are the document's). */
export function drawable(text: string, face: Face, exact = false): string {
  const spaced = exact ? text : plainSpaces(text);
  if (hasSystemFont() || allBaked(spaced, face.slot)) return spaced;
  let out = "";
  for (const scalar of exact ? spaced : plainPunctuation(spaced)) out += baked(scalar, face.slot) ? scalar : "?".repeat(exact ? scalar.length : 1);
  return out;
}

function textOf(value: unknown): string {
  if (value == null || value === false || value === true) return "";
  if (typeof value === "function") return textOf((value as () => unknown)());
  if (Array.isArray(value)) {
    let out = "";
    for (const item of value) out += textOf(item);
    return out;
  }
  return String(value);
}

const ALIGN = { left: 0, center: 1, right: 2 } as const;

type LineText = Pick<Line, "text" | "width">;

class TextInstance extends Instance {
  private readonly run: NodeMirror;
  /** the text as given */
  private text = "";
  /** the text as its face draws it */
  private drawn = "";
  /** its lines, as the native node holds them */
  private shown = "";
  private face: Face = FACES.body;
  private maxLines = Infinity;
  private laid: { width: number; lines: LineText[] } | null = null;

  constructor(private readonly textProps: TextProps, parent: Instance | null, root: UIRoot) {
    super(textProps, parent, root, "text");
    this.run = createTextNode("");
    insertNode(this.node, this.run);
    let key: string | undefined;
    createRenderEffect(() => {
      const props = this.textProps;
      const role = props.role ?? this.roleFor();
      this.text = props.value !== undefined ? String(props.value) : textOf(props.children);
      this.face = typeof role === "string" ? this.root.theme.face[role] : role;
      this.maxLines = props.lines ?? Infinity;
      this.drawn = drawable(this.text, this.face);
      // what the layout depends on: a row whose item was published again unchanged measures nothing
      const next = `${this.maxLines}|${this.face.slot}/${this.face.line}|${this.drawn}`;
      if (next === key) return;
      key = next;
      this.laid = null;
      setProp(this.node, "style", { fontSlot: this.face.slot, lineHeight: this.face.line });
      this.invalidate();
    });
    createRenderEffect(() => {
      const props = this.textProps;
      setProp(this.node, "style", { textColor: props.color ?? this.inkFor(props.tone), textAlign: ALIGN[props.align ?? "left"] });
    });
  }

  private layout(width: number): LineText[] {
    const laid = this.laid;
    if (laid && laid.width === width) return laid.lines;
    const measure = measureIn(this.face.slot);
    let lines: LineText[];
    if (this.maxLines === 1 && width !== Infinity) {
      const text = ellipsize(this.drawn, width, measure);
      lines = [{ text, width: measure(text) }];
    } else lines = wrapText(this.drawn, width, measure, { maxLines: this.maxLines, ellipsis: "..." });
    this.laid = { width, lines };
    return lines;
  }

  protected measureContent(maxW: number, _maxH: number): Size {
    const pad = this.pad;
    const inner = maxW === Infinity ? Infinity : Math.max(0, maxW - pad.l - pad.r);
    const lines = this.layout(inner);
    let width = 0;
    for (const line of lines) if (line.width > width) width = line.width;
    return { w: Math.ceil(width) + pad.l + pad.r, h: lines.length * this.face.line + pad.t + pad.b };
  }

  protected override arrange(w: number, _h?: number): void {
    const pad = this.pad;
    const joined = this.layout(Math.max(0, w - pad.l - pad.r)).map((line) => line.text).join("\n");
    if (this.shown !== joined) {
      replaceText(this.run, joined);
      this.shown = joined;
    }
    setProp(this.node, "style", { paddingT: pad.t, paddingL: pad.l, paddingR: pad.r, paddingB: pad.b });
  }

  /** The text as given, for tests and the agent. */
  source(): string {
    return this.text;
  }

  override blocksHit(): boolean {
    return this.interactive;
  }
}

export const TEXT: Kind<TextProps> = (props, parent, root) => new TextInstance(props, parent, root);
