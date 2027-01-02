// A table of objects with a tagged union and optional fields as the state of a small program.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

type Status = { kind: "idle" } | { kind: "loading"; progress: i32 } | { kind: "failed"; message: string };

const [status, setStatus] = createSignal<Status>({ kind: "idle" });
const label = createMemo(() => {
  const current = status();
  switch (current.kind) {
    case "idle":
      return "idle";
    case "loading":
      return current.progress < 100 ? "loading" : "ready";
    case "failed":
      return `failed: ${current.message}`;
  }
});
createEffect(() => console.log("label", label()));
createEffect(() => {
  const current = status();
  if (current.kind === "loading") console.log("progress", current.progress);
});

export function case_start(): void {
  setStatus({ kind: "loading", progress: 0 });
}
export function case_progress(): string {
  setStatus((current) => (current.kind === "loading" ? { ...current, progress: current.progress + 60 } : current));
  return label();
}
export function case_ready(): void {
  setStatus((current) => (current.kind === "loading" ? { ...current, progress: current.progress + 60 } : current));
}
export function case_failed(): void {
  setStatus({ kind: "failed", message: "timeout" });
}
// The updater returns the value it received, which is no change.
export function case_not_loading(): void {
  setStatus((current) => (current.kind === "loading" ? { ...current, progress: 1 } : current));
}
