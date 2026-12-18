// platforms/web/browser-input.js — the browser's pointer, wheel and keyboard
// as PocketJS input facts (`AppInstance.stepInput`, programs/web/wasm
// web_advance).
//
// `createBrowserInput(element, options)` listens on `element` (the canvas the
// guest's pixels are shown in, or a layer above a page's own canvas) and
// returns `sample()`, which a frame loop calls once per guest turn. A sample
// holds what happened since the previous one:
//
//   - `pointer` (input.pointer): the position in logical px of the surface,
//     with no button down as well, and the held DOM buttons (bit 0 primary).
//     Runtime turns a held primary button into a contact, so `onPress`,
//     gestures and touch facts follow the mouse. Absent while the pointer is
//     outside the element.
//   - `scroll` (input.scroll): wheel and trackpad deltas summed since the last
//     sample, in logical px, positive toward the content's end as
//     WheelEvent.deltaY. Line and page deltas convert at 16 px a line and the
//     element's height a page.
//   - `text` (input.text, input.ime): key events named as KeyboardEvent.key,
//     with Control, Alt and Meta written first when held ("Control+z"); the
//     characters typed, as commits; and IME composition, from a hidden
//     textarea that keeps the keyboard focus while the element is used.
//
// `contacts: true` reports pointers as touch contacts instead of a pointer
// (a host without input.pointer). `buttons` maps KeyboardEvent.code to
// PocketJS button bits for hosts whose apps read buttons. While the hidden
// textarea has the focus, a key that types a character (and Shift) types
// and sets no button bit.
//
// A press reaches at least one sample: a contact, a pointer button or a
// mapped key released before the next sample is reported down once.

const LINE_PX = 16;

