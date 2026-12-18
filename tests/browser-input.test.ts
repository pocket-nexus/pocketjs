// platforms/web/browser-input.js turns DOM pointer, wheel and keyboard events
// into the facts AppInstance.stepInput takes. The DOM here is a stand-in made
// of EventTargets: the module reads only the fields these events carry.
import { expect, test } from "bun:test";
import { createBrowserInput } from "../platforms/web/browser-input.js";

function page() {
  const view = new EventTarget();
  const field = Object.assign(new EventTarget(), { style: {}, value: "", focus() { doc.activeElement = field; }, remove() {}, setAttribute() {} });
  const doc: any = { defaultView: view, activeElement: null, body: { appendChild() {} }, createElement: () => field };
  const element: any = Object.assign(new EventTarget(), {
    ownerDocument: doc, clientWidth: 400, clientHeight: 300,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }),
    setPointerCapture() {},
    focus() { doc.activeElement = element; },
  });
  const fire = (target: EventTarget, type: string, fields: Record<string, unknown> = {}) =>
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
  return { element, field, view, fire };
}

test("pointer, wheel and keyboard become one sample of facts", () => {
  const { element, field, view, fire } = page();
  const input = createBrowserInput(element as unknown as HTMLElement, { viewport: () => [400, 300] });
  fire(element, "pointermove", { clientX: 410, clientY: 320, buttons: 0 });
  fire(element, "wheel", { deltaX: 0, deltaY: 3, deltaMode: 1, clientX: 410, clientY: 320 });
  fire(view, "keydown", { key: "w", code: "KeyW", repeat: false });
  fire(field, "input", { data: "w", inputType: "insertText" });
  fire(view, "keydown", { key: "s", code: "KeyS", ctrlKey: true, repeat: false });
  fire(field, "compositionstart");
  fire(field, "compositionupdate", { data: "dao" });
  fire(field, "input", { data: "dao", inputType: "insertCompositionText", isComposing: true });
  fire(field, "compositionend", { data: "岛" });
  fire(view, "keyup", { key: "w", code: "KeyW" });
  // Logical px of a 400 x 300 surface shown at 800 x 600 CSS px.
  expect(input.sample()).toEqual({
    buttons: 0,
    pointer: { surface: 0, x: 200, y: 150, buttons: 0 },
    scroll: [0, 48],
    text: [
      { kind: "key", key: "w", pressed: true, repeat: false },
      { kind: "commit", text: "w" },
      { kind: "key", key: "Control+s", pressed: true, repeat: false },
      { kind: "composition", text: "dao", selectionStart: 3, selectionEnd: 3 },
      { kind: "compositionEnd" },
      { kind: "commit", text: "岛" },
      { kind: "key", key: "w", pressed: false, repeat: false },
    ],
  });
  // A sample takes what happened since the previous one; the pointer stays.
  expect(input.sample()).toEqual({ buttons: 0, pointer: { surface: 0, x: 200, y: 150, buttons: 0 } });
  fire(element, "pointerdown", { clientX: 30, clientY: 40, buttons: 1, button: 0, pointerId: 1 });
  expect(input.sample().pointer).toEqual({ surface: 0, x: 10, y: 10, buttons: 1 });
  fire(element, "pointerup", { clientX: 30, clientY: 40, buttons: 0, pointerId: 1 });
  fire(element, "pointerleave", { buttons: 0 });
  expect(input.sample().pointer).toBeUndefined();
  input.dispose();
});

test("contacts and button bits serve hosts without a pointer", () => {
  const { element, view, fire } = page();
  const input = createBrowserInput(element as unknown as HTMLElement, { contacts: true, text: false, buttons: { ArrowUp: 16 }, viewport: () => [400, 300] });
  fire(view, "keydown", { key: "ArrowUp", code: "ArrowUp" });
  fire(element, "pointerdown", { clientX: 410, clientY: 320, button: 0, pointerId: 7 });
  expect(input.sample()).toEqual({ buttons: 16, contacts: [{ surface: 0, id: 0, x: 200, y: 150, cancelled: false }] });
  fire(element, "pointercancel", { pointerId: 7 });
  expect(input.sample().contacts).toEqual([{ surface: 0, id: 0, x: 200, y: 150, cancelled: true }]);
  input.dispose();
});

