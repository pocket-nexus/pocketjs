# System font

**A device holds the glyphs of whole character sets once, and every
application's text draws from them.** A package bakes the characters its
source names. Text that arrives at run time, such as a message, a file name or
a transcript, names characters no build saw. With a system font the core draws
those from a *font pack* the host maps from flash or holds in memory. No
companion computer, network request or per-application font is involved, and a
character that is in the pack is drawn in the first frame that shows it.

A program opts in with one call before boot. Without it, text resolves as
before: a character missing from an atlas is a box, or comes from an
application's own run-time faces ([Dynamic text](DYNAMIC_TEXT.md)).

## What draws a character

1. **The application's atlas**, for a character the package baked. Ideographs,
   kana and hangul in the framework's own font slots are the exception: they
   come from the system font even when the package has them, so that a word the
   build knew and one that arrived later are in one face.
2. **The system font**, from the strike nearest to the slot's size in raster
   px. A strike of another size is scaled.
3. **The larger pack**, when the program has one in slow storage such as a
   microSD card. The text keeps its room and is drawn whole once every
   character of it is answered.
4. **The box of a missing glyph**, when no pack has the character. It is drawn
   in the first frame and stays.

**A text is never drawn with some of its characters missing for now.** A text
node that waits for a glyph takes its place in the layout and draws nothing
until all its glyphs are there or known to be in no pack. The last answer
draws it, whole, in one frame.

A paragraph can be several text nodes: a run in bold, a span of code, a node
for each line. **`textGroup: 1` on the view that holds them makes them one
text**: when a glyph of one is on its way, none of them is drawn, and neither
are the other boxes of the group, such as the ground of a code span. PocketUI's
`RichText`, and through it Markdown, sets it on every paragraph.

**A text that grows keeps what it has shown.** A transcript that streams in
appends to its last paragraph. When the new end holds a character that has to
be read, the paragraph stays as it was in the last frame that had all of it,
and the new end appears whole. A text that is replaced, rather than continued,
has shown nothing.

A wide character (`isWide`: ideographs, kana, hangul, full-width forms, emoji)
advances one em in every pack, so a waiting text already has its final width
and line breaks. A narrow character that waits is measured as 0.55 em; the
text can be laid out again when it arrives, before any of it is drawn.

## Font packs

`contracts/spec/font-pack.ts` defines the format, and `engine/spec` and
`contracts/generated/pocket_spec.h` carry its constants. A pack holds strikes;
a strike is one size and weight, in **raster px**: the logical size times the
display's density. A record holds the ink box of one glyph in 16 levels of
coverage, entropy coded against a model that is part of the format.

```sh
bun tools/font-pack.ts --out=system.pack \
  --regular=Inter-Regular.ttf,NotoSansSC-Regular.otf \
  --bold=Inter-Bold.ttf,NotoSansSC-Bold.otf \
  --strike=24:regular:latin,gb2312 --strike=24:bold:latin,gb2312 \
  --strike=20:regular:latin,gb2312-1
```

A strike is `px[:weight[:charsets]]`. The faces of a weight are tried in the
order given. Charsets are `latin` (Latin, Greek, Cyrillic and common signs),
`symbols` (technical and enclosed signs, dingbats, emoji of one codepoint),
`gb2312` (6,763 ideographs with their signs and kana), `gb2312-1` (its 3,755
most frequent ideographs), `big5`, `jis1`, `icons` (the private use areas),
`all` (everything but `icons`), or a text file whose characters it is.

`tools/system-font.ts` bakes a pack from pinned fonts: Inter, Noto Sans CJK SC
for ideographs, kana and hangul, Noto Emoji and Noto Sans Symbols 2. It fetches
them once, checks them, and keeps them and the packs in the user's cache. A
host's build imports `systemFont(strikes, own)`, whose `own` faces are asked
first, and ships `systemFontLicense(product)` beside the pack.

```sh
bun tools/system-font.ts --out=system.pack --strike=24:regular:latin,gb2312 --strike=24:bold:latin
```

| Pack | Strikes | Size |
| --- | --- | --- |
| Tab5, `fonts` partition | 24 regular and bold with `gb2312`, 24 regular with `symbols`; 20 regular, 28 regular and bold, 32 bold with `gb2312-1` | 5.49 MB |

A character that a strike lacks is drawn from the nearest strike that has it,
so one strike of `symbols` serves every size. Emoji are in the text's colour.
A sequence of emoji (a family, a flag) is drawn as its parts; joiners,
variation selectors, skin tones and other codepoints no font draws take no
room.

Characters are looked up by code point: there is no shaping, so Arabic and the
Indic scripts need a host with a native text backend.

## Memory and time

The pack stays where it is; the core reads its tables in place. The first
frame that draws a glyph decodes it into a cell of a **face**, an atlas in one
of the 32 slots after the applications' (`SYSTEM_FONT_SLOT`), and a renderer
draws it like any atlas. A face starts over when its cells pass 1 MiB. The
answers of the larger pack are kept for 2,048 characters.

**The revision of a face tells a renderer what to upload.** Its low 32 bits
are the number of cells, and cells are appended: a renderer that has a face at
100 writes the cells from 100 on. The high 32 bits change when the face starts
over, and every cell with them. A renderer that keeps the atlas under its whole
revision is correct too; it uploads the face again for each new glyph
(`gfx/3ds/pocket-3ds-pica/src/driver.c` appends).

## In a program

```c
pocket_runtime_set_system_font(runtime, pack, length);        // mapped flash
pocket_runtime_set_font_request(runtime, ask, context);       // optional
```

The bytes stay valid until the runtime is destroyed. `ask` receives one
request for each character the system font lacks, on the task that runs the
runtime; it hands the request to a task that may block on the card:

```c
PocketFontPack *larger = pocket_font_pack_open(read_card, file);
pocket_font_pack_read(larger, &request, record, sizeof(record), &length);
// back on the runtime's task:
pocket_runtime_answer_font_request(runtime, &request, length ? record : NULL, length);
```

A character the larger pack lacks, and one the card failed to read, is
answered with a null record and becomes a box. A request that gets no answer
keeps its text undrawn, so a program that loses the card answers what it was
asked. Rust hosts call `Runtime::set_system_font` and
`Runtime::set_font_request`. The browser core takes a pack as the `systemFont`
option of `createWasmUi`, and the simulator as `viewport.systemFont` or, for a
PocketUI application, `bootSim(app, { systemFont })`.

## In an application

Nothing changes: a `Text` in any font slot draws any character. The operation
`hasSystemFont` (`HostOps.hasSystemFont?.()`) tells a framework whether a font
slot draws any script. PocketUI asks it once and then sets the whole of a text
in its own face, without run-time faces or a glyph service.

## Tests

- `engine/core/src/system_font.rs` streams, replaces and answers random
  paragraphs and looks at every frame: a paragraph is whole, or it is what it
  was when it was last whole.
- `tests/pocketui-sim.test.ts` shows text no build saw and compares the frame
  that shows it with the thirty after it.
- `tests/font-pack.test.ts` holds the encoder to the packs the engine's tests
  read.