export function createBrowserInput(element, options = {}) {
  const {
    pointer: wantPointer = true,
    scroll: wantScroll = true,
    text: wantText = true,
    contacts: asContacts = false,
    buttons: buttonMap = {},
    viewport = () => [element.clientWidth, element.clientHeight],
  } = options;
  const doc = element.ownerDocument;
  const listeners = [];
  const on = (target, type, handler, opts) => { target.addEventListener(type, handler, opts); listeners.push([target, type, handler, opts]); };
  // `latched` and `tapped`: pointer buttons and key bits pressed since the
  // last sample, reported even when released before it.
  let position = null, held = 0, latched = 0, tapped = 0, scrollX = 0, scrollY = 0;
  const textEvents = [], contacts = new Map(), lifted = [], cancellations = [], retired = new Set(), keys = new Set(), down = new Set();

  const logical = event => {
    const rect = element.getBoundingClientRect();
    const [w, h] = viewport();
    return { x: (event.clientX - rect.left) * w / (rect.width || 1), y: (event.clientY - rect.top) * h / (rect.height || 1) };
  };

  // The hidden textarea receives the keyboard so the OS keyboard layout and
  // IME produce text; it never shows and never keeps a value.
  let field = null;
  if (wantText) {
    field = doc.createElement("textarea");
    field.setAttribute("aria-hidden", "true");
    field.autocapitalize = "off";
    field.spellcheck = false;
    field.tabIndex = -1;
    Object.assign(field.style, { position: "fixed", left: "0px", top: "0px", width: "1px", height: "1px", opacity: "0", pointerEvents: "none", resize: "none", border: "0", padding: "0" });
    doc.body.appendChild(field);
    let composing = false;
    on(field, "compositionstart", () => { composing = true; });
    on(field, "compositionupdate", event => {
      const text = event.data ?? "";
      textEvents.push({ kind: "composition", text, selectionStart: text.length, selectionEnd: text.length });
    });
    on(field, "compositionend", event => {
      composing = false;
      textEvents.push({ kind: "compositionEnd" });
      if (event.data) textEvents.push({ kind: "commit", text: event.data });
      field.value = "";
    });
    on(field, "input", event => {
      if (composing || event.isComposing) return;
      if (event.data && (event.inputType === "insertText" || event.inputType === "insertFromPaste")) textEvents.push({ kind: "commit", text: event.data });
      field.value = "";
    });
    on(field, "paste", event => {
      const text = event.clipboardData?.getData("text/plain");
      if (text) { event.preventDefault(); textEvents.push({ kind: "commit", text }); }
    });
  }
  // pointerdown cancels the browser's focus change, so a press moves the
  // keyboard here itself: to the text field, or to the element, which takes
  // it from another frame of the page (the pocket dev DevTools dock).
  const focusField = () => {
    const target = field ?? element;
    if (doc.activeElement !== target) target.focus?.({ preventScroll: true });
  };

  const keyName = event => {
    let name = event.key;
    if (event.shiftKey && name.length > 1 && !["Shift"].includes(name)) name = `Shift+${name}`;
    if (event.metaKey && name !== "Meta") name = `Meta+${name}`;
    if (event.altKey && name !== "Alt") name = `Alt+${name}`;
    if (event.ctrlKey && name !== "Control") name = `Control+${name}`;
    return name;
  };
  const key = pressed => event => {
    if (event.isComposing || event.key === "Process" || event.key === "Unidentified") return;
    if (wantText) {
      const name = keyName(event);
      textEvents.push({ kind: "key", key: name, pressed, repeat: pressed && event.repeat });
      if (pressed) down.add(name); else down.delete(name);
    }
    // A character key or Shift in the focused text field types; cancelling it
    // would keep the character from the field. Windows reports AltGr, which
    // types characters such as ą, as Control and Alt together.
    const altGraph = (event.ctrlKey && event.altKey) || event.getModifierState?.("AltGraph") === true;
    const typing = field !== null && doc.activeElement === field && !event.metaKey && (!event.ctrlKey || altGraph)
      && ([...event.key].length === 1 || event.key === "Shift");
    const mapped = buttonMap[event.code] !== undefined && !typing;
    if (!pressed) keys.delete(event.code);
    else if (mapped) { keys.add(event.code); tapped |= buttonMap[event.code]; }
    // Tab stays in the application; the page's focus order does not move.
    if (event.key === "Tab" || mapped) event.preventDefault();
  };
  on(doc.defaultView, "keydown", key(true));
  on(doc.defaultView, "keyup", key(false));

  if (wantPointer || asContacts) {
    on(element, "pointerdown", event => {
      focusField();
      if (asContacts) {
        if (event.button !== 0 || contacts.size >= 8) return;
        const used = new Set([...contacts.values(), ...lifted].map(c => c.id).concat([...retired]));
        let id = 0; while (used.has(id)) id++;
        contacts.set(event.pointerId, { surface: 0, id, ...logical(event), cancelled: false, sampled: false });
      } else {
        position = logical(event);
        held = event.buttons;
        latched |= event.buttons;
      }
      element.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    on(element, "pointermove", event => {
      if (asContacts) { const c = contacts.get(event.pointerId); if (c) Object.assign(c, logical(event)); return; }
      position = logical(event);
      held = event.buttons;
    });
    const release = event => {
      if (asContacts) {
        const c = contacts.get(event.pointerId);
        if (!c) return;
        contacts.delete(event.pointerId);
        // A contact no sample reported yet is reported once at its release point.
        if (c.sampled) retired.add(c.id);
        else { Object.assign(c, logical(event)); lifted.push(c); }
        return;
      }
      position = logical(event);
      held = event.buttons;
    };
    on(element, "pointerup", release);
    on(element, "pointercancel", event => {
      if (asContacts) {
        const c = contacts.get(event.pointerId);
        if (c) { retired.add(c.id); cancellations.push({ ...c, cancelled: true }); }
        contacts.delete(event.pointerId);
        return;
      }
      held = 0;
      latched = 0;
    });
    on(element, "pointerleave", event => { if (!asContacts && event.buttons === 0) position = null; });
    on(element, "contextmenu", event => event.preventDefault());
  }
  if (wantScroll) {
    on(element, "wheel", event => {
      const unit = event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? viewport()[1] : 1;
      scrollX += event.deltaX * unit;
      scrollY += event.deltaY * unit;
      if (!position) position = logical(event);
      event.preventDefault();
    }, { passive: false });
  }
  on(doc.defaultView, "blur", () => {
    held = 0;
    latched = 0;
    tapped = 0;
    // A key held while the window loses focus never sends its key-up here.
    for (const key of down) textEvents.push({ kind: "key", key, pressed: false, repeat: false });
    down.clear();
    for (const name of [...keys]) keys.delete(name);
    for (const c of contacts.values()) { retired.add(c.id); cancellations.push({ ...c, cancelled: true }); }
    contacts.clear();
  });

  return {
    /** Facts since the previous sample: { buttons, pointer?, scroll?, text?, contacts? }. */
    sample() {
      let buttons = tapped;
      tapped = 0;
      for (const code of keys) buttons |= buttonMap[code];
      const facts = { buttons };
      if (asContacts) {
        const live = [...contacts.values(), ...lifted];
        for (const c of live) c.sampled = true;
        facts.contacts = [...live, ...cancellations.splice(0)].map(({ sampled: _, ...c }) => c);
        retired.clear();
        // A lifted contact's id stays taken until the next sample reports it gone.
        for (const c of lifted.splice(0)) retired.add(c.id);
      } else if (position) {
        facts.pointer = { surface: 0, x: position.x, y: position.y, buttons: held | latched };
      }
      latched = 0;
      if (scrollX !== 0 || scrollY !== 0) { facts.scroll = [scrollX, scrollY]; scrollX = 0; scrollY = 0; }
      if (textEvents.length) facts.text = textEvents.splice(0);
      return facts;
    },
    /** Put the hidden field at the caret (logical px) so the OS IME window docks beside it. */
    caret(x, y, h = 16) {
      if (!field) return;
      const rect = element.getBoundingClientRect();
      const [w, vh] = viewport();
      Object.assign(field.style, { left: `${rect.left + x * rect.width / w}px`, top: `${rect.top + y * rect.height / vh}px`, height: `${h}px` });
    },
    focus: focusField,
    /** The hidden textarea has the keyboard focus. */
    hasFocus: () => field !== null && doc.activeElement === field,
    dispose() {
      for (const [target, type, handler, opts] of listeners) target.removeEventListener(type, handler, opts);
      listeners.length = 0;
      field?.remove();
    },
  };
}