test("keys type into the focused text field and stay buttons outside it", () => {
  const { element, view, fire } = page();
  const input = createBrowserInput(element as unknown as HTMLElement, { pointer: true, text: true, buttons: { KeyA: 32768, ArrowUp: 16, ShiftLeft: 1 }, viewport: () => [400, 300] });
  // Before a click the field has no focus: KeyA is a button and is cancelled.
  expect(fire(view, "keydown", { key: "a", code: "KeyA" })).toBe(false);
  expect(input.sample().buttons).toBe(32768);
  fire(view, "keyup", { key: "a", code: "KeyA" });
  input.sample();
  fire(element, "pointerdown", { clientX: 30, clientY: 40, buttons: 1, button: 0, pointerId: 1 });
  fire(element, "pointerup", { clientX: 30, clientY: 40, buttons: 0, pointerId: 1 });
  input.sample();
  // With the focus in the field, a and Shift reach it; the arrow stays a button.
  expect(fire(view, "keydown", { key: "Shift", code: "ShiftLeft" })).toBe(true);
  expect(fire(view, "keydown", { key: "A", code: "KeyA", shiftKey: true })).toBe(true);
  expect(fire(view, "keydown", { key: "ArrowUp", code: "ArrowUp" })).toBe(false);
  expect(input.sample().buttons).toBe(16);
  // Windows AltGr (Control and Alt) types ą; Control alone is a shortcut and KeyA a button.
  fire(view, "keyup", { key: "ArrowUp", code: "ArrowUp" });
  expect(fire(view, "keydown", { key: "ą", code: "KeyA", ctrlKey: true, altKey: true })).toBe(true);
  expect(input.sample().buttons).toBe(0);
  fire(view, "keyup", { key: "ą", code: "KeyA" });
  expect(fire(view, "keydown", { key: "a", code: "KeyA", ctrlKey: true })).toBe(false);
  expect(input.sample().buttons).toBe(32768);
  input.dispose();
});

test("a press released before the next sample is reported once", () => {
  const touch = page();
  const contacts = createBrowserInput(touch.element as unknown as HTMLElement, { contacts: true, text: false, buttons: { ArrowUp: 16 }, viewport: () => [400, 300] });
  touch.fire(touch.element, "pointerdown", { clientX: 410, clientY: 320, button: 0, pointerId: 1 });
  touch.fire(touch.element, "pointerup", { clientX: 412, clientY: 322, pointerId: 1 });
  touch.fire(touch.view, "keydown", { key: "ArrowUp", code: "ArrowUp" });
  touch.fire(touch.view, "keyup", { key: "ArrowUp", code: "ArrowUp" });
  expect(contacts.sample()).toEqual({ buttons: 16, contacts: [{ surface: 0, id: 0, x: 201, y: 151, cancelled: false }] });
  // Gone in the next sample; a contact that starts before it takes another id.
  touch.fire(touch.element, "pointerdown", { clientX: 410, clientY: 320, button: 0, pointerId: 2 });
  expect(contacts.sample()).toEqual({ buttons: 0, contacts: [{ surface: 0, id: 1, x: 200, y: 150, cancelled: false }] });
  // A contact a sample has reported is released at once.
  touch.fire(touch.element, "pointerup", { clientX: 410, clientY: 320, pointerId: 2 });
  expect(contacts.sample()).toEqual({ buttons: 0, contacts: [] });
  contacts.dispose();

  const mouse = page();
  const pointer = createBrowserInput(mouse.element as unknown as HTMLElement, { text: false, viewport: () => [400, 300] });
  mouse.fire(mouse.element, "pointerdown", { clientX: 30, clientY: 40, buttons: 1, button: 0, pointerId: 1 });
  mouse.fire(mouse.element, "pointerup", { clientX: 30, clientY: 40, buttons: 0, pointerId: 1 });
  expect(pointer.sample().pointer).toEqual({ surface: 0, x: 10, y: 10, buttons: 1 });
  expect(pointer.sample().pointer).toEqual({ surface: 0, x: 10, y: 10, buttons: 0 });
  pointer.dispose();
});

test("a press takes the keyboard from another frame of the page", () => {
  const { element, field, view, fire } = page();
  const doc = (element as any).ownerDocument;
  const frame = {};
  // Without input.text the element itself takes the focus.
  createBrowserInput(element as unknown as HTMLElement, { contacts: true, text: false, buttons: { KeyX: 16384 }, viewport: () => [400, 300] });
  doc.activeElement = frame;
  fire(element, "pointerdown", { pointerId: 1, button: 0, clientX: 30, clientY: 40 });
  expect(doc.activeElement).toBe(element);
  // With input.text the hidden field takes it.
  const typing = page();
  createBrowserInput(typing.element as unknown as HTMLElement, { contacts: true, text: true, viewport: () => [400, 300] });
  (typing.element as any).ownerDocument.activeElement = frame;
  typing.fire(typing.element, "pointerdown", { pointerId: 1, button: 0, clientX: 30, clientY: 40 });
  expect((typing.element as any).ownerDocument.activeElement).toBe(typing.field);
  void field; void view;
});
