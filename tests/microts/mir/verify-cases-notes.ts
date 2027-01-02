// Cases of the rules about the notes of the identity check.

import { type FnBuilder, op, rv } from "../../../microts/compiler/mir/builder.ts";
import type { Makes, MirStmt, Place } from "../../../microts/compiler/mir/nodes.ts";
import { idOf, type MirLocalId, type NoteId } from "../../../microts/compiler/support/ids.ts";
import type { Case, Kit } from "./verify-kit.ts";

const NOTE = idOf<NoteId>(0);

const noteOf = (f: FnBuilder, place: Place, shared = false): MirStmt => ({ kind: "note", id: NOTE, shared, place, span: f.span });
const marked = (place: Place, depth = place.proj.length): Place => ({ ...place, of: { note: NOTE, depth } });

const array = (k: Kit, f: FnBuilder): MirLocalId => f.let(k.t.array(k.t.i32), rv.array(k.t.i32, [f.i32(1)]));
const evalMakes = (f: FnBuilder, xs: MirLocalId, makes: Makes): void => void f.eval({ kind: "use", value: f.read(xs), makes });

/** A note of an array and a use of its first element as a part of it. */
function notedRead(k: Kit, f: FnBuilder): void {
  const xs = array(k, f);
  f.push(noteOf(f, f.local(xs)));
  f.eval(rv.use(op.read(marked(f.local(xs, { kind: "index", index: f.i32(0) }), 0))));
}

export const NOTE_CASES: readonly Case[] = [
  {
    rule: "note",
    name: "a mark without a note",
    says: "no statement gives the note @0 an object",
    build: (k) => k.body((f) => f.eval(rv.use(op.read(marked(f.local(array(k, f))))))),
  },
  {
    rule: "note",
    name: "a value that is the object of no note",
    says: "no statement gives the note @0 an object",
    build: (k) => k.body((f) => evalMakes(f, array(k, f), { kind: "same", note: NOTE })),
  },
  {
    rule: "note",
    name: "a mark behind more projections than the place has",
    says: "a place with 0 projections has its object behind 1",
    build: (k) =>
      k.body((f) => {
        const xs = array(k, f);
        f.push(noteOf(f, f.local(xs)));
        f.eval(rv.use(op.read(marked(f.local(xs), 1))));
      }),
  },
  {
    rule: "note",
    name: "a note of two functions that is not shared",
    says: 'the note @0 belongs to "f"',
    build: (k) => {
      for (const name of ["f", "g"]) k.fn({ name }, (f) => f.push(noteOf(f, f.local(array(k, f)))));
      return k.finish();
    },
  },
  {
    rule: "phase-note",
    name: "a note after the first pass",
    says: "a note in the phase tasks-lowered",
    build: (k) => k.body((f) => f.push(noteOf(f, f.local(array(k, f)))), { phase: "tasks-lowered" }),
  },
  {
    rule: "phase-note",
    name: "a value that makes something after the first pass",
    says: "a note in the phase tasks-lowered",
    build: (k) => k.body((f) => evalMakes(f, array(k, f), { kind: "deep" }), { phase: "tasks-lowered" }),
  },
];

export const NOTES_ACCEPTED: readonly Pick<Case, "name" | "build">[] = [
  { name: "a note and a part of its object", build: (k) => k.body((f) => notedRead(k, f)) },
  {
    name: "a shared note that another function uses",
    build: (k) => {
      k.fn({ name: "f" }, (f) => f.push(noteOf(f, f.local(array(k, f)), true)));
      k.fn({ name: "g" }, (f) => evalMakes(f, array(k, f), { kind: "content", note: NOTE }));
      return k.finish();
    },
  },
];
